// At most two requests of the data panels are in flight, however many panels a layout has (ADR 0132): the monitor shares one
// Node process and a synchronous SQLite with the terminals. The others wait in the order they came.
import { DATA_LIMITS } from '@mcs/shared/layout';

export interface SourceLimiter {
  /** Runs `task` in a free slot. A `signal` that aborts while the task waits rejects it, and the task never runs. */
  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

function cancelled(): Error {
  return new DOMException('The request was cancelled', 'AbortError');
}

export function createSourceLimiter(slots: number): SourceLimiter {
  let taken = 0;
  const waiting: (() => void)[] = [];

  function acquire(signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted === true) {
        reject(cancelled());
        return;
      }
      if (taken < slots) {
        taken += 1;
        resolve();
        return;
      }
      const leave = (): void => {
        waiting.splice(waiting.indexOf(enter), 1);
        reject(cancelled());
      };
      const enter = (): void => {
        signal?.removeEventListener('abort', leave);
        resolve();
      };
      signal?.addEventListener('abort', leave, { once: true });
      waiting.push(enter);
    });
  }

  function release(): void {
    const next = waiting.shift();
    // the slot passes to the next in line, or is free again
    if (next === undefined) taken -= 1;
    else next();
  }

  return {
    async run(task, signal) {
      await acquire(signal);
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}

/** The limiter of the page. */
export const sourceLimiter = createSourceLimiter(DATA_LIMITS.sourceConcurrency);
