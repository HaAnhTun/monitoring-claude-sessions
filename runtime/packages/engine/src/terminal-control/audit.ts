// The audit of agent control (ADR 0118): `<instance dir>/audit/control.jsonl`, one object of metadata per line. No field can
// hold a prompt, a result, a note, a path or a secret: a value that has not the shape of its field is dropped before the line
// is checked against the contract. A call that changes something is its own line; read-only calls and refused calls are
// counted into one line per grant, verb, outcome and minute, so that a polling or retrying loop cannot push the other lines
// out of the rotation. Every line holds the start of the SHA-256 of the line before it. An append that fails twice is
// reported, and the switch pauses on it.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { appendFile as appendToFile, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  CONTROL_LIMITS,
  ControlAuditLineSchema,
  GRANT_ID_RE,
  GRANT_LABEL_RE,
  TERMINAL_NAME_RE,
  toIsoTime,
  type AuditChain,
  type AuditVerb,
  type Clock,
  type ControlAuditLine,
} from '@mcs/shared';

import { retryBusy } from '../platform/fsx.ts';
import { assertNotLink, isMissingFileError } from '../workspace/fsio.ts';

export const AUDIT_FILE = 'control.jsonl';
export const AUDIT_MAX_BYTES = 1024 * 1024;
/** The older files that rotation keeps beside the live one. */
export const AUDIT_KEPT_FILES = 6;
const olderName = (index: number): string => `control.${String(index)}.jsonl`;

const AGGREGATE_MS = 60_000;
const TAIL_BYTES = 64 * 1024;
const FILE_MODE = 0o600;
const BUSY_BUDGET_MS = 1000;
const SALT_BYTES = 32;
const OUTCOME_RE = /^[a-z][a-z0-9_]{0,31}$/;
const HEX_RE = /^[0-9a-f]{12}$/;
/** Verbs that change nothing, and failed bearers: counted, not one line each. So is every refused call. */
const COUNTED: ReadonlySet<AuditVerb> = new Set(['auth', 'whoami', 'ls', 'wait', 'result']);

export interface AuditEvent {
  readonly verb: AuditVerb;
  /** `ok` or a code. */
  readonly outcome: string;
  readonly grant?: { readonly id: string; readonly label: string } | null;
  readonly subject?: string | null;
  readonly session?: string | null;
  /** The size of a prompt. */
  readonly bytes?: number | null;
  /** The answer of `fingerprint`. */
  readonly fp?: string | null;
  /** The call did not succeed and did nothing: it is counted like a read-only one. */
  readonly refused?: boolean;
}

export interface AuditOptions {
  /** The instance folder; the files are in its `audit` folder. */
  readonly dir: string;
  readonly clock: Clock;
  /** Tests only. */
  readonly maxBytes?: number;
  /** Tests only: the source of the key of the fingerprints. */
  readonly random?: (bytes: number) => Buffer;
  /** Tests only: the one write of the audit. */
  readonly appendFile?: (file: string, data: string, options: { mode: number }) => Promise<void>;
}

export interface ControlAudit {
  /** Never rejects. False: the line could not be written. A read-only or refused call is counted and answers true at once. */
  record(event: AuditEvent): Promise<boolean>;
  /** Names a prompt without holding it: keyed, the key lives as long as this object. */
  fingerprint(prompt: string): string;
  /** A sign-in link was made: its own line, whatever the mode. */
  accessCodeMinted(): Promise<boolean>;
  accessCodes(): { lastAt: number | null; count: number };
  /** Writes the counted lines whose minute is over. */
  sweep(): Promise<void>;
  /** Writes every counted line and waits for the writes (shutdown). */
  flush(): Promise<void>;
  /** The newest lines, oldest first; `total` is the number of the newest one. */
  tail(limit: number): Promise<{ lines: ControlAuditLine[]; total: number }>;
  /** False after a line could not be written, until one could. */
  healthy(): boolean;
  onFailure(listener: () => void): () => void;
}

/** A line without what the write gives it. */
type Draft = Omit<ControlAuditLine, 'v' | 'seq' | 't' | 'prev'>;

/** Where the next line goes. */
interface Position {
  readonly seq: number;
  readonly prev: string | null;
  readonly size: number;
  /** The file ends inside a line (a crash in a write). */
  readonly unterminated: boolean;
}

const hashOf = (line: string): string => createHash('sha256').update(line, 'utf8').digest('hex').slice(0, 12);

function parseLine(text: string): ControlAuditLine | null {
  try {
    const parsed = ControlAuditLineSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The indexes of the lines that are not readable or do not follow the line before them: a removed or a changed line. */
export function brokenChainLines(lines: readonly string[]): number[] {
  const broken: number[] = [];
  for (let index = 1; index < lines.length; index += 1) {
    if (parseLine(lines[index] ?? '')?.prev !== hashOf(lines[index - 1] ?? '')) broken.push(index);
  }
  return broken;
}

type ReadText = (file: string) => Promise<string>;

/** One read of the kept files, oldest first, as one chain. */
async function readChain(folder: string, read: ReadText): Promise<AuditChain> {
  assertNotLink(folder);
  const older = Array.from({ length: AUDIT_KEPT_FILES }, (_, index) => olderName(AUDIT_KEPT_FILES - index));
  const lines: string[] = [];
  const places: NonNullable<AuditChain['first']>[] = [];
  for (const name of [...older, AUDIT_FILE]) {
    const file = path.join(folder, name);
    assertNotLink(file);
    let text: string;
    try {
      text = await read(file);
    } catch (error) {
      if (isMissingFileError(error)) continue;
      throw error;
    }
    const pieces = text.split('\n');
    // Half a line at the end of the live file is the running app inside a write. The next line closes it, and it then counts.
    if (name === AUDIT_FILE && parseLine(pieces.at(-1) ?? '') === null) pieces.pop();
    for (const [index, piece] of pieces.entries()) {
      if (piece === '') continue;
      lines.push(piece);
      places.push({ file: name, line: index + 1 });
    }
  }
  const broken = brokenChainLines(lines);
  // No line stands before the first one that is kept: only its own shape says anything about it.
  if (lines.length > 0 && parseLine(lines[0] ?? '') === null) broken.unshift(0);
  const [first] = broken;
  return { checked: lines.length, broken: broken.length, first: first === undefined ? null : (places[first] ?? null) };
}

/**
 * Checks the chain over every kept file of the audit of an instance folder; null when the files cannot be read. The chain
 * has no key: it shows a removed or changed middle line, not a cut at either end or a log that was written again. `read` is
 * for tests.
 */
export async function checkAuditChain(
  dir: string,
  read: ReadText = (file) => readFile(file, 'utf8'),
): Promise<AuditChain | null> {
  const folder = path.join(dir, 'audit');
  try {
    const chain = await readChain(folder, read);
    // The running app can rotate between the reads of two files: a break counts only when a second read finds it too.
    return chain.broken === 0 ? chain : await readChain(folder, read);
  } catch {
    return null;
  }
}

/** The complete and the half written lines at the end of a file, or null when there is no file. */
async function readEnd(file: string): Promise<{ lines: string[]; size: number; unterminated: boolean } | null> {
  assertNotLink(file);
  let handle;
  try {
    handle = await open(file, 'r');
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
  try {
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(Math.min(size, TAIL_BYTES));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, size - buffer.length);
    const text = buffer.toString('utf8', 0, bytesRead);
    // The first piece of a cut file is the end of a line.
    const pieces = text.split('\n').slice(size > buffer.length ? 1 : 0);
    return { lines: pieces.filter((line) => line !== ''), size, unterminated: text !== '' && !text.endsWith('\n') };
  } finally {
    await handle.close();
  }
}

const whenBusy = <T>(op: () => Promise<T>): Promise<T> =>
  retryBusy(op, {
    startedAt: performance.now(),
    budgetMs: BUSY_BUDGET_MS,
    now: () => performance.now(),
    sleep: (ms) => sleep(ms),
  });

function draftOf(event: AuditEvent): Draft {
  const name = (value: string | null | undefined): string | null =>
    typeof value === 'string' && TERMINAL_NAME_RE.test(value) ? value : null;
  const grant = event.grant && GRANT_ID_RE.test(event.grant.id) ? event.grant : null;
  const bytes = event.bytes ?? null;
  return {
    grant: grant?.id ?? null,
    label: grant !== null && GRANT_LABEL_RE.test(grant.label) ? grant.label : null,
    subject: name(event.subject),
    verb: event.verb,
    session: name(event.session),
    outcome: OUTCOME_RE.test(event.outcome) ? event.outcome : 'invalid',
    bytes: bytes !== null && Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null,
    fp: typeof event.fp === 'string' && HEX_RE.test(event.fp) ? event.fp : null,
    count: 1,
  };
}

export function createControlAudit(o: AuditOptions): ControlAudit {
  const { clock } = o;
  const maxBytes = o.maxBytes ?? AUDIT_MAX_BYTES;
  const append = o.appendFile ?? ((file, data, options) => appendToFile(file, data, options));
  const salt = (o.random ?? randomBytes)(SALT_BYTES);
  const folder = path.join(o.dir, 'audit');
  const live = path.join(folder, AUDIT_FILE);
  const older = (index: number): string => path.join(folder, olderName(index));
  const listeners = new Set<() => void>();
  const counted = new Map<string, { since: number; draft: Draft }>();
  let position: Position | null = null;
  let recent: ControlAuditLine[] | null = null;
  let healthy = true;
  let codes: { lastAt: number | null; count: number } = { lastAt: null, count: 0 };
  let queue: Promise<unknown> = Promise.resolve();

  /** One file operation at a time, in the order of the calls. */
  const serial = <T>(op: () => Promise<T>): Promise<T> => {
    const run = queue.then(op);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  /** Reads the end of the log: the live file, or the newest older one when a rotation was the last thing that happened. */
  const load = async (): Promise<Position> => {
    assertNotLink(folder);
    const current = await readEnd(live);
    let lines = current?.lines ?? [];
    if (lines.length === 0) lines = (await readEnd(older(1)))?.lines ?? [];
    const read = lines.map(parseLine).filter((line) => line !== null);
    recent ??= read.slice(-CONTROL_LIMITS.auditTailMax);
    const last = lines.at(-1);
    return {
      seq: read.at(-1)?.seq ?? 0,
      prev: last === undefined ? null : hashOf(last),
      size: current?.size ?? 0,
      unterminated: current?.unterminated ?? false,
    };
  };

  const rotate = async (): Promise<void> => {
    // Only up to the first free number: a rotation that is tried again shifts nothing twice and deletes nothing more.
    let free = 1;
    while (free < AUDIT_KEPT_FILES && lstatSync(older(free), { throwIfNoEntry: false }) !== undefined) free += 1;
    // With no free number this deletes the oldest file; else there is nothing to delete.
    await rm(older(free), { force: true });
    for (let index = free - 1; index >= 1; index -= 1) await whenBusy(() => rename(older(index), older(index + 1)));
    await whenBusy(() => rename(live, older(1)));
  };

  const appendLine = async (draft: Draft): Promise<void> => {
    assertNotLink(folder);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    assertNotLink(live);
    const at = position ?? (await load());
    const line = ControlAuditLineSchema.parse({
      ...draft,
      v: 1,
      seq: at.seq + 1,
      t: toIsoTime(clock.now()),
      prev: at.prev,
    });
    const text = JSON.stringify(line);
    let data = `${at.unterminated ? '\n' : ''}${text}\n`;
    let size = at.size;
    if (size > 0 && size + Buffer.byteLength(data) > maxBytes) {
      await rotate();
      size = 0;
      data = `${text}\n`;
    }
    await whenBusy(() => append(live, data, { mode: FILE_MODE }));
    position = { seq: line.seq, prev: hashOf(text), size: size + Buffer.byteLength(data), unterminated: false };
    recent = [...(recent ?? []), line].slice(-CONTROL_LIMITS.auditTailMax);
  };

  const write = (draft: Draft): Promise<boolean> =>
    serial(async () => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await appendLine(draft);
          healthy = true;
          return true;
        } catch {
          // Whatever reached the disk is read again before the next line. The error is not kept: it can hold a path.
          position = null;
        }
      }
      healthy = false;
      for (const listener of listeners) listener();
      return false;
    });

  const writeCounted = async (due: (since: number) => boolean): Promise<void> => {
    const writes: Promise<boolean>[] = [];
    for (const [key, entry] of counted) {
      if (!due(entry.since)) continue;
      counted.delete(key);
      writes.push(write(entry.draft));
    }
    await Promise.all(writes);
  };

  const sweep = (): Promise<void> => {
    const now = clock.now();
    return writeCounted((since) => now - since >= AGGREGATE_MS);
  };

  const count = (draft: Draft): void => {
    const key = `${String(draft.grant)}|${draft.verb}|${draft.outcome}`;
    const entry = counted.get(key);
    if (entry === undefined) {
      counted.set(key, { since: clock.now(), draft });
      return;
    }
    const same = <T>(a: T, b: T): T | null => (a === b ? a : null);
    entry.draft = {
      ...entry.draft,
      session: same(entry.draft.session, draft.session),
      subject: same(entry.draft.subject, draft.subject),
      bytes: same(entry.draft.bytes, draft.bytes),
      fp: same(entry.draft.fp, draft.fp),
      count: entry.draft.count + 1,
    };
  };

  const record = (event: AuditEvent): Promise<boolean> => {
    // The counted lines of a minute that is over go first.
    void sweep();
    const draft = draftOf(event);
    if (!COUNTED.has(draft.verb) && event.refused !== true) return write(draft);
    count(draft);
    return Promise.resolve(true);
  };

  return {
    record,
    fingerprint: (prompt) =>
      createHmac('sha256', salt).update(prompt.replace(/\r\n?/g, '\n').trim(), 'utf8').digest('hex').slice(0, 12),
    accessCodeMinted() {
      codes = { lastAt: clock.now(), count: codes.count + 1 };
      return record({ verb: 'access_code', outcome: 'ok' });
    },
    accessCodes: () => ({ ...codes }),
    sweep,
    async flush() {
      await writeCounted(() => true);
      await queue;
    },
    tail: (limit) =>
      serial(async () => {
        if (recent === null) {
          try {
            position = await load();
          } catch {
            return { lines: [], total: 0 };
          }
        }
        const lines = recent ?? [];
        return { lines: lines.slice(Math.max(0, lines.length - limit)), total: lines.at(-1)?.seq ?? 0 };
      }),
    healthy: () => healthy,
    onFailure(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
