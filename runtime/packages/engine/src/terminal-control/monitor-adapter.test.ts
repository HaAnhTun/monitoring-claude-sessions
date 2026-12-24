// The two ways the control plane looks outside itself (design 5.12): the query layer of the monitor, where a failure is no
// evidence, and the Claude registry read fresh for one terminal, where anything doubtful is not `idle`.
import type { TerminalLink } from '@mcs/shared';
import { describe, expect, it, vi } from 'vitest';

import type { RegistryEntry } from '../external/registry.ts';
import { TranscriptError } from '../transcript/window.ts';
import { createMonitorAdapter, createRegistryStatusProbe } from './monitor-adapter.ts';

const S1 = '11111111-1111-4111-8111-111111111111';
const QUERY = { sessionId: S1, agent: 'main', after: -1, limit: 1 } as const;
const SCOPE = { repoId: 1 } as never;

describe('TC-CTL-57 the monitor adapter', () => {
  it('answers the row and the window of the query layer, and null where it has none', async () => {
    const row = { lastActivityAt: '2026-01-01T00:00:00.000Z' };
    const window = vi.fn(() => Promise.resolve({ events: [], from: 0, partial: false }));
    const adapter = createMonitorAdapter({
      queries: { getSession: () => row, window } as never,
      scope: SCOPE,
      onCommit: () => () => undefined,
    });
    expect(adapter.session(S1)).toBe(row);
    await expect(adapter.window(QUERY, new AbortController().signal)).resolves.toMatchObject({ from: 0 });
    expect(window).toHaveBeenCalledWith(SCOPE, QUERY, expect.any(AbortSignal));

    const broken = createMonitorAdapter({
      queries: {
        getSession: () => {
          throw new Error('unknown');
        },
        window: () => Promise.reject(new TranscriptError('session_not_found')),
      },
      scope: SCOPE,
      onCommit: () => () => undefined,
    });
    expect(broken.session(S1)).toBeNull();
    await expect(broken.window(QUERY, new AbortController().signal)).resolves.toBeNull();
  });

  it('passes on any other failure of a window and hands the commit hook through', async () => {
    const off = vi.fn();
    const adapter = createMonitorAdapter({
      queries: { window: () => Promise.reject(new Error('disk')) } as never,
      scope: SCOPE,
      onCommit: () => off,
    });
    await expect(adapter.window(QUERY, new AbortController().signal)).rejects.toThrow('disk');
    expect(adapter.onChange(() => undefined)).toBe(off);
  });
});

describe('TC-CTL-57 the registry word of one terminal', () => {
  const entry = (over: Partial<RegistryEntry> = {}): RegistryEntry => ({
    pid: 7,
    sessionId: S1,
    status: 'idle',
    waitingFor: null,
    cwd: null,
    startedAtMs: null,
    updatedAtMs: null,
    kind: null,
    entrypoint: null,
    alive: true,
    ...over,
  });
  const probe = (link: Partial<TerminalLink> | null, entries: readonly RegistryEntry[]) =>
    createRegistryStatusProbe({
      linker: { link: () => link as TerminalLink | null },
      registry: { read: () => Promise.resolve({ entries, readFailures: 0 }) },
    })('shop-1');

  it('is the word of the live entry of the process of the linked session', async () => {
    const link = { claudePid: 7, sessionId: S1 };
    await expect(probe(link, [entry()])).resolves.toBe('idle');
    await expect(probe(link, [entry({ status: 'waiting' })])).resolves.toBe('waiting');
  });

  it('is nothing without a link, a process, a live entry or the same session', async () => {
    await expect(probe(null, [entry()])).resolves.toBeNull();
    await expect(probe({ claudePid: null, sessionId: S1 }, [entry()])).resolves.toBeNull();
    const link = { claudePid: 7, sessionId: S1 };
    await expect(probe(link, [])).resolves.toBeNull();
    await expect(probe(link, [entry({ alive: false })])).resolves.toBeNull();
    await expect(probe(link, [entry({ sessionId: '22222222-2222-4222-8222-222222222222' })])).resolves.toBeNull();
    await expect(probe(link, [entry({ status: null })])).resolves.toBeNull();
  });
});
