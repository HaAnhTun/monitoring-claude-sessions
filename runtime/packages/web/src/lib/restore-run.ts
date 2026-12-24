// The runner of a restore (ADR 0113): one resume after another. It has no timer of its own (`sleep` is injected) and knows no
// React, so its rules are tested alone.
import type { ErrorCode } from '@mcs/shared';

import { ApiError } from '../data/api-errors.ts';
import type { LiveSession } from './workspace-view.ts';

/** A refusal that the next session would meet too: the whole run ends. */
const STOP_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  'terminal_limit',
  'terminal_unavailable',
  'access_required',
  'shutting_down',
]);

export type RestoreOutcome =
  | { kind: 'restored'; session: LiveSession }
  | { kind: 'failed'; error: Error }
  | { kind: 'skipped'; why: 'live' | 'duplicate' };

export interface RestoreTarget {
  /** The id of the row of the list. */
  readonly id: string;
  readonly sessionId: string;
}

export interface RestoreRunDeps {
  resume: (sessionId: string) => Promise<LiveSession>;
  /** The sessions a terminal holds now. */
  liveSessionIds: () => ReadonlySet<string>;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  spacingMs: number;
  /** Ends the run after the call in flight. */
  signal: AbortSignal;
}

/**
 * Resumes the targets in their order, `spacingMs` apart; a session that is repeated or open already is skipped, a failure does
 * not end the run unless its code says so. `onStep` hears `null` before a call and the outcome of every target that was reached.
 * Answers the code that stopped the run, else null.
 */
export async function runRestore(
  targets: readonly RestoreTarget[],
  deps: RestoreRunDeps,
  onStep: (id: string, outcome: RestoreOutcome | null) => void,
): Promise<string | null> {
  const aborted = (): boolean => deps.signal.aborted;
  const seen = new Set<string>();
  let called = false;
  for (const { id, sessionId } of targets) {
    if (aborted()) break;
    if (seen.has(sessionId)) {
      onStep(id, { kind: 'skipped', why: 'duplicate' });
      continue;
    }
    seen.add(sessionId);
    if (called && !deps.liveSessionIds().has(sessionId)) {
      await deps.sleep(deps.spacingMs, deps.signal);
      if (aborted()) break;
    }
    if (deps.liveSessionIds().has(sessionId)) {
      onStep(id, { kind: 'skipped', why: 'live' });
      continue;
    }
    called = true;
    onStep(id, null);
    try {
      onStep(id, { kind: 'restored', session: await deps.resume(sessionId) });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      onStep(id, { kind: 'failed', error: failure });
      const code = failure instanceof ApiError ? failure.info.code : null;
      if (code !== null && STOP_CODES.has(code)) return code;
    }
  }
  return null;
}
