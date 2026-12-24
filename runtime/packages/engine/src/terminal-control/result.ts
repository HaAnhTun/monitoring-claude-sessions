// What `result` answers of one turn (design 5.11, ADR 0116): the last thing said after the prompt of that turn, read from the
// transcript through the window query of the monitor. The text is another program's: it is bounded and labelled untrusted,
// and no byte of a terminal is read for it. The registry can be ahead of the transcript, so a turn that ended waits a short
// time for its answer. Nothing here logs, stores or writes.
import {
  CONTROL_LIMITS,
  toIsoTime,
  type Clock,
  type ControlResultResponse,
  type IsoTime,
  type TranscriptEntry,
} from '@mcs/shared';

import { ControlError } from './errors.ts';
import {
  NODE_CONTROL_TIMERS,
  type ControlTimers,
  type MonitorPort,
  type MonitorSession,
  type MonitorWindow,
} from './monitor-port.ts';
import type { SubmittedTurn } from './turn-watcher.ts';

/** How long a turn that ended waits for the transcript to hold its answer. */
export const RESULT_FLUSH_WAIT_MS = 3000;
const POLL_MS = 200;
/** The entries read from the end of the transcript; a longer turn is answered from its tail. */
const WINDOW_ENTRIES = 400;
/** Above the size of a prompt, so that the prompt of a turn is never cut and keeps its fingerprint. */
const WINDOW_TEXT_CHARS = 20_000;
/** A record can be stamped a little before the clock of the service saw the submission. */
const PROMPT_TIME_TOLERANCE_MS = 2000;
/** The record a client writes when a turn is interrupted: a `user` record that is no prompt. */
const INTERRUPT_PREFIX = '[Request interrupted by user';
const CLIPPED = / \.\.\. \[truncated \d+ chars\]$/;

export interface ResultRequest {
  readonly monitor: MonitorPort;
  /** The session the terminal holds now. */
  readonly sessionId: string;
  /** The turn that is asked for; null reads the last prompt of the transcript. */
  readonly turn: SubmittedTurn | null;
  /**
   * Whether that turn is over: the registry of the process says neither `busy` nor `waiting`. It leads the transcript, so
   * it, and not the monitor, says when the answer is due. Asked again while the answer is waited for.
   */
  readonly turnEnded: () => boolean;
  /** `ControlAudit.fingerprint`. */
  readonly fingerprint: (text: string) => string;
  readonly clock: Clock;
  readonly timers?: ControlTimers;
  readonly signal: AbortSignal;
  readonly maxBytes?: number;
}

interface Extract {
  readonly text: string;
  readonly truncated: boolean;
  /** Nothing more of this turn is expected: it was interrupted, or its last entry is what was said. */
  readonly settled: boolean;
  readonly toolCalls: number;
  readonly errors: number;
  readonly matched: ControlResultResponse['matched'];
  readonly startedAt: IsoTime | null;
  readonly lastAt: IsoTime | null;
}

const NOTHING: Extract = {
  text: '',
  truncated: false,
  settled: false,
  toolCalls: 0,
  errors: 0,
  matched: null,
  startedAt: null,
  lastAt: null,
};

const epoch = (stamp: string): number => Date.parse(stamp);
const isoOf = (entry: TranscriptEntry | undefined): IsoTime | null => {
  const ms = entry === undefined ? Number.NaN : epoch(entry.t);
  return Number.isFinite(ms) ? toIsoTime(ms) : null;
};
const isInterrupt = (entry: TranscriptEntry): boolean =>
  entry.k === 'prompt' && entry.text?.startsWith(INTERRUPT_PREFIX) === true;
/** A `prompt` entry that somebody or something asked: not the record of an interrupt. */
export const isPrompt = (entry: TranscriptEntry): boolean => entry.k === 'prompt' && !isInterrupt(entry);

/** The earliest stamp a record of this turn can have. */
function floorOf(turn: SubmittedTurn): number {
  const before = turn.baseline.lastActivityAt;
  const seen = before === null ? Number.NaN : epoch(before);
  // What the monitor had already read when the prompt was typed cannot be of its turn.
  return Math.max(turn.submittedAt - PROMPT_TIME_TOLERANCE_MS, Number.isFinite(seen) ? seen + 1 : 0);
}

/** Where the turn begins in the window: its prompt, or -1 when the window lies inside it; null when it is not there. */
function startOf(
  window: MonitorWindow,
  turn: SubmittedTurn | null,
  fingerprint: (text: string) => string,
): { at: number; matched: ControlResultResponse['matched'] } | null {
  const { events, from } = window;
  const floor = turn === null ? null : floorOf(turn);
  const inTime = (entry: TranscriptEntry): boolean => floor === null || epoch(entry.t) >= floor;
  const candidates = events.flatMap((entry, at) => (isPrompt(entry) && inTime(entry) ? [{ entry, at }] : []));
  // Without a turn the last prompt is meant. A turn is the first prompt from its submission on, because a later one can have
  // the same text; a record of the tolerance before the submission counts only when nothing follows it.
  const pick = (list: typeof candidates): (typeof candidates)[number] | undefined =>
    (turn === null ? undefined : list.find(({ entry }) => epoch(entry.t) >= turn.submittedAt)) ?? list.at(-1);
  const same =
    turn === null
      ? undefined
      : pick(candidates.filter(({ entry }) => fingerprint(entry.text ?? '') === turn.fingerprint));
  if (same !== undefined) return { at: same.at, matched: 'fingerprint' };
  const found = pick(candidates);
  if (found !== undefined) return { at: found.at, matched: turn === null ? null : 'time' };
  const [first] = events;
  const inside = from > 0 && first !== undefined && inTime(first) && !events.some(isPrompt);
  return inside ? { at: -1, matched: turn === null ? null : 'time' } : null;
}

/** `text` up to `maxBytes` UTF-8 bytes, cut between two characters. */
function cut(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  let end = Math.max(0, maxBytes);
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString('utf8');
}

function extract(window: MonitorWindow, request: ResultRequest): Extract {
  const start = startOf(window, request.turn, request.fingerprint);
  if (start === null) return NOTHING;
  const rest = window.events.slice(start.at + 1);
  const next = rest.findIndex(isPrompt);
  const entries = next < 0 ? rest : rest.slice(0, next);
  const said = entries.findLast((entry) => entry.k === 'say')?.text ?? '';
  const text = cut(said, Math.min(request.maxBytes ?? CONTROL_LIMITS.resultMaxBytes, CONTROL_LIMITS.resultMaxBytes));
  return {
    text,
    truncated: start.at < 0 || text !== said || CLIPPED.test(said),
    settled: entries.some(isInterrupt) || entries.findLast((entry) => entry.k !== 'think')?.k === 'say',
    toolCalls: entries.filter((entry) => entry.k === 'tool').length,
    errors: entries.filter((entry) => entry.err === true).length,
    matched: start.matched,
    startedAt: start.at < 0 ? null : isoOf(window.events[start.at]),
    lastAt: isoOf(entries.at(-1)),
  };
}

function tokensOf(
  turn: SubmittedTurn | null,
  session: MonitorSession | null,
  window: MonitorWindow,
): ControlResultResponse['tokens'] {
  const total = session?.usageInclSubagents.total ?? null;
  const before = turn?.baseline.usageTotal ?? null;
  return {
    delta: total === null || before === null ? null : Math.max(0, total - before),
    lowerBound: (session?.usageInclSubagents.lowerBound ?? false) || window.partial,
  };
}

/** Until the monitor commits something or the poll time is over. Rejects with the reason of the signal. */
function nextLook(request: ResultRequest, timers: ControlTimers): Promise<void> {
  const { monitor, signal } = request;
  return new Promise((resolve, reject) => {
    const settle = (): void => {
      timers.clearTimeout(timer);
      off();
      signal.removeEventListener('abort', settle);
      if (!signal.aborted) resolve();
      else reject(signal.reason instanceof Error ? signal.reason : new ControlError('control_disabled'));
    };
    const timer = timers.setTimeout(settle, POLL_MS);
    const off = monitor.onChange(settle);
    signal.addEventListener('abort', settle, { once: true });
  });
}

/**
 * Throws `session_replaced` for a turn of another session and `not_observable` for a session whose transcript the monitor
 * cannot read.
 */
export async function readResult(request: ResultRequest): Promise<ControlResultResponse> {
  const { monitor, sessionId, turn, clock, signal } = request;
  const timers = request.timers ?? NODE_CONTROL_TIMERS;
  if (turn !== null && turn.baseline.sessionId !== null && turn.baseline.sessionId !== sessionId) {
    throw new ControlError('session_replaced');
  }
  const deadline = clock.now() + RESULT_FLUSH_WAIT_MS;
  for (;;) {
    const ended = request.turnEnded();
    const window = await monitor.window(
      {
        sessionId,
        agent: 'main',
        after: -1,
        limit: WINDOW_ENTRIES,
        textChars: WINDOW_TEXT_CHARS,
        // a skill or a compaction writes a `user` record in the middle of a turn: it does not end that turn
        skipInjected: true,
      },
      signal,
    );
    const found = window === null ? NOTHING : extract(window, request);
    if (!ended || found.settled || clock.now() >= deadline) {
      if (window === null) throw new ControlError('not_observable');
      const complete = ended && found.settled;
      return {
        trust: 'untrusted-transcript-text',
        turn: turn?.token ?? null,
        text: found.text,
        truncated: found.truncated,
        complete,
        toolCalls: found.toolCalls,
        errors: found.errors,
        tokens: tokensOf(turn, monitor.session(sessionId), window),
        matched: found.matched,
        startedAt: found.startedAt,
        endedAt: complete ? found.lastAt : null,
      };
    }
    await nextLook(request, timers);
  }
}
