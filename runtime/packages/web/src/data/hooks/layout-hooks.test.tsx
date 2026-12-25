import type { InstanceInfo } from '@mcs/shared';
import type { LayoutGetResponse } from '@mcs/shared/layout';
import { act, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFakeApi, errorResponse, etagged, type FakeApi, type FakeHandlers } from '../../test/fake-api.ts';
import {
  FIXTURE_INSTANCE_ID,
  layoutHash,
  makeAuthSession,
  makeInstance,
  makeLayoutList,
  makeLayoutSnapshot,
  makeMutationResponse,
  makeProposal,
  proposalId,
} from '../../test/fixtures/index.ts';
import { renderHookWithProviders } from '../../test/render.tsx';
import { ApiError } from '../api-errors.ts';
import { qk } from '../query-keys.ts';
import { useLayoutMutations } from './useLayoutMutations.ts';
import { usePreviewProposal } from './usePreviewProposal.ts';
import { useLayoutList, useServerLayout } from './useServerLayout.ts';

const IID = FIXTURE_INSTANCE_ID;
const TIMERS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] as const;
/** The layout routes are mounted by the user instance only. */
const USER: InstanceInfo = makeInstance({ kind: 'user' });

afterEach(() => {
  vi.useRealTimers();
});

function setup(handlers: FakeHandlers = {}, authenticated = true): FakeApi {
  return createFakeApi({
    instance: () => USER,
    authSession: () => makeAuthSession(authenticated),
    ...handlers,
  });
}

/** Advances the fake clock and then a little more: the query cache tells its observers on a timer of its own. */
async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await vi.advanceTimersByTimeAsync(5);
  });
}

/** A served layout that a test may change; its ETag follows its revision, as the server's does. */
function served(initial: LayoutGetResponse = makeLayoutSnapshot()) {
  const state = { snapshot: initial };
  const handler = () => etagged(state.snapshot, `W/"${String(state.snapshot.revision)}-fixture"`);
  return { state, handler };
}

/** A promise a test settles by hand, to hold a request in flight. */
function deferred<T>() {
  let release: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const conditionOf = (api: FakeApi) => api.callsTo('layoutGet').map((call) => call.headers['if-none-match'] ?? null);

describe('useServerLayout: the ETag poll (LH-21)', () => {
  it('polls every 2 s with the tag it got and keeps the same object while the answer is 304', async () => {
    vi.useFakeTimers({ toFake: [...TIMERS] });
    const { state, handler } = served();
    const api = setup({ layoutGet: handler });
    let renders = 0;
    const { result } = renderHookWithProviders(
      () => {
        renders += 1;
        return useServerLayout();
      },
      { api, instance: USER },
    );
    await flush(0);
    await flush(0);
    const first = result.current.layout;
    expect(first?.hash).toBe(layoutHash(1));
    const settled = renders;
    await flush(2000);
    await flush(2000);
    expect(conditionOf(api)).toEqual([null, 'W/"1-fixture"', 'W/"1-fixture"']);
    expect(result.current.layout).toBe(first);
    expect(result.current.degraded).toBeNull();
    expect(renders).toBe(settled);

    state.snapshot = makeLayoutSnapshot({ revision: 2, hash: layoutHash(2), canUndo: true });
    await flush(2000);
    expect(result.current.layout?.hash).toBe(layoutHash(2));
    await flush(2000);
    expect(conditionOf(api).at(-1)).toBe('W/"2-fixture"');
    expect(api.violations).toEqual([]);
  });

  it('rechecks only every 60 s while the server says that customization is off', async () => {
    vi.useFakeTimers({ toFake: [...TIMERS] });
    const { handler } = served(makeLayoutSnapshot({ enabled: false }));
    const api = setup({ layoutGet: handler });
    renderHookWithProviders(() => useServerLayout(), { api, instance: USER });
    await flush(0);
    await flush(0);
    await flush(59_000);
    expect(api.callsTo('layoutGet')).toHaveLength(1);
    await flush(1000);
    expect(api.callsTo('layoutGet')).toHaveLength(2);
  });

  it.each([
    ['a task instance, which mounts no layout route', makeInstance({ kind: 'task' }), true, true],
    ['a browser without the session cookie', USER, false, true],
    ['a caller that turned it off', USER, true, false],
  ])('sends no layout request for %s', async (_case, instance, authenticated, enabled) => {
    vi.useFakeTimers({ toFake: [...TIMERS] });
    const api = setup({ layoutGet: () => makeLayoutSnapshot() }, authenticated);
    const { result } = renderHookWithProviders(() => useServerLayout({ enabled }), { api, instance });
    await flush(0);
    await flush(60_000);
    expect(api.callsTo('layoutGet')).toHaveLength(0);
    expect(result.current.layout).toBeUndefined();
    expect(result.current.degraded).toBeNull();
  });

  it('keeps the last good layout and says why it is degraded, then recovers', async () => {
    vi.useFakeTimers({ toFake: [...TIMERS] });
    const { handler } = served();
    const api = setup({ layoutGet: handler });
    const { result } = renderHookWithProviders(() => useServerLayout(), { api, instance: USER });
    await flush(0);
    await flush(0);
    const good = result.current.layout;

    api.handlers.layoutGet = () => errorResponse('internal_error');
    await flush(2000);
    expect(result.current.degraded).toBe('fetch_failed');
    expect(result.current.layout).toBe(good);

    api.handlers.layoutGet = () => new Response('{"enabled":"perhaps"}', { status: 200 });
    await flush(2000);
    expect(result.current.degraded).toBe('invalid');
    expect(result.current.layout).toBe(good);

    api.handlers.layoutGet = handler;
    await flush(2000);
    expect(result.current.degraded).toBeNull();
    expect(result.current.layout).toBe(good);
  });

  it('locks the page when the read answers access_required', async () => {
    const api = setup({ layoutGet: () => errorResponse('access_required') });
    const { queryClient } = renderHookWithProviders(() => useServerLayout(), { api, instance: USER });
    await waitFor(() => {
      expect(queryClient.getQueryData(qk.authSession(IID))).toEqual({ authenticated: false });
    });
  });

  it('lists the layouts', async () => {
    const api = setup({ layoutList: () => makeLayoutList() });
    const { result } = renderHookWithProviders(() => useLayoutList(), { api, instance: USER });
    await waitFor(() => {
      expect(result.current.data?.layouts.map((layout) => layout.id)).toEqual(['default']);
    });
  });
});

describe('useLayoutMutations (LH-21, LH-23)', () => {
  const useBoth = () => ({ server: useServerLayout(), mutations: useLayoutMutations() });
  const after = makeLayoutSnapshot({ revision: 2, hash: layoutHash(2), seq: 2, canUndo: true });
  const before = makeLayoutSnapshot();
  const tagged = () => etagged(before, 'W/"1-fixture"');

  async function mounted(handlers: FakeHandlers) {
    const api = setup({ layoutGet: tagged, ...handlers });
    const hook = renderHookWithProviders(useBoth, { api, instance: USER });
    await waitFor(() => {
      expect(hook.result.current.server.layout?.hash).toBe(layoutHash(1));
    });
    return { ...hook, api };
  }

  it('puts the answer of an own apply into the cache at once, and the next poll asks without a tag', async () => {
    vi.useFakeTimers({ toFake: [...TIMERS] });
    const api = setup({ layoutGet: tagged, layoutProposalApply: () => makeMutationResponse(after) });
    const { result } = renderHookWithProviders(useBoth, { api, instance: USER });
    await flush(0);
    await flush(0);

    await act(async () => {
      await result.current.mutations.apply.mutateAsync({ pid: proposalId(1), candidateHash: layoutHash(2) });
    });
    await flush(0);
    expect(result.current.server.layout?.hash).toBe(layoutHash(2));
    expect(api.callsTo('layoutGet')).toHaveLength(1);
    expect(api.callsTo('layoutProposalApply')).toMatchObject([
      { params: { pid: proposalId(1) }, body: { candidateHash: layoutHash(2) } },
    ]);

    api.handlers.layoutGet = () => etagged(after, 'W/"2-fixture"');
    await flush(2000);
    expect(conditionOf(api).at(-1)).toBeNull();
    expect(api.violations).toEqual([]);
  });

  it.each([
    ['a 304', 'W/"1-fixture"'],
    ['the old layout in full', 'W/"0-fixture"'],
  ])('does not let a poll in flight during a write bring the old layout back: %s', async (_answer, tag) => {
    vi.useFakeTimers({ toFake: [...TIMERS] });
    const api = setup({ layoutGet: tagged, layoutSwitch: () => makeMutationResponse(after) });
    const { result } = renderHookWithProviders(useBoth, { api, instance: USER });
    await flush(0);
    await flush(0);

    const late = deferred<unknown>();
    api.handlers.layoutGet = () => late.promise;
    await flush(2000);
    expect(api.callsTo('layoutGet')).toHaveLength(2);
    await act(async () => {
      await result.current.mutations.switchTo.mutateAsync({ id: 'default' });
    });
    late.release(etagged(before, tag));
    await flush(0);
    expect(result.current.server.layout?.hash).toBe(layoutHash(2));
  });

  it('sends each change once to its route with the body of the contract', async () => {
    const { result, api } = await mounted({
      layoutProposalReject: () => ({ snapshot: after }),
      layoutOps: () => makeMutationResponse(after),
      layoutSwitch: () => makeMutationResponse(after),
      layoutUndo: () => makeMutationResponse(after),
      layoutReset: () => makeMutationResponse(after),
      layoutSettings: () => ({ snapshot: after }),
    });
    const resize = { op: 'resize', panel: 'projects', size: { px: 320 } } as const;
    await act(async () => {
      const { mutations } = result.current;
      await mutations.reject.mutateAsync({ pid: proposalId(1) });
      await mutations.reject.mutateAsync({ pid: proposalId(2), restoreFile: true });
      await mutations.ops.mutateAsync({ baseHash: layoutHash(1), ops: [resize] });
      await mutations.switchTo.mutateAsync({ id: 'default' });
      await mutations.undo.mutateAsync({});
      await mutations.reset.mutateAsync({ id: 'default' });
      await mutations.setEnabled.mutateAsync({ enabled: false });
    });
    const writes = api.calls.filter((call) => call.method === 'POST').map((call) => [call.id, call.body]);
    expect(writes).toEqual([
      ['layoutProposalReject', {}],
      ['layoutProposalReject', { restoreFile: true }],
      ['layoutOps', { baseHash: layoutHash(1), ops: [resize] }],
      ['layoutSwitch', { id: 'default' }],
      ['layoutUndo', {}],
      ['layoutReset', { id: 'default' }],
      ['layoutSettings', { enabled: false }],
    ]);
    expect(api.violations).toEqual([]);
  });

  it('sends an operations body over 4 KiB, up to the limit of its route', async () => {
    const { result, api } = await mounted({ layoutOps: () => makeMutationResponse(after) });
    const ops = Array.from({ length: 40 }, () => ({
      op: 'set' as const,
      panel: 'projects',
      config: { note: 'y'.repeat(100) },
    }));
    await act(async () => {
      await result.current.mutations.ops.mutateAsync({ baseHash: layoutHash(1), ops });
    });
    const [call] = api.callsTo('layoutOps');
    expect(JSON.stringify(call?.body).length).toBeGreaterThan(4096);
    expect(api.violations).toEqual([]);
  });

  it('reports a stale hash as its code, sends it once and reads the layout again', async () => {
    const { result, api } = await mounted({ layoutProposalApply: () => errorResponse('proposal_stale') });
    const reads = api.callsTo('layoutGet').length;
    await act(async () => {
      await result.current.mutations.apply
        .mutateAsync({ pid: proposalId(1), candidateHash: layoutHash(2) })
        .catch(() => undefined);
    });
    await waitFor(() => {
      expect(result.current.mutations.apply.error).toBeInstanceOf(ApiError);
    });
    expect(result.current.mutations.apply.error?.info.code).toBe('proposal_stale');
    expect(api.callsTo('layoutProposalApply')).toHaveLength(1);
    await waitFor(() => {
      expect(api.callsTo('layoutGet').length).toBeGreaterThan(reads);
    });
    expect(result.current.server.layout?.hash).toBe(layoutHash(1));
  });

  it('locks the page when a write answers access_required', async () => {
    const { result, queryClient } = await mounted({ layoutUndo: () => errorResponse('access_required') });
    await act(async () => {
      await result.current.mutations.undo.mutateAsync({}).catch(() => undefined);
    });
    expect(queryClient.getQueryData(qk.authSession(IID))).toEqual({ authenticated: false });
  });
});

describe('usePreviewProposal (LH-21)', () => {
  it('reads one proposal and writes nothing', async () => {
    const api = setup({ layoutProposalGet: () => ({ proposal: makeProposal() }) });
    const { result } = renderHookWithProviders(() => usePreviewProposal(proposalId(1)), { api, instance: USER });
    await waitFor(() => {
      expect(result.current.data?.id).toBe(proposalId(1));
    });
    expect(api.callsTo('layoutProposalGet')).toMatchObject([{ params: { pid: proposalId(1) } }]);
    expect(api.calls.filter((call) => call.method !== 'GET')).toEqual([]);
    expect(api.violations).toEqual([]);
  });

  it('asks nothing without a pid and answers not-found without a request for an id that is not one', async () => {
    const api = setup();
    const none = renderHookWithProviders(() => usePreviewProposal(null), { api, instance: USER });
    const bad = renderHookWithProviders(() => usePreviewProposal('../layout'), { api, instance: USER });
    await waitFor(() => {
      expect(bad.result.current.error).toBeInstanceOf(ApiError);
    });
    expect(bad.result.current.error?.info).toMatchObject({ status: 404, invalidIdentifier: true });
    expect(none.result.current.data).toBeUndefined();
    expect(api.callsTo('layoutProposalGet')).toHaveLength(0);
  });

  it('keeps proposal_not_found as the error of the proposal', async () => {
    const api = setup({ layoutProposalGet: () => errorResponse('proposal_not_found') });
    const { result } = renderHookWithProviders(() => usePreviewProposal(proposalId(9)), { api, instance: USER });
    await waitFor(() => {
      expect(result.current.error?.info.code).toBe('proposal_not_found');
    });
  });
});
