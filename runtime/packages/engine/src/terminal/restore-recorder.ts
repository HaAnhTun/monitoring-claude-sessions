// What the restore list records (ADR 0113): the rules RR1 to RR10 over the events of the terminal service and of the linker.
// The list lives in memory; `restore-store.ts` writes it. Nothing here starts or stops a process, and no id, name or path reaches
// a log.
//
// RR1  a link that is `linked` with a tracked transcript records its session (a carried entry of that session is adopted)
// RR2  the entry of a terminal follows the session id of the terminal
// RR3  a link change refreshes `lastSeenAtMs` at most once a minute; the freeze sets it for every live terminal
// RR4  one write 500 ms after the first change of a burst
// RR5  `killed` removes at once
// RR6  `exited` with code 0 removes after a 5 s grace
// RR7  any other exit and `lost` keep the entry, marked as ended in this run
// RR8  `shutdown` never removes
// RR9  the freeze of a shutdown ends all recording, cancels the graces and writes the end of the run
// RR10 at most 64 entries: the oldest that no live terminal owns go first
// An entry that two terminals own (a resume of a live session) is removed only with its last owner.
import { RESTORE_MAX_ENTRIES, type Clock, type TerminalLink } from '@mcs/shared';
import { SID_RE, type ControlShutdownReason } from '@mcs/shared/protocol';

import type { TerminalLogger } from './manager.ts';
import { newRestoreId, type RestoreEntry, type RestoreStore } from './restore-store.ts';
import type { SessionExit, TerminalChange } from './types.ts';

export const RESTORE_EXIT_GRACE_MS = 5000;
export const RESTORE_WRITE_DEBOUNCE_MS = 500;
export const RESTORE_TOUCH_MS = 60_000;
/** A write that keeps failing is logged at most this often. */
const WARN_EVERY_MS = 60_000;

/** Why the run ends: the reason and the force flag of the shutdown request. */
export interface DrainInfo {
  readonly reason: ControlShutdownReason;
  readonly force: boolean;
}

export interface RestoreRecorder {
  /** The entries carried from the last run; one that names a session already held is left out. */
  seed(entries: readonly RestoreEntry[]): void;
  /** The list as it is now, written or not. */
  entries(): readonly RestoreEntry[];
  onTerminalChange(change: TerminalChange): void;
  onLinkChange(name: string, link: TerminalLink): void;
  /** A terminal resumed `sessionId`: its entry becomes the one of that terminal, whatever id the session continues under. */
  adopt(terminalName: string, sessionId: string): void;
  /** A person's Forget. Ids that a live terminal owns are ignored; returns how many entries went. */
  forget(ids: readonly string[]): number;
  /** The ids of the entries kept after an abnormal end in this run (RR7). */
  endedThisRun(): ReadonlySet<string>;
  /** Idempotent, the first call wins. Recording stops at once; the promise resolves when the file is written. Never rejects. */
  freeze(info: DrainInfo, terminals: number): Promise<void>;
  frozen(): boolean;
  /** Clears the timers and writes nothing. */
  dispose(): void;
}

export interface RestoreRecorderDeps {
  readonly store: Pick<RestoreStore, 'replace' | 'finish' | 'snapshot'>;
  readonly clock: Clock;
  readonly logger: Pick<TerminalLogger, 'warn'>;
  /** Twelve hex characters (default: random). */
  readonly newId?: () => string;
}

interface LiveTerminal {
  readonly cwd: string;
  readonly startedAtMs: number;
  /** The entry this terminal owns, once its session is recorded. */
  entryId: string | null;
}

type Timer = ReturnType<typeof setTimeout>;

export function createRestoreRecorder(deps: RestoreRecorderDeps): RestoreRecorder {
  const { store, clock, logger } = deps;
  const newId = deps.newId ?? newRestoreId;
  const list = new Map<string, RestoreEntry>();
  const terminals = new Map<string, LiveTerminal>();
  /** The pending removals of RR6, by entry id. */
  const graces = new Map<string, Timer>();
  const ended = new Set<string>();
  let writeTimer: Timer | null = null;
  let warnedAt: number | null = null;
  let freezing: Promise<void> | null = null;
  let disposed = false;

  const closed = (): boolean => freezing !== null || disposed;

  function warn(): void {
    const now = clock.now();
    if (warnedAt !== null && now - warnedAt < WARN_EVERY_MS) return;
    warnedAt = now;
    logger.warn('terminal.restore_write_failed', { code: 'state_unwritable' });
  }

  /** RR4: the first change of a burst sets the timer; what follows is in the same write. */
  function changed(): void {
    if (writeTimer !== null) return;
    writeTimer = setTimeout(() => {
      writeTimer = null;
      store.replace([...list.values()]).catch(warn);
    }, RESTORE_WRITE_DEBOUNCE_MS);
    writeTimer.unref();
  }

  function owned(entryId: string, except?: LiveTerminal): boolean {
    for (const terminal of terminals.values()) {
      if (terminal !== except && terminal.entryId === entryId) return true;
    }
    return false;
  }

  function entryOfSession(sessionId: string): RestoreEntry | undefined {
    for (const entry of list.values()) if (entry.sessionId === sessionId) return entry;
    return undefined;
  }

  /** The entry is in use again, or gone: no grace runs and it is not an ended one. */
  function release(entryId: string): void {
    clearTimeout(graces.get(entryId));
    graces.delete(entryId);
    ended.delete(entryId);
  }

  function remove(entryId: string): void {
    release(entryId);
    list.delete(entryId);
    for (const terminal of terminals.values()) if (terminal.entryId === entryId) terminal.entryId = null;
    changed();
  }

  function put(entry: RestoreEntry): void {
    list.set(entry.id, entry);
    changed();
  }

  /** RR10. */
  function cap(): void {
    while (list.size > RESTORE_MAX_ENTRIES) {
      let oldest: RestoreEntry | undefined;
      for (const entry of list.values()) {
        if (!owned(entry.id) && (oldest === undefined || entry.lastSeenAtMs < oldest.lastSeenAtMs)) oldest = entry;
      }
      // cannot happen while `terminal.maxSessions` is at most the cap: then the oldest of all goes
      const gone = oldest ?? list.values().next().value;
      if (gone === undefined) return;
      remove(gone.id);
    }
  }

  /** RR3. */
  function touch(terminal: LiveTerminal): void {
    const entry = terminal.entryId === null ? undefined : list.get(terminal.entryId);
    const now = clock.now();
    if (entry !== undefined && now - entry.lastSeenAtMs >= RESTORE_TOUCH_MS) put({ ...entry, lastSeenAtMs: now });
  }

  /** RR1 and RR2. */
  function record(terminal: LiveTerminal, sessionId: string): void {
    const own = terminal.entryId === null ? undefined : list.get(terminal.entryId);
    if (own?.sessionId === sessionId) {
      touch(terminal);
      return;
    }
    const now = clock.now();
    const other = entryOfSession(sessionId);
    if (own !== undefined && !owned(own.id, terminal)) {
      if (other !== undefined && owned(other.id)) {
        // another terminal holds that session already: this one joins it, and its old entry goes
        remove(own.id);
        terminal.entryId = other.id;
        return;
      }
      if (other !== undefined) remove(other.id);
      put({ ...own, sessionId, lastSeenAtMs: now });
      return;
    }
    if (other !== undefined) {
      terminal.entryId = other.id;
      release(other.id);
      put({ ...other, path: terminal.cwd, lastSeenAtMs: now });
      return;
    }
    const id = `r_${newId()}`;
    terminal.entryId = id;
    put({ id, sessionId, path: terminal.cwd, startedAtMs: terminal.startedAtMs, lastSeenAtMs: now });
    cap();
  }

  /** RR5 to RR8, once the terminal is no longer a live one. */
  function onEnded(entry: RestoreEntry, exit: SessionExit): void {
    const { id } = entry;
    switch (exit.reason) {
      case 'shutdown':
        return;
      case 'killed':
        remove(id);
        return;
      case 'exited':
      case 'lost': {
        put({ ...entry, lastSeenAtMs: clock.now() });
        if (exit.reason !== 'exited' || exit.code !== 0) {
          ended.add(id);
          return;
        }
        release(id);
        const grace = setTimeout(() => {
          graces.delete(id);
          if (!owned(id)) remove(id);
        }, RESTORE_EXIT_GRACE_MS);
        grace.unref();
        graces.set(id, grace);
      }
    }
  }

  function clearTimers(): void {
    if (writeTimer !== null) clearTimeout(writeTimer);
    writeTimer = null;
    for (const grace of graces.values()) clearTimeout(grace);
    graces.clear();
  }

  return {
    seed(entries) {
      for (const entry of entries) {
        if (!list.has(entry.id) && entryOfSession(entry.sessionId) === undefined) list.set(entry.id, entry);
      }
    },
    entries: () => [...list.values()],
    onTerminalChange(change) {
      if (closed()) return;
      const { name, cwd, startedAt } = change.session;
      if (change.type !== 'ended') {
        if (!terminals.has(name)) terminals.set(name, { cwd, startedAtMs: startedAt, entryId: null });
        return;
      }
      const entryId = terminals.get(name)?.entryId ?? null;
      terminals.delete(name);
      const entry = entryId === null ? undefined : list.get(entryId);
      if (entry !== undefined && !owned(entry.id)) onEnded(entry, change.exit);
    },
    onLinkChange(name, link) {
      const terminal = terminals.get(name);
      if (closed() || terminal === undefined) return;
      const { status, sessionId, transcript } = link;
      if (status === 'linked' && transcript === 'tracked' && sessionId !== null && SID_RE.test(sessionId)) {
        record(terminal, sessionId);
      } else {
        touch(terminal);
      }
    },
    adopt(terminalName, sessionId) {
      const terminal = terminals.get(terminalName);
      const entry = entryOfSession(sessionId);
      if (closed() || terminal === undefined || entry === undefined || terminal.entryId === entry.id) return;
      if (terminal.entryId !== null) {
        // the terminal was linked first, under the id the session continues with: the old row is the same conversation
        if (!owned(entry.id)) remove(entry.id);
        return;
      }
      terminal.entryId = entry.id;
      release(entry.id);
      put({ ...entry, path: terminal.cwd, lastSeenAtMs: clock.now() });
    },
    forget(ids) {
      if (closed()) return 0;
      let count = 0;
      for (const id of ids) {
        if (!list.has(id) || owned(id)) continue;
        remove(id);
        count += 1;
      }
      return count;
    },
    endedThisRun: () => new Set(ended),
    freeze(info, liveTerminals) {
      if (freezing !== null) return freezing;
      clearTimers();
      const now = clock.now();
      for (const entry of list.values()) {
        if (owned(entry.id)) list.set(entry.id, { ...entry, lastSeenAtMs: now });
      }
      const lastRun = {
        id: store.snapshot().runId ?? newId(),
        endedAtMs: now,
        reason: info.reason,
        forced: info.force,
        terminals: liveTerminals,
      };
      freezing = store.finish(lastRun, [...list.values()]).catch(warn);
      return freezing;
    },
    frozen: () => freezing !== null,
    dispose() {
      disposed = true;
      clearTimers();
    },
  };
}
