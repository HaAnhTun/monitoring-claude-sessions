// The fakes of the control plane, reached through `@mcs/engine/testing` (design amendment A.13): a monitor that a test fills by
// hand, live terminals that are real `Session` objects over a pseudo terminal the test chooses (the scripted `FakePty`), their
// links, and timers that run on a fake clock. No production file loads this module.
import path from 'node:path';

import type { Clock, StateAssessment, TerminalLink } from '@mcs/shared';

import type { TerminalService } from '../terminal/manager.ts';
import { Session } from '../terminal/session.ts';
import type { CreateSessionRequest, Pty, SessionInfo, TerminalChange } from '../terminal/types.ts';
import type { DisplayEntry } from '../transcript/entries.ts';
import type { TranscriptWindowRequest } from '../transcript/window.ts';
import type { ControlTimers, LinkPort, MonitorPort, MonitorSession, MonitorWindow } from './monitor-port.ts';

function listen<T>(set: Set<T>, listener: T): () => void {
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

// ---- time ------------------------------------------------------------------------------------------------------------------

export interface AdvancingClock extends Clock {
  advance(ms: number): void;
}

export interface FakeTimers extends ControlTimers {
  /** Moves the clock forward and runs what falls due on the way, in time order; promises settle between two timers. */
  advance(ms: number): Promise<void>;
  /** The timers that have not run and were not cleared. */
  pending(): number;
}

const settle = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

export function createFakeTimers(clock: AdvancingClock): FakeTimers {
  const timers = new Map<number, { readonly due: number; readonly callback: () => void }>();
  let ids = 0;
  const next = (until: number): number | undefined => {
    let found: number | undefined;
    let due = until;
    for (const [id, timer] of timers) {
      if (timer.due <= due && (found === undefined || timer.due < due)) {
        found = id;
        due = timer.due;
      }
    }
    return found;
  };
  return {
    setTimeout(callback, ms) {
      ids += 1;
      timers.set(ids, { due: clock.now() + Math.max(0, ms), callback });
      return ids;
    },
    clearTimeout(handle) {
      if (typeof handle === 'number') timers.delete(handle);
    },
    async advance(ms) {
      const target = clock.now() + ms;
      await settle();
      for (let id = next(target); id !== undefined; id = next(target)) {
        const timer = timers.get(id);
        timers.delete(id);
        if (timer === undefined) continue;
        clock.advance(Math.max(0, timer.due - clock.now()));
        timer.callback();
        await settle();
      }
      clock.advance(Math.max(0, target - clock.now()));
      await settle();
    },
    pending: () => timers.size,
  };
}

// ---- the monitor -------------------------------------------------------------------------------------------------------------

/** An assessment with the values a test does not care about. */
export function fakeAssessment(
  over: Partial<StateAssessment> & Pick<StateAssessment, 'rule' | 'state'>,
): StateAssessment {
  return {
    presence: 'open',
    waitReason: null,
    staleKind: null,
    endReason: null,
    turnOutcome: null,
    basis: 'observed',
    confidence: 'high',
    evidence: [],
    since: null,
    evaluatedAt: null,
    legacyState: 'UNKNOWN',
    ...over,
  };
}

/**
 * An entry of the fake transcript; `injected` marks the text of a record that the client wrote itself, `relayed` that of a
 * record whose turn something else than the input box started.
 */
export type FakeEntry = DisplayEntry & { readonly injected?: boolean; readonly relayed?: boolean };

export interface FakeMonitorSession {
  readonly state: Partial<StateAssessment> & Pick<StateAssessment, 'rule' | 'state'>;
  readonly lastActivityAt?: string | undefined;
  readonly toolCallCount?: number;
  readonly usageTotal?: number | null;
  readonly lowerBound?: boolean;
}

export class FakeMonitor implements MonitorPort {
  /** Every window that was asked for. */
  readonly windows: TranscriptWindowRequest[] = [];
  /** How many listeners are on. */
  listeners = 0;
  /** True: `session` throws, as a query over a closed database does. */
  broken = false;
  readonly #sessions = new Map<string, MonitorSession>();
  readonly #transcripts = new Map<string, { entries: FakeEntry[]; from: number; partial: boolean }>();
  readonly #changes = new Set<() => void>();

  setSession(sessionId: string, row: FakeMonitorSession): void {
    this.#sessions.set(sessionId, {
      state: fakeAssessment(row.state),
      lastActivityAt: row.lastActivityAt ?? '2026-01-01T00:00:00.000Z',
      toolCallCount: row.toolCallCount ?? 0,
      usageInclSubagents: {
        total: row.usageTotal === undefined ? 0 : row.usageTotal,
        lowerBound: row.lowerBound ?? false,
      },
    });
  }

  removeSession(sessionId: string): void {
    this.#sessions.delete(sessionId);
  }

  /** The entries of the transcript from the index `from` on. */
  setTranscript(sessionId: string, entries: readonly FakeEntry[], o: { from?: number; partial?: boolean } = {}): void {
    this.#transcripts.set(sessionId, { entries: [...entries], from: o.from ?? 0, partial: o.partial ?? false });
  }

  /** Tells the listeners, as a commit of the importer does. */
  changed(): void {
    for (const listener of [...this.#changes]) listener();
  }

  session(sessionId: string): MonitorSession | null {
    if (this.broken) throw new Error('FakeMonitor: broken');
    return this.#sessions.get(sessionId) ?? null;
  }

  window(query: TranscriptWindowRequest, signal: AbortSignal): Promise<MonitorWindow | null> {
    this.windows.push(query);
    if (signal.aborted) return Promise.reject(new Error('FakeMonitor: aborted'));
    const transcript = this.#transcripts.get(query.sessionId);
    if (transcript === undefined) return Promise.resolve(null);
    const { entries, from, partial } = transcript;
    // as the window of the transcript does: a skipped entry keeps its index
    const events = entries.flatMap(({ injected, relayed, ...entry }, i) =>
      (injected === true && query.skipInjected === true) || (relayed === true && query.skipRelayed === true)
        ? []
        : [{ i: from + i, ...entry }],
    );
    return Promise.resolve({ events, from, partial });
  }

  onChange(listener: () => void): () => void {
    this.listeners += 1;
    const off = listen(this.#changes, listener);
    return () => {
      this.listeners -= 1;
      off();
    };
  }
}

// ---- terminals and links ---------------------------------------------------------------------------------------------------

const NO_LINK: TerminalLink = {
  status: 'pending',
  sessionId: null,
  previousSessionIds: [],
  basis: null,
  confidence: null,
  since: null,
  claudePid: null,
  transcript: 'none',
  registryStatus: null,
  waitingFor: null,
  reason: null,
  shared: false,
};

export class FakeLinks implements LinkPort {
  readonly #links = new Map<string, TerminalLink>();
  readonly #listeners = new Set<(name: string, link: TerminalLink) => void>();

  link(name: string): TerminalLink | null {
    return this.#links.get(name) ?? null;
  }

  onChange(listener: (name: string, link: TerminalLink) => void): () => void {
    return listen(this.#listeners, listener);
  }

  /** Changes what is given of the link of a terminal and tells the listeners. */
  set(name: string, patch: Partial<TerminalLink>): TerminalLink {
    const next = { ...(this.#links.get(name) ?? NO_LINK), ...patch };
    this.#links.set(name, next);
    for (const listener of [...this.#listeners]) listener(name, next);
    return next;
  }

  forget(name: string): void {
    this.#links.delete(name);
  }
}

export interface FakeTerminalsOptions<P extends Pty> {
  readonly clock: Clock;
  /** A new pseudo terminal per session, usually `new FakePty({ pid })`. */
  readonly createPty: (pid: number) => P;
}

/** The part of the terminal service that the control plane uses, over real sessions. */
export class FakeTerminals<P extends Pty = Pty> implements Pick<
  TerminalService,
  'create' | 'get' | 'list' | 'kill' | 'liveCount' | 'onChange'
> {
  readonly links = new FakeLinks();
  /** The folders that `create` was asked for. */
  readonly created: string[] = [];
  /** The whole requests of `create`, in the same order. */
  readonly requests: CreateSessionRequest[] = [];
  readonly #options: FakeTerminalsOptions<P>;
  readonly #sessions = new Map<string, { readonly session: Session; readonly pty: P }>();
  readonly #listeners = new Set<(change: TerminalChange) => void>();
  #pids = 5000;
  #names = 0;
  #version = 0;

  constructor(options: FakeTerminalsOptions<P>) {
    this.#options = options;
  }

  create(req: CreateSessionRequest): Promise<SessionInfo> {
    this.created.push(req.folder);
    this.requests.push(req);
    this.#names += 1;
    const name = `${path.win32.basename(req.folder).replace(/[^A-Za-z0-9_-]/g, '-') || 'root'}-${String(this.#names)}`;
    return Promise.resolve(this.#start(name, req.folder));
  }

  /** The same name with another process: what a wait must never take for the terminal it started on. */
  restart(name: string): SessionInfo {
    const cwd = this.#entry(name).session.info().cwd;
    this.#sessions.delete(name);
    return this.#start(name, cwd);
  }

  get(name: string): Session | undefined {
    return this.#sessions.get(name)?.session;
  }

  pty(name: string): P {
    return this.#entry(name).pty;
  }

  list(): SessionInfo[] {
    return [...this.#sessions.values()].map(({ session }) => session.info());
  }

  async kill(name: string): Promise<boolean> {
    const session = this.get(name);
    if (session === undefined) return false;
    await session.kill();
    return true;
  }

  liveCount(): number {
    return this.#sessions.size;
  }

  onChange(listener: (change: TerminalChange) => void): () => void {
    return listen(this.#listeners, listener);
  }

  #entry(name: string): { readonly session: Session; readonly pty: P } {
    const entry = this.#sessions.get(name);
    if (entry === undefined) throw new Error(`FakeTerminals: no live terminal ${name}`);
    return entry;
  }

  #start(name: string, cwd: string): SessionInfo {
    this.#pids += 1;
    const pty = this.#options.createPty(this.#pids);
    const { clock } = this.#options;
    const session: Session = new Session({
      name,
      cwd,
      pty,
      startedAt: clock.now(),
      cols: 120,
      rows: 30,
      replayBytes: 4096,
      maxInputBytes: 65_536,
      killTimeoutMs: 3000,
      clock,
      killTree: () => Promise.resolve(),
      onUpdated: () => {
        this.#emit({ type: 'updated', session: session.info(), version: this.#bump() });
      },
      onEnded: (exit) => {
        if (this.#sessions.get(name)?.session !== session) return;
        this.#sessions.delete(name);
        this.#emit({ type: 'ended', session: session.info(), exit, version: this.#bump() });
      },
    });
    this.#sessions.set(name, { session, pty });
    this.#emit({ type: 'created', session: session.info(), version: this.#bump() });
    return session.info();
  }

  #bump(): number {
    this.#version += 1;
    return this.#version;
  }

  #emit(change: TerminalChange): void {
    for (const listener of [...this.#listeners]) listener(change);
  }
}
