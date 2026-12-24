// The read side and the lifecycle of the restore list (ADR 0113), over the store (the file) and the recorder (the rules RR1 to
// RR10):
//   - `start` is the boot (RB1 to RB4): open a run over the file, hand the carried entries to the recorder and ask the importer
//     for their sessions. With the policy `off` nothing is read or written; a file that cannot be written to (a newer format, a
//     disk that fails) leaves the feature unavailable for this run and the file as it is. `start` never rejects;
//   - `list` says what can be offered (RX1): an entry that a live terminal owns is not listed, every other one gets its status from
//     `resumeEligibility`, at most 8 questions at once;
//   - `freeze` is the end of the run, with the reason of the shutdown; `stop` without one records `signal`.
// Nothing here starts a process: a restore is the browser's call of the resume route. No id, name or path reaches a log.
import {
  isoMsZ,
  type Clock,
  type RestorableEntry,
  type ResumeEligibility,
  type TerminalLink,
  type TerminalRestorable,
} from '@mcs/shared';

import { ResumeRefusal } from '../folders/resume.ts';
import type { FolderService } from '../folders/service.ts';
import type { TerminalLinker } from '../link/types.ts';
import { folderKeyOfPath } from '../projects/folder-key.ts';
import type { TerminalLogger } from './manager.ts';
import type { DrainInfo, RestoreRecorder } from './restore-recorder.ts';
import type { RestoreEntry, RestoreLastRun, RestoreStore } from './restore-store.ts';
import type { TerminalChange } from './types.ts';

/** How long after the boot a session that the database does not know is still being looked for. */
export const RESTORE_CHECKING_MS = 30_000;
/** Eligibility questions under way at once. */
export const RESTORE_CHECK_PARALLEL = 8;

export interface RestoreService {
  /** RB1 to RB4. Safe to call twice; never rejects. */
  start(): Promise<void>;
  /** RX1: the wire shape of the list without `generatedAt`. */
  list(): Promise<TerminalRestorable>;
  /** A person's Forget: idempotent, answers how many entries went. */
  forget(ids: readonly string[]): Promise<number>;
  /** A terminal resumed `sessionId` (not a copy of it). */
  adopt(terminalName: string, sessionId: string): void;
  onTerminalChange(change: TerminalChange): void;
  onLinkChange(name: string, link: TerminalLink): void;
  /** Ends all recording and writes the end of the run; the first call wins. Never rejects. Default: the reason `signal`. */
  freeze(info?: DrainInfo): Promise<void>;
  /** `freeze` when no drain came, then the timers go. Never rejects. */
  stop(): Promise<void>;
}

export interface RestoreServiceDeps {
  readonly store: Pick<RestoreStore, 'load' | 'begin'>;
  readonly recorder: RestoreRecorder;
  readonly clock: Clock;
  readonly logger: Pick<TerminalLogger, 'info' | 'warn'>;
  /** `terminal.restore`. */
  readonly policy: TerminalRestorable['policy'];
  /** `terminal.restoreSpacingMs`. */
  readonly spacingMs: number;
  /** `terminal.maxSessions`. */
  readonly maxSessions: number;
  readonly folders: Pick<FolderService, 'resumeEligibility'>;
  readonly linker: Pick<TerminalLinker, 'sessionOwner'>;
  /** Asks the importer to look for a session soon. */
  readonly hintSession: (sessionId: string) => void;
  /** `TerminalService.liveCount`: the terminals that the end of a run counts. */
  readonly liveCount: () => number;
  readonly bootedAtMs: number;
}

type Status = Pick<RestorableEntry, 'status' | 'blocked' | 'forkAllowed'>;

/** Runs at most `max` of the jobs at once, the others wait in call order. */
function limiter(max: number): <T>(job: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (job) => {
    // a job that ends hands its place to the next one, so `active` stays while somebody waits
    if (active < max) active += 1;
    else
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
      });
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next === undefined) active -= 1;
      else next();
    }
  };
}

/** The last folder of a path, for display. */
function nameOf(folder: string): string {
  const last = folder.split(/[\\/]/).findLast((part) => part !== '');
  return (last ?? folder).slice(0, 255);
}

export function createRestoreService(deps: RestoreServiceDeps): RestoreService {
  const { store, recorder, clock, logger, policy, folders, linker } = deps;
  const limited = limiter(RESTORE_CHECK_PARALLEL);
  let starting: Promise<void> | null = null;
  /** True while `start` has not answered yet. */
  let opening = false;
  /** True once a run is open: only then does anything read the list or change the file. */
  let active = false;
  let lastRun: RestoreLastRun | null = null;

  async function open(): Promise<void> {
    try {
      // a read first: it says what was dropped and whether the last run was still open, and it writes nothing
      const found = await store.load();
      if (found.dropped > 0) logger.warn('terminal.restore_dropped', { count: found.dropped });
      const { previous, entries } = await store.begin();
      lastRun = previous;
      recorder.seed(entries);
      active = true;
      logger.info('terminal.restore_loaded', { count: entries.length });
      if (found.running) logger.info('terminal.restore_unclean', { count: previous?.terminals ?? 0 });
      for (const entry of entries) deps.hintSession(entry.sessionId);
    } catch {
      logger.warn('terminal.restore_unavailable', { code: 'state_unwritable' });
    } finally {
      opening = false;
    }
  }

  /** Null for an entry that a terminal turned out to own. */
  async function statusOf(sessionId: string): Promise<Status | null> {
    let decision: ResumeEligibility;
    try {
      decision = await folders.resumeEligibility(sessionId);
    } catch (error) {
      if (!(error instanceof ResumeRefusal) || error.code !== 'session_not_found') throw error;
      // the importer was asked at the boot and may not be done yet
      return clock.now() - deps.bootedAtMs < RESTORE_CHECKING_MS
        ? { status: 'checking', blocked: null, forkAllowed: false }
        : { status: 'blocked', blocked: 'transcript_gone', forkAllowed: false };
    }
    const { allowed, reason, forkAllowed } = decision;
    if (reason === 'live_in_terminal') return null;
    if (allowed) return { status: 'restorable', blocked: null, forkAllowed };
    return { status: 'blocked', blocked: reason ?? 'folder_unknown', forkAllowed };
  }

  async function rowOf(entry: RestoreEntry, ended: ReadonlySet<string>): Promise<RestorableEntry | null> {
    const status = await limited(() => statusOf(entry.sessionId));
    if (status === null) return null;
    const key = folderKeyOfPath(entry.path);
    return {
      id: entry.id,
      sessionId: entry.sessionId,
      name: nameOf(entry.path),
      path: entry.path,
      // as in the row of a terminal: a name that was cut has no key here
      folderKey: key.prefix || key.key === '' ? null : key.key,
      startedAt: isoMsZ(entry.startedAtMs),
      lastSeenAt: isoMsZ(entry.lastSeenAtMs),
      origin: ended.has(entry.id) ? 'ended' : 'previous',
      ...status,
    };
  }

  function freeze(info: DrainInfo = { reason: 'signal', force: false }): Promise<void> {
    if (active) return recorder.freeze(info, deps.liveCount());
    // a stop during the boot: the run that is being opened has to be closed too
    if (opening && starting !== null) return starting.then(() => freeze(info));
    return Promise.resolve();
  }

  return {
    start() {
      if (policy === 'off') return Promise.resolve();
      if (starting === null) {
        opening = true;
        starting = open();
      }
      return starting;
    },
    async list() {
      const answer = { policy, spacingMs: deps.spacingMs, maxSessions: deps.maxSessions };
      if (!active) return { ...answer, available: false, lastRun: null, entries: [] };
      const ended = recorder.endedThisRun();
      const rows = await Promise.all(
        recorder
          .entries()
          .filter((entry) => linker.sessionOwner(entry.sessionId) === null)
          .map((entry) => rowOf(entry, ended)),
      );
      return {
        ...answer,
        available: true,
        lastRun:
          lastRun === null
            ? null
            : {
                id: lastRun.id,
                endedAt: isoMsZ(lastRun.endedAtMs),
                reason: lastRun.reason,
                forced: lastRun.forced,
                terminals: lastRun.terminals,
              },
        entries: rows.filter((row) => row !== null),
      };
    },
    forget: (ids) => Promise.resolve(active ? recorder.forget(ids) : 0),
    adopt(terminalName, sessionId) {
      if (active) recorder.adopt(terminalName, sessionId);
    },
    onTerminalChange(change) {
      if (active) recorder.onTerminalChange(change);
    },
    onLinkChange(name, link) {
      if (active) recorder.onLinkChange(name, link);
    },
    freeze,
    async stop() {
      await freeze();
      recorder.dispose();
    },
  };
}
