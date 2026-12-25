import { DATA_LIMITS } from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { createSourceLimiter, sourceLimiter, type SourceLimiter } from './source-limiter.ts';

interface Task {
  readonly name: string;
  readonly done: Promise<string>;
  readonly finish: () => void;
  readonly fail: () => void;
}

/** Runs a task that stays in flight until the test ends it; `started` lists the tasks that got a slot. */
function start(limiter: SourceLimiter, started: string[], name: string, signal?: AbortSignal): Task {
  const gate = Promise.withResolvers<string>();
  const done = limiter.run(() => {
    started.push(name);
    return gate.promise;
  }, signal);
  return {
    name,
    done,
    finish: () => {
      gate.resolve(name);
    },
    fail: () => {
      gate.reject(new Error(name));
    },
  };
}

/** Lets the pending promise callbacks run. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

describe('source limiter', () => {
  it('DP-08 runs two requests at once and the others in the order they came', async () => {
    expect(DATA_LIMITS.sourceConcurrency).toBe(2);
    const limiter = createSourceLimiter(2);
    const started: string[] = [];
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((name) => start(limiter, started, name));
    await settle();
    expect(started).toEqual(['a', 'b']);
    b?.finish();
    await expect(b?.done).resolves.toBe('b');
    await settle();
    expect(started).toEqual(['a', 'b', 'c']);
    a?.finish();
    await settle();
    expect(started).toEqual(['a', 'b', 'c', 'd']);
    c?.finish();
    d?.finish();
    await Promise.all([a?.done, c?.done, d?.done]);
  });

  it('DP-08 frees the slot of a request that failed', async () => {
    const limiter = createSourceLimiter(1);
    const started: string[] = [];
    const first = start(limiter, started, 'first');
    const second = start(limiter, started, 'second');
    await settle();
    first.fail();
    await expect(first.done).rejects.toThrow('first');
    await settle();
    expect(started).toEqual(['first', 'second']);
    second.finish();
    await second.done;
  });

  it('DP-08 drops a waiting request that is cancelled, without giving it a slot', async () => {
    const limiter = createSourceLimiter(1);
    const started: string[] = [];
    const first = start(limiter, started, 'first');
    const cancel = new AbortController();
    const second = start(limiter, started, 'second', cancel.signal);
    const third = start(limiter, started, 'third');
    await settle();
    cancel.abort();
    await expect(second.done).rejects.toThrow();
    first.finish();
    await settle();
    expect(started).toEqual(['first', 'third']);
    third.finish();
    await third.done;
    const late = start(limiter, started, 'late', cancel.signal);
    await expect(late.done).rejects.toThrow();
    expect(started).toEqual(['first', 'third']);
  });

  it('DP-08 is one limiter of the source limit for the whole page', async () => {
    const started: string[] = [];
    const tasks = ['a', 'b', 'c'].map((name) => start(sourceLimiter, started, name));
    await settle();
    expect(started).toHaveLength(DATA_LIMITS.sourceConcurrency);
    for (const task of tasks) task.finish();
    await Promise.all(tasks.map((task) => task.done));
    expect(started).toEqual(['a', 'b', 'c']);
  });
});
