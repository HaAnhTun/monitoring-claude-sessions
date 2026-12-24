import { act, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFakeApi, errorResponse, type FakeHandlers } from '../../test/fake-api.ts';
import { FIXTURE_INSTANCE_ID, makeAuthSession, makeInstance, restorableFixture } from '../../test/fixtures/index.ts';
import { renderHookWithProviders } from '../../test/render.tsx';
import { qk } from '../query-keys.ts';
import { RESTORABLE_POLL_MS, useForgetRestorable, useRestorable } from './useRestorable.ts';

const IID = FIXTURE_INSTANCE_ID;
const TIMERS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] as const;

afterEach(() => {
  vi.useRealTimers();
});

function fakeApi(handlers: FakeHandlers = {}, authenticated = true) {
  return createFakeApi({
    instance: () => makeInstance(),
    authSession: () => makeAuthSession(authenticated),
    terminalRestorable: () => restorableFixture(),
    ...handlers,
  });
}

describe('useRestorable', () => {
  it('asks nothing before the browser holds the session', async () => {
    const api = fakeApi({}, false);
    const { result } = renderHookWithProviders(() => useRestorable(), { api });
    await waitFor(() => {
      expect(api.callsTo('authSession')).toHaveLength(1);
    });
    await act(() => Promise.resolve());
    expect(api.callsTo('terminalRestorable')).toHaveLength(0);
    expect(result.current.data).toBeUndefined();
  });

  it('reads the list and polls it every 15 s', async () => {
    vi.useFakeTimers({ toFake: [...TIMERS] });
    const api = fakeApi();
    const { result } = renderHookWithProviders(() => useRestorable(), { api });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.data?.entries).toHaveLength(2);
    expect(api.callsTo('terminalRestorable')).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RESTORABLE_POLL_MS);
    });
    expect(api.callsTo('terminalRestorable')).toHaveLength(2);
    expect(RESTORABLE_POLL_MS).toBe(15_000);
    expect(api.violations).toEqual([]);
  });

  it('a 401 locks the page', async () => {
    const api = fakeApi({ terminalRestorable: () => errorResponse('access_required') });
    const { result, queryClient } = renderHookWithProviders(() => useRestorable(), { api });
    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });
    expect(queryClient.getQueryData(qk.authSession(IID))).toEqual({ authenticated: false });
  });

  it('lives under the terminal prefix, so an invalidation of the terminals reads it again', async () => {
    const api = fakeApi();
    const { result, queryClient } = renderHookWithProviders(() => useRestorable(), { api });
    await waitFor(() => {
      expect(result.current.data).toBeDefined();
    });
    await act(() => queryClient.invalidateQueries({ queryKey: qk.terminalState(IID) }));
    expect(api.callsTo('terminalRestorable')).toHaveLength(2);
  });
});

describe('useForgetRestorable', () => {
  it('sends the ids once and reads the list again', async () => {
    const api = fakeApi({ terminalRestorableForget: () => ({ forgotten: 1 }) });
    const { result } = renderHookWithProviders(() => ({ list: useRestorable(), forget: useForgetRestorable() }), {
      api,
    });
    await waitFor(() => {
      expect(result.current.list.data).toBeDefined();
    });
    await act(async () => {
      await result.current.forget.mutateAsync({ ids: ['r_000000000001'] });
    });
    expect(api.callsTo('terminalRestorableForget').map((call) => call.body)).toEqual([{ ids: ['r_000000000001'] }]);
    await waitFor(() => {
      expect(api.callsTo('terminalRestorable')).toHaveLength(2);
    });
    expect(api.violations).toEqual([]);
  });

  it('never retries a failure', async () => {
    const api = fakeApi({ terminalRestorableForget: () => errorResponse('terminal_unavailable') });
    const { result } = renderHookWithProviders(() => useForgetRestorable(), { api });
    await act(async () => {
      await expect(result.current.mutateAsync({ ids: ['r_000000000001'] })).rejects.toThrow();
    });
    expect(api.callsTo('terminalRestorableForget')).toHaveLength(1);
  });
});
