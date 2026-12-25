// The crash-loop breaker: it counts the crashes of each instance and switches one off at `CRASH_LIMIT` crashes within
// `CRASH_WINDOW_MS`. It outlives the components, so a tab switch does not reset it; a reload does.
import { CRASH_LIMIT, CRASH_WINDOW_MS } from './constants.ts';

export type CrashVerdict = 'retry' | 'off';

export interface CrashLedger {
  readonly record: (instanceId: string) => CrashVerdict;
  /** Crashes of the instance within the window that ends now. */
  readonly count: (instanceId: string) => number;
  readonly isOff: (instanceId: string) => boolean;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createCrashLedger({ now = Date.now }: { now?: () => number } = {}): CrashLedger {
  const crashes = new Map<string, readonly number[]>();
  const off = new Set<string>();
  const listeners = new Set<() => void>();
  const recent = (instanceId: string): readonly number[] => {
    const since = now() - CRASH_WINDOW_MS;
    return (crashes.get(instanceId) ?? []).filter((at) => at > since);
  };
  return {
    record: (instanceId) => {
      const times = [...recent(instanceId), now()];
      crashes.set(instanceId, times);
      if (times.length >= CRASH_LIMIT) off.add(instanceId);
      for (const listener of [...listeners]) listener();
      return off.has(instanceId) ? 'off' : 'retry';
    },
    count: (instanceId) => recent(instanceId).length,
    isOff: (instanceId) => off.has(instanceId),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
