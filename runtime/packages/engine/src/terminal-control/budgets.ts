// The budgets of a grant as pure functions: each answers the name of the limit that is reached, or nothing. The grant store
// takes a counter in the same synchronous step that asked, and gives it back when the operation failed before it had an
// effect. The caps are constants of the contract (`CONTROL_LIMITS`): no configuration raises them (ADR 0116).
import { CONTROL_LIMITS, type GrantBudgets } from '@mcs/shared';

import { ControlError } from './errors.ts';

/** The limit that a `control_budget` refusal names in its details. */
export type BudgetName = 'children' | 'live' | 'slots' | 'prompts' | 'rate' | 'bytes' | 'waits' | 'requests' | 'grants';

export const budgetError = (name: BudgetName): ControlError =>
  new ControlError('control_budget', [{ path: 'budget', issue: name }]);

export function checkSpawn(o: {
  readonly budgets: GrantBudgets;
  /** Sessions the grant has started, the ones under way included. */
  readonly childrenUsed: number;
  /** Of those, alive or under way. */
  readonly liveChildren: number;
  /** Live terminals of the instance, and the starts of every grant that are under way. */
  readonly liveTerminals: number;
  readonly maxSessions: number;
}): BudgetName | null {
  if (o.childrenUsed >= o.budgets.maxChildren) return 'children';
  if (o.liveChildren >= o.budgets.maxLive) return 'live';
  // The new session must still leave one slot for a person.
  return o.liveTerminals + 1 < o.maxSessions ? null : 'slots';
}

/** The window of the rate of prompts. */
const RATE_WINDOW_MS = 60_000;

/** The stamps inside the window. A stamp ahead of `now` (the clock went back) counts as made now. */
export function recentStamps(stamps: readonly number[], now: number): number[] {
  return stamps.map((at) => Math.min(at, now)).filter((at) => now - at < RATE_WINDOW_MS);
}

export function checkPrompt(o: {
  readonly budgets: GrantBudgets;
  readonly promptsUsed: number;
  readonly promptTimes: readonly number[];
  readonly bytes: number;
  readonly now: number;
}): BudgetName | null {
  if (o.bytes > CONTROL_LIMITS.promptMaxBytes) return 'bytes';
  if (o.promptsUsed >= o.budgets.maxPrompts) return 'prompts';
  return recentStamps(o.promptTimes, o.now).length >= o.budgets.promptsPerMinute ? 'rate' : null;
}

export function checkWait(o: { readonly grantWaits: number; readonly instanceWaits: number }): BudgetName | null {
  const full = o.grantWaits >= CONTROL_LIMITS.waitsPerGrant || o.instanceWaits >= CONTROL_LIMITS.waitsPerInstance;
  return full ? 'waits' : null;
}

/** A token bucket of the requests of one grant: it keeps a polling loop away from the monitor database. */
export interface RequestBucket {
  readonly tokens: number;
  readonly at: number;
}

export const newRequestBucket = (now: number): RequestBucket => ({ tokens: CONTROL_LIMITS.requestsBurst, at: now });

export function takeRequest(bucket: RequestBucket, now: number): { ok: boolean; bucket: RequestBucket } {
  const refill = (Math.max(0, now - bucket.at) * CONTROL_LIMITS.requestsPerSecond) / 1000;
  const tokens = Math.min(CONTROL_LIMITS.requestsBurst, bucket.tokens + refill);
  const ok = tokens >= 1;
  return { ok, bucket: { tokens: ok ? tokens - 1 : tokens, at: now } };
}
