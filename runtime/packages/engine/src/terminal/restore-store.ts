// The list of open conversations of the workspace (ADR 0113): `<instanceDir>/data/terminal-restore.json`, format v1,
// `{"schema_version":1,"updatedAt":"<iso>","running":true,"runId":"<hex>","lastRun":{...}|null,"entries":[...]}`. An entry is a
// session id, the launch folder and two times: never output, a prompt, a title, a token, an argument or the environment.
//
// The file follows `folders/user-folders.ts`: atomic writes with mode 0600 (a no-op on Windows, where the ACL of the profile
// applies), one promise chain, a read cap, a corrupt file kept once as `.bad` before it is replaced, and a file of a newer format
// never overwritten. Any local process may write the file, so every entry is checked again on read; an entry that fails is dropped.
// The stored path is for display and grouping only: what starts a terminal takes its folder from the database.
//
// This module holds no rule about terminals (that is `restore-recorder.ts`) and logs nothing.
import { randomBytes } from 'node:crypto';
import path from 'node:path';

import {
  RESTORE_ENTRY_ID_RE,
  RESTORE_ENTRY_TTL_DAYS,
  RESTORE_MAX_ENTRIES,
  RestoreLastRunSchema,
  windowsFolderPath,
  type RestoreReason,
} from '@mcs/shared';
import { SID_RE } from '@mcs/shared/protocol';

import { nodeUserFoldersFs, type UserFoldersFs } from '../folders/user-folders.ts';
import { hostPlatform } from '../platform/host.ts';

export const RESTORE_SCHEMA_VERSION = 1;
/** The file is read up to this size; a larger file is corrupt. */
export const RESTORE_READ_MAX_BYTES = 128 * 1024;
/** A stored path has at most this many characters. */
const PATH_MAX = 1024;
const TTL_MS = RESTORE_ENTRY_TTL_DAYS * 24 * 60 * 60 * 1000;
/** The last instant whose ISO form has a four digit year: a time beyond it cannot travel on the wire. */
const TIME_MAX_MS = Date.UTC(9999, 11, 31);
const RUN_ID_RE = /^[0-9a-f]{12}$/;

/** The restore file of an instance folder. */
export function restoreFileOf(instanceDir: string): string {
  return path.join(instanceDir, 'data', 'terminal-restore.json');
}

/** Twelve lower case hex characters: a run id, and the tail of an entry id. */
export function newRestoreId(): string {
  return randomBytes(6).toString('hex');
}

/** A write that did not happen. The message names the code only: a path never enters an error message. */
export class RestoreStoreError extends Error {
  readonly code = 'state_unwritable';

  constructor(cause?: unknown) {
    super('restore store: state_unwritable', cause === undefined ? undefined : { cause });
    this.name = 'RestoreStoreError';
  }
}

export type RestoreFileState = 'ok' | 'absent' | 'corrupt' | 'newer_version';

export interface RestoreEntry {
  /** `r_` and twelve hex characters. */
  readonly id: string;
  readonly sessionId: string;
  /** The launch folder as `windowsFolderPath` spells it. */
  readonly path: string;
  readonly startedAtMs: number;
  readonly lastSeenAtMs: number;
}

export interface RestoreLastRun {
  readonly id: string;
  readonly endedAtMs: number;
  readonly reason: RestoreReason;
  readonly forced: boolean;
  readonly terminals: number;
}

export interface RestoreSnapshot {
  readonly state: RestoreFileState;
  /** True while a run is open: a file that says so at the start of a run ended uncleanly. */
  readonly running: boolean;
  readonly runId: string | null;
  readonly lastRun: RestoreLastRun | null;
  readonly entries: readonly RestoreEntry[];
  readonly updatedAtMs: number | null;
  /** Entries of the file that failed a check at the last read (a count for the log). */
  readonly dropped: number;
}

export type RestoreStoreFs = Pick<UserFoldersFs, 'readText' | 'writeAtomic' | 'keepCopy'>;

export interface RestoreStoreOptions {
  readonly file: string;
  readonly now: () => number;
  readonly fs?: RestoreStoreFs;
  /** Which spelling of a path is valid (default: the host). */
  readonly win32?: boolean;
  /** Twelve hex characters (default: random). */
  readonly newId?: () => string;
}

export interface RestoreStore {
  /** Reads the file; never throws and never writes. While a run is open `snapshot()` keeps what this run holds. */
  load(): Promise<RestoreSnapshot>;
  /** The last change of this run; before `begin()`, the last load. */
  snapshot(): RestoreSnapshot;
  /**
   * Opens a run: reads the file, decides how the previous run ended, and writes `running: true` with a new run id and the entries
   * that are still valid. Throws `RestoreStoreError`.
   */
  begin(): Promise<{ readonly previous: RestoreLastRun | null; readonly entries: readonly RestoreEntry[] }>;
  /** Replaces the list; the rest of the file is this run's. Throws `RestoreStoreError`. */
  replace(entries: readonly RestoreEntry[]): Promise<void>;
  /** Closes the run (`running: false`), with the list in the same write when one is given. Throws `RestoreStoreError`. */
  finish(lastRun: RestoreLastRun, entries?: readonly RestoreEntry[]): Promise<void>;
}

export interface RestoreSummary {
  readonly state: RestoreFileState;
  readonly running: boolean;
  readonly entries: number;
  readonly lastRun: RestoreLastRun | null;
  readonly runId: string | null;
  readonly updatedAtMs: number | null;
}

interface Loaded {
  readonly snapshot: RestoreSnapshot;
  /** The file exists and could not be used: the next write keeps it as `.bad`. */
  readonly keepBad: boolean;
  /** The file exists and could not be read at all: a write could destroy data. */
  readonly unreadable: boolean;
}

function emptySnapshot(state: RestoreFileState): RestoreSnapshot {
  return { state, running: false, runId: null, lastRun: null, entries: [], updatedAtMs: null, dropped: 0 };
}

const ABSENT: Loaded = { snapshot: emptySnapshot('absent'), keepBad: false, unreadable: false };
const DAMAGED: Loaded = { snapshot: emptySnapshot('corrupt'), keepBad: true, unreadable: false };
const UNREADABLE: Loaded = { snapshot: emptySnapshot('corrupt'), keepBad: false, unreadable: true };
const NEWER: Loaded = { snapshot: emptySnapshot('newer_version'), keepBad: false, unreadable: false };

function isPlain(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function timeOf(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= TIME_MAX_MS ? parsed : null;
}

function entryOf(value: unknown, win32: boolean): RestoreEntry | null {
  if (!isPlain(value)) return null;
  const { id, sessionId, path: folder } = value;
  if (typeof id !== 'string' || !RESTORE_ENTRY_ID_RE.test(id)) return null;
  if (typeof sessionId !== 'string' || !SID_RE.test(sessionId)) return null;
  if (typeof folder !== 'string' || folder.length > PATH_MAX) return null;
  const normalized = windowsFolderPath(folder, win32);
  const startedAtMs = timeOf(value['startedAt']);
  const lastSeenAtMs = timeOf(value['lastSeenAt']);
  if (normalized === null || startedAtMs === null || lastSeenAtMs === null) return null;
  return { id, sessionId, path: normalized, startedAtMs, lastSeenAtMs };
}

function lastRunOf(value: unknown): RestoreLastRun | null {
  const parsed = RestoreLastRunSchema.safeParse(value);
  if (!parsed.success) return null;
  const { id, endedAt, reason, forced, terminals } = parsed.data;
  const endedAtMs = timeOf(endedAt);
  return endedAtMs === null ? null : { id, endedAtMs, reason, forced, terminals };
}

/** At most 64 entries, the oldest last-seen dropped first; the order of the list is kept. */
function capped(entries: readonly RestoreEntry[]): readonly RestoreEntry[] {
  const over = entries.length - RESTORE_MAX_ENTRIES;
  if (over <= 0) return entries;
  const oldest = new Set([...entries].sort((a, b) => a.lastSeenAtMs - b.lastSeenAtMs).slice(0, over));
  return entries.filter((entry) => !oldest.has(entry));
}

function parseState(text: string, now: number, win32: boolean): Loaded {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return DAMAGED;
  }
  if (!isPlain(parsed)) return DAMAGED;
  const version = parsed['schema_version'];
  if (typeof version === 'number' && Number.isInteger(version) && version > RESTORE_SCHEMA_VERSION) return NEWER;
  const list = parsed['entries'];
  const running = parsed['running'];
  if (version !== RESTORE_SCHEMA_VERSION || !Array.isArray(list) || typeof running !== 'boolean') return DAMAGED;
  const candidates: unknown[] = list;
  const entries: RestoreEntry[] = [];
  const ids = new Set<string>();
  const sessions = new Set<string>();
  let dropped = 0;
  for (const candidate of candidates) {
    const entry = entryOf(candidate, win32);
    if (entry === null || ids.has(entry.id) || sessions.has(entry.sessionId)) {
      dropped += 1;
      continue;
    }
    ids.add(entry.id);
    sessions.add(entry.sessionId);
    // an age below zero (the clock went back) counts as fresh
    if (now - entry.lastSeenAtMs <= TTL_MS) entries.push(entry);
  }
  const runId = parsed['runId'];
  return {
    snapshot: {
      state: 'ok',
      running,
      runId: typeof runId === 'string' && RUN_ID_RE.test(runId) ? runId : null,
      lastRun: lastRunOf(parsed['lastRun']),
      entries: capped(entries),
      updatedAtMs: timeOf(parsed['updatedAt']),
      dropped,
    },
    keepBad: false,
    unreadable: false,
  };
}

async function readState(fs: RestoreStoreFs, file: string, now: number, win32: boolean): Promise<Loaded> {
  try {
    const read = await fs.readText(file, RESTORE_READ_MAX_BYTES);
    switch (read.kind) {
      case 'absent':
        return ABSENT;
      case 'too_large':
        return DAMAGED;
      case 'unreadable':
        return UNREADABLE;
      case 'text':
        return parseState(read.text, now, win32);
    }
  } catch {
    return UNREADABLE;
  }
}

const iso = (ms: number): string => new Date(ms).toISOString();

function bodyOf(snapshot: RestoreSnapshot, now: number): string {
  const { running, runId, lastRun, entries } = snapshot;
  const body = {
    schema_version: RESTORE_SCHEMA_VERSION,
    updatedAt: iso(now),
    running,
    runId,
    lastRun:
      lastRun === null
        ? null
        : {
            id: lastRun.id,
            endedAt: iso(lastRun.endedAtMs),
            reason: lastRun.reason,
            forced: lastRun.forced,
            terminals: lastRun.terminals,
          },
    entries: entries.map((entry) => ({
      id: entry.id,
      sessionId: entry.sessionId,
      path: entry.path,
      startedAt: iso(entry.startedAtMs),
      lastSeenAt: iso(entry.lastSeenAtMs),
    })),
  };
  return `${JSON.stringify(body, null, 2)}\n`;
}

export function createRestoreStore(options: RestoreStoreOptions): RestoreStore {
  const fs = options.fs ?? nodeUserFoldersFs;
  const win32 = options.win32 ?? hostPlatform === 'win32';
  const newId = options.newId ?? newRestoreId;
  const badFile = `${options.file}.bad`;
  let current: RestoreSnapshot = ABSENT.snapshot;
  let chain: Promise<unknown> = Promise.resolve();
  /** Between `begin()` and `finish()` the memory is the truth: a later write recreates a file that was lost. */
  let open = false;

  /** One change at a time, in call order; a failed change does not stop the next one. */
  function serialized<T>(job: () => Promise<T>): Promise<T> {
    const run = chain.then(job, job);
    chain = run.catch(() => undefined);
    return run;
  }

  /** The file as it is now; refuses to go on when a write would destroy a newer or an unreadable one. */
  async function writableState(): Promise<Loaded> {
    const loaded = await readState(fs, options.file, options.now(), win32);
    if (loaded.unreadable || loaded.snapshot.state === 'newer_version') throw new RestoreStoreError();
    return loaded;
  }

  async function write(
    next: Pick<RestoreSnapshot, 'running' | 'runId' | 'lastRun' | 'entries'>,
    keepBad: boolean,
  ): Promise<void> {
    const now = options.now();
    const snapshot: RestoreSnapshot = {
      state: 'ok',
      running: next.running,
      runId: next.runId,
      lastRun: next.lastRun,
      entries: capped(next.entries),
      updatedAtMs: now,
      dropped: 0,
    };
    try {
      if (keepBad) await fs.keepCopy(options.file, badFile);
      await fs.writeAtomic(options.file, bodyOf(snapshot, now));
    } catch (error) {
      throw new RestoreStoreError(error);
    }
    current = snapshot;
  }

  return {
    load: () =>
      serialized(async () => {
        const { snapshot } = await readState(fs, options.file, options.now(), win32);
        if (!open) current = snapshot;
        return snapshot;
      }),
    snapshot: () => current,
    begin: () =>
      serialized(async () => {
        const loaded = await writableState();
        const { snapshot } = loaded;
        const previous: RestoreLastRun | null = snapshot.running
          ? {
              id: snapshot.runId ?? newId(),
              endedAtMs: snapshot.updatedAtMs ?? options.now(),
              reason: 'unclean',
              forced: false,
              terminals: snapshot.entries.length,
            }
          : snapshot.lastRun;
        await write({ running: true, runId: newId(), lastRun: previous, entries: snapshot.entries }, loaded.keepBad);
        open = true;
        return { previous, entries: current.entries };
      }),
    replace: (entries) =>
      serialized(async () => {
        const { keepBad } = await writableState();
        await write({ running: current.running, runId: current.runId, lastRun: current.lastRun, entries }, keepBad);
      }),
    finish: (lastRun, entries) =>
      serialized(async () => {
        const { keepBad } = await writableState();
        await write({ running: false, runId: current.runId, lastRun, entries: entries ?? current.entries }, keepBad);
        open = false;
      }),
  };
}

/** Read-only, for `caw status` and the doctor: works while the app is down and never writes. */
export async function readRestoreSummary(
  file: string,
  fs: RestoreStoreFs = nodeUserFoldersFs,
  options: { readonly now?: () => number; readonly win32?: boolean } = {},
): Promise<RestoreSummary> {
  const now = (options.now ?? Date.now)();
  const { snapshot } = await readState(fs, file, now, options.win32 ?? hostPlatform === 'win32');
  return {
    state: snapshot.state,
    running: snapshot.running,
    entries: snapshot.entries.length,
    lastRun: snapshot.lastRun,
    runId: snapshot.runId,
    updatedAtMs: snapshot.updatedAtMs,
  };
}
