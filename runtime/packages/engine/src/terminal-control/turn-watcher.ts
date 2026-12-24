// Watches the turns of the terminals that agent control works with (design 5.10, ADR 0116): what a session asks now, what the
// monitor knew when a prompt was typed, and the waits for `ready`, `blocked` and `ended`.
//   - A wait is pinned to one terminal process and one session id. Another process under the name, or another session id
//     (`/clear`, `/resume`), ends it with `replaced`: it is never satisfied by something else.
//   - After a prompt, `ready` counts only when the turn of that prompt was seen to start and the monitor saw it end. The state
//     the session had before the prompt, or a registry that is idle while the importer lags, ends nothing.
//   - It wakes on the changes of the links, the terminals and the monitor, and once a second while a wait is open.
// Times come from the injected clock and timers. Nothing here types, logs or writes.
import {
  attentionOf,
  type Clock,
  type ControlStateBrief,
  type ControlWaitOutcome,
  type ControlWaitResponse,
  type TerminalLink,
} from '@mcs/shared';

import { ControlError } from './errors.ts';
import {
  NODE_CONTROL_TIMERS,
  type ControlTimers,
  type LinkPort,
  type MonitorPort,
  type MonitorSession,
  type TerminalPort,
} from './monitor-port.ts';
import type { PromptProfile } from './prompt-profile.ts';
import { briefOf, decideReadiness, type Readiness } from './readiness.ts';

/** The commits of the importer come in bursts: they are looked at together. */
const COALESCE_MS = 100;
/** While a wait is open: what no listener tells, such as a settle time that is over. */
const POLL_MS = 1000;
/** The turns kept of one terminal. */
const TURNS_KEPT = 32;
const EVIDENCE_MAX = 3;
const EVIDENCE_CHARS = 500;
const UNTILS = ['ready', 'blocked', 'ended'] as const;

/** What the monitor knew of the session when the prompt was typed. */
export interface TurnBaseline {
  readonly sessionId: string | null;
  /** Null: the monitor had no row. */
  readonly lastActivityAt: string | null;
  readonly usageTotal: number | null;
  readonly toolCallCount: number;
}

export interface SubmittedTurn {
  readonly token: string;
  /** On the clock of the service, before the first byte was typed. */
  readonly submittedAt: number;
  /** The keyed fingerprint of the prompt (`ControlAudit.fingerprint`). */
  readonly fingerprint: string;
  readonly baseline: TurnBaseline;
}

export interface WaitSpec {
  readonly name: string;
  /** The token of a prompt: `ready` then counts only for the turn of that prompt. */
  readonly after?: string;
  /** Absent: all of them. A terminal that ended and a replaced session end a wait whatever is asked. */
  readonly until?: readonly (typeof UNTILS)[number][];
  readonly timeoutMs: number;
}

export interface Evaluation {
  readonly readiness: Readiness;
  readonly brief: ControlStateBrief;
}

export interface TurnWatcher {
  evaluate(name: string): Evaluation;
  /** To be read before a prompt is typed. */
  baseline(name: string): TurnBaseline;
  noteSubmitted(name: string, turn: SubmittedTurn): void;
  /** Whether the monitor or the registry shows that the turn of a prompt typed at `submittedAt` began. */
  turnStarted(name: string, turn: Pick<SubmittedTurn, 'submittedAt' | 'baseline'>): boolean;
  turn(name: string, token: string): SubmittedTurn | null;
  lastTurn(name: string): SubmittedTurn | null;
  /** Rejects with `prompt_invalid` (`after`) for an unknown token, with the reason of the signal, or with a cancel. */
  waitFor(spec: WaitSpec, signal: AbortSignal): Promise<ControlWaitResponse>;
  cancelFor(name: string, error: Error): void;
  cancelAll(error: Error): void;
  /** Ends every wait with `control_disabled` and takes the listeners off. */
  dispose(): void;
}

export interface TurnWatcherDeps {
  readonly clock: Clock;
  readonly timers?: ControlTimers;
  readonly monitor: MonitorPort;
  readonly linker: LinkPort;
  readonly terminals: TerminalPort;
  readonly profile: PromptProfile;
}

interface Seen extends Evaluation {
  readonly process: { readonly pid: number; readonly startedAt: number } | null;
  readonly link: TerminalLink | null;
  readonly row: MonitorSession | null;
}

interface Waiter {
  readonly name: string;
  readonly until: ReadonlySet<string>;
  readonly after: SubmittedTurn | null;
  readonly process: Seen['process'];
  /** The session the wait is about; a terminal that had none takes the first one. */
  sessionId: string | null;
  /** The turn of `after` was seen to start. */
  started: boolean;
  readonly since: number;
  settle(result: ControlWaitResponse | Error): void;
}

const atOrAfter = (iso: string, ms: number): boolean => Date.parse(iso) >= ms;

/** Something that only a turn after the prompt leaves behind. */
function startedBy(turn: Pick<SubmittedTurn, 'submittedAt' | 'baseline'>, seen: Seen): boolean {
  const { baseline, submittedAt } = turn;
  const { link, row } = seen;
  if (link?.sessionId !== baseline.sessionId) return false;
  if (link.registryStatus === 'busy' || link.registryStatus === 'waiting') return true;
  if (row === null) return false;
  if (atOrAfter(row.lastActivityAt, submittedAt) || attentionOf(row.state).posture === 'working') return true;
  // Counters mean something only against a row: a transcript imported late brings its old turns with it.
  if (baseline.lastActivityAt === null) return false;
  const total = row.usageInclSubagents.total;
  return row.toolCallCount > baseline.toolCallCount || (total !== null && total > (baseline.usageTotal ?? 0));
}

/**
 * The monitor saw the turn of the prompt end: what it says is newer than the prompt. The `since` of S-8b does not say that:
 * it is the time the registry was last observed, which every change and every repeat renews while the importer may still
 * show the turn before. Only the records speak for that rule.
 */
function endedSince(turn: SubmittedTurn, seen: Seen): boolean {
  const { row, readiness } = seen;
  if (row === null || readiness.via !== 'turn_ended') return false;
  if (atOrAfter(row.lastActivityAt, turn.submittedAt)) return true;
  const { rule, since } = row.state;
  return rule !== 'S-8b' && since !== null && atOrAfter(since, turn.submittedAt);
}

export function createTurnWatcher(deps: TurnWatcherDeps): TurnWatcher {
  const { clock, monitor, linker, terminals, profile } = deps;
  const timers = deps.timers ?? NODE_CONTROL_TIMERS;
  const waiters = new Set<Waiter>();
  const turns = new Map<string, SubmittedTurn[]>();
  let poll: ReturnType<ControlTimers['setTimeout']> | null = null;
  let coalesce: ReturnType<ControlTimers['setTimeout']> | null = null;
  let disposed = false;

  const rowOf = (sessionId: string | null): MonitorSession | null => {
    if (sessionId === null) return null;
    try {
      return monitor.session(sessionId);
    } catch {
      // A monitor that cannot answer is no evidence.
      return null;
    }
  };

  const look = (name: string): Seen => {
    const info = terminals.get(name)?.info();
    const link = linker.link(name);
    const row = rowOf(link?.sessionId ?? null);
    const readiness = decideReadiness({
      live: info !== undefined,
      link,
      monitor: row?.state ?? null,
      lastActivityAt: row?.lastActivityAt ?? null,
      nowMs: clock.now(),
      profile,
    });
    return {
      process: info === undefined ? null : { pid: info.pid, startedAt: info.startedAt },
      link,
      row,
      readiness,
      brief: briefOf(readiness, row?.state ?? null),
    };
  };

  const turnOf = (name: string, token: string): SubmittedTurn | null =>
    turns.get(name)?.find((turn) => turn.token === token) ?? null;
  const lastTurn = (name: string): SubmittedTurn | null => turns.get(name)?.at(-1) ?? null;

  const judge = (waiter: Waiter, seen: Seen): ControlWaitOutcome | null => {
    if (seen.process === null) return 'ended';
    if (seen.process.pid !== waiter.process?.pid || seen.process.startedAt !== waiter.process.startedAt) {
      return 'replaced';
    }
    const sessionId = seen.link?.sessionId ?? null;
    if (sessionId !== null) {
      waiter.sessionId ??= sessionId;
      if (sessionId !== waiter.sessionId) return 'replaced';
    }
    const { after } = waiter;
    if (after !== null) waiter.started ||= startedBy(after, seen);
    const { readiness } = seen.readiness;
    if (readiness !== 'ready' && readiness !== 'blocked' && readiness !== 'ended') return null;
    if (readiness === 'ready' && after !== null && !(waiter.started && endedSince(after, seen))) return null;
    return waiter.until.has(readiness) ? readiness : null;
  };

  const answer = (waiter: Waiter, outcome: ControlWaitOutcome, seen: Seen): ControlWaitResponse => ({
    outcome,
    state: seen.brief,
    turn: waiter.after?.token ?? lastTurn(waiter.name)?.token ?? null,
    evidence: (seen.row?.state.evidence ?? []).slice(0, EVIDENCE_MAX).map((item) => item.text.slice(0, EVIDENCE_CHARS)),
    elapsedMs: Math.max(0, clock.now() - waiter.since),
  });

  const check = (waiter: Waiter): void => {
    const seen = look(waiter.name);
    const outcome = judge(waiter, seen);
    if (outcome !== null) waiter.settle(answer(waiter, outcome, seen));
  };

  const wake = (): void => {
    for (const waiter of [...waiters]) if (waiters.has(waiter)) check(waiter);
  };

  const arm = (): void => {
    if (poll !== null || waiters.size === 0) return;
    poll = timers.setTimeout(() => {
      poll = null;
      wake();
      arm();
    }, POLL_MS);
  };

  const disarm = (): void => {
    if (waiters.size > 0) return;
    if (poll !== null) timers.clearTimeout(poll);
    if (coalesce !== null) timers.clearTimeout(coalesce);
    poll = null;
    coalesce = null;
  };

  const unsubscribe = [
    linker.onChange(() => {
      wake();
    }),
    terminals.onChange((change) => {
      wake();
      if (change.type === 'ended') turns.delete(change.session.name);
    }),
    monitor.onChange(() => {
      if (waiters.size === 0 || coalesce !== null) return;
      coalesce = timers.setTimeout(() => {
        coalesce = null;
        wake();
      }, COALESCE_MS);
    }),
  ];

  const cancel = (matches: (waiter: Waiter) => boolean, error: Error): void => {
    for (const waiter of [...waiters]) if (matches(waiter)) waiter.settle(error);
  };

  return {
    evaluate(name) {
      const { readiness, brief } = look(name);
      return { readiness, brief };
    },

    baseline(name) {
      const sessionId = linker.link(name)?.sessionId ?? null;
      const row = rowOf(sessionId);
      return {
        sessionId,
        lastActivityAt: row?.lastActivityAt ?? null,
        usageTotal: row?.usageInclSubagents.total ?? null,
        toolCallCount: row?.toolCallCount ?? 0,
      };
    },

    noteSubmitted(name, turn) {
      turns.set(name, [...(turns.get(name) ?? []), turn].slice(-TURNS_KEPT));
    },

    turnStarted: (name, turn) => startedBy(turn, look(name)),
    turn: turnOf,
    lastTurn,

    waitFor(spec, signal) {
      return new Promise((resolve, reject) => {
        const abortReason = (): Error =>
          signal.reason instanceof Error ? signal.reason : new ControlError('control_disabled');
        if (disposed) {
          reject(new ControlError('control_disabled'));
          return;
        }
        if (signal.aborted) {
          reject(abortReason());
          return;
        }
        const info = terminals.get(spec.name)?.info();
        const after = spec.after === undefined ? null : turnOf(spec.name, spec.after);
        // The turns of a terminal that ended are gone with it: that wait is answered `ended`, not refused.
        if (info !== undefined && spec.after !== undefined && after === null) {
          reject(new ControlError('prompt_invalid', [{ path: 'after', issue: 'unknown_turn' }]));
          return;
        }
        const onAbort = (): void => {
          waiter.settle(abortReason());
        };
        const waiter: Waiter = {
          name: spec.name,
          until: new Set(spec.until ?? UNTILS),
          after,
          process: info === undefined ? null : { pid: info.pid, startedAt: info.startedAt },
          sessionId: after?.baseline.sessionId ?? linker.link(spec.name)?.sessionId ?? null,
          started: false,
          since: clock.now(),
          settle(result) {
            if (!waiters.delete(waiter)) return;
            timers.clearTimeout(timeout);
            signal.removeEventListener('abort', onAbort);
            disarm();
            if (result instanceof Error) reject(result);
            else resolve(result);
          },
        };
        const timeout = timers.setTimeout(() => {
          check(waiter);
          if (waiters.has(waiter)) waiter.settle(answer(waiter, 'timeout', look(waiter.name)));
        }, spec.timeoutMs);
        waiters.add(waiter);
        signal.addEventListener('abort', onAbort, { once: true });
        check(waiter);
        arm();
      });
    },

    cancelFor(name, error) {
      cancel((waiter) => waiter.name === name, error);
    },
    cancelAll(error) {
      cancel(() => true, error);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancel(() => true, new ControlError('control_disabled'));
      for (const off of unsubscribe) off();
    },
  };
}
