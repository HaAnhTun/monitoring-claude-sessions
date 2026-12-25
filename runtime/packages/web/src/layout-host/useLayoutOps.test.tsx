// LH-25 (the hook): a resize of the person is coalesced, one request at a time, checked by a dry run and sent with the hash of
// the layout it was made on. A layout that changed elsewhere wins.
import type { InstanceInfo } from '@mcs/shared';
import type { LayoutDocument, LayoutGetResponse, SplitNode } from '@mcs/shared/layout';
import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useServerLayout } from '../data/hooks/useServerLayout.ts';
import { qk } from '../data/query-keys.ts';
import { createFakeApi, errorResponse, etagged, type FakeApi, type FakeHandlers } from '../test/fake-api.ts';
import {
  FIXTURE_INSTANCE_ID,
  layoutHash,
  makeAuthSession,
  makeInstance,
  makeLayoutSnapshot,
  makeMutationResponse,
} from '../test/fixtures/index.ts';
import { renderHookWithProviders } from '../test/render.tsx';
import type { ChildSize } from './resize-ops.ts';
import { useLayoutOps } from './useLayoutOps.ts';

const TIMERS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] as const;
const USER: InstanceInfo = makeInstance({ kind: 'user' });
const DRAG = { isUserInteraction: true };

const SPLIT: SplitNode = {
  type: 'split',
  dir: 'row',
  children: [
    { size: { weight: 1 }, node: { type: 'panel', id: 'one' } },
    { size: { weight: 1 }, node: { type: 'panel', id: 'two' } },
  ],
};

const DOC: LayoutDocument = {
  schema: 'caw.layout/1',
  id: 'default',
  title: 'FIXTURE',
  narrow: 'tabs',
  root: SPLIT,
  panels: { one: { use: 'caw.monitor', config: {} }, two: { use: 'caw.errors', config: {} } },
};

const sizes = (first: number): ChildSize[] => [
  { asPercentage: first, inPixels: first * 12 },
  { asPercentage: 100 - first, inPixels: (100 - first) * 12 },
];

function withWeights(revision: number, first: number): LayoutGetResponse {
  const root: SplitNode = {
    ...SPLIT,
    children: SPLIT.children.map((child, index) => ({
      ...child,
      size: { weight: index === 0 ? first : 100 - first },
    })),
  };
  return makeLayoutSnapshot({ revision, hash: layoutHash(revision), document: { ...DOC, root } });
}

afterEach(() => {
  vi.useRealTimers();
});

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await vi.advanceTimersByTimeAsync(5);
  });
}

async function mounted(handlers: FakeHandlers = {}) {
  vi.useFakeTimers({ toFake: [...TIMERS] });
  const state = { snapshot: makeLayoutSnapshot({ document: DOC }) };
  const api: FakeApi = createFakeApi({
    instance: () => USER,
    authSession: () => makeAuthSession(true),
    layoutGet: () => etagged(state.snapshot, `W/"${String(state.snapshot.revision)}-fixture"`),
    layoutList: () => ({ layouts: [] }),
    layoutOps: () => {
      state.snapshot = withWeights(state.snapshot.revision + 1, 60);
      return makeMutationResponse(state.snapshot);
    },
    ...handlers,
  });
  const hook = renderHookWithProviders(() => ({ server: useServerLayout(), ops: useLayoutOps() }), {
    api,
    instance: USER,
  });
  await flush(0);
  await flush(0);
  expect(hook.result.current.server.layout?.hash).toBe(layoutHash(1));
  const drag = (first: number, meta = DRAG) => {
    act(() => {
      hook.result.current.ops.resize(SPLIT, sizes(first), meta);
    });
  };
  const sent = () => api.callsTo('layoutOps').map((call) => call.body);
  return { ...hook, api, state, drag, sent };
}

const opsFor = (first: number) => [
  { op: 'resize', panel: 'one', size: { weight: first } },
  { op: 'resize', panel: 'two', size: { weight: 100 - first } },
];

describe('useLayoutOps (LH-25)', () => {
  it('emits nothing for a size the person did not set', async () => {
    const { drag, sent } = await mounted();
    drag(60, { isUserInteraction: false });
    await flush(5000);
    expect(sent()).toEqual([]);
  });

  it('coalesces the events of one gesture for 600 ms into one request with the hash it was made on', async () => {
    const { drag, sent, result, api } = await mounted();
    drag(55);
    await flush(400);
    drag(58);
    await flush(400);
    drag(60);
    await flush(590);
    expect(sent()).toEqual([]);
    await flush(10);
    expect(sent()).toEqual([{ baseHash: layoutHash(1), ops: opsFor(60) }]);
    expect(result.current.ops.note).toBeNull();
    expect(api.violations).toEqual([]);
  });

  it('sends nothing for a gesture that ends where it began', async () => {
    const { drag, sent } = await mounted();
    drag(60);
    await flush(100);
    drag(50);
    await flush(5000);
    expect(sent()).toEqual([]);
  });

  it('keeps one request in flight, and the trailing one goes with the hash the first produced', async () => {
    let release: () => void = () => undefined;
    let answered = 0;
    const { drag, sent, state } = await mounted({
      layoutOps: () => {
        answered += 1;
        const next = withWeights(answered + 1, answered === 1 ? 60 : 70);
        if (answered > 1) return makeMutationResponse(next);
        return new Promise((resolve) => {
          release = () => {
            state.snapshot = next;
            resolve(makeMutationResponse(next));
          };
        });
      },
    });
    drag(60);
    await flush(600);
    drag(70);
    await flush(600);
    drag(75);
    await flush(600);
    expect(sent()).toHaveLength(1);
    act(() => {
      release();
    });
    await flush(0);
    await flush(0);
    expect(sent()).toEqual([
      { baseHash: layoutHash(1), ops: opsFor(60) },
      { baseHash: layoutHash(2), ops: opsFor(75) },
    ]);
  });

  it('refetches and says so on 409 layout_stale', async () => {
    const { drag, result, api } = await mounted({ layoutOps: () => errorResponse('layout_stale') });
    const reads = api.callsTo('layoutGet').length;
    drag(60);
    await flush(600);
    await flush(0);
    expect(result.current.ops.note).toBe('resize.stale');
    expect(api.callsTo('layoutOps')).toHaveLength(1);
    expect(api.callsTo('layoutGet').length).toBeGreaterThan(reads);
  });

  it('does not send a gesture made on a layout that changed before the send', async () => {
    const { drag, sent, result, state, queryClient } = await mounted();
    drag(60);
    // another client changed the layout, and the page hears of it before the gesture is sent
    state.snapshot = withWeights(2, 30);
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: qk.layout(FIXTURE_INSTANCE_ID), exact: true });
    });
    await flush(600);
    expect(sent()).toEqual([]);
    expect(result.current.ops.note).toBe('resize.stale');
  });

  it('sends nothing when the dry run cannot keep the sizes, and says that they were not saved', async () => {
    const { drag, sent, result } = await mounted();
    drag(100);
    await flush(600);
    expect(sent()).toEqual([]);
    expect(result.current.ops.note).toBe('resize.notSaved');
  });

  it('forgets a waiting gesture when the page goes away', async () => {
    const { drag, sent, unmount } = await mounted();
    drag(60);
    unmount();
    await flush(2000);
    expect(sent()).toEqual([]);
  });
});
