// The jitless schema runtime (CAW-153). zod asks once, when the first object schema is created, whether it may compile code; the
// page policy of the app forbids that, and the browser reports the refused attempt. After `schema-runtime.ts` no schema asks.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

/** The arguments of every construction and call of the `Function` constructor from here on. */
function watchFunctionConstructor(): unknown[][] {
  const calls: unknown[][] = [];
  const spy = new Proxy(Function, {
    construct(target, args: string[]): object {
      calls.push(args);
      return new target(...args);
    },
    apply(target, self: unknown, args: unknown[]): unknown {
      calls.push(args);
      return Reflect.apply(target, self, args);
    },
  });
  vi.stubGlobal('Function', spy);
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('schema-runtime', () => {
  it('switches zod to jitless at import time, so creating and parsing schemas never calls the Function constructor', async () => {
    const calls = watchFunctionConstructor();

    await import('./schema-runtime.ts');
    expect(z.config().jitless).toBe(true);

    const probe = z.object({ name: z.string(), nested: z.strictObject({ count: z.number() }) });
    expect(probe.parse({ name: 'a', nested: { count: 1 } })).toEqual({ name: 'a', nested: { count: 1 } });

    // Every schema of the contracts, as the web app loads them.
    const shared = await import('./index.ts');
    expect(shared.ErrorEnvelopeSchema.safeParse({ error: { message: 'gone' } }).success).toBe(false);

    expect(calls).toEqual([]);
  });

  it('the watcher sees a use of the constructor (the test above cannot pass by watching nothing)', () => {
    const calls = watchFunctionConstructor();
    Reflect.construct(globalThis.Function, ['']);
    expect(calls).toEqual([['']]);
  });
});
