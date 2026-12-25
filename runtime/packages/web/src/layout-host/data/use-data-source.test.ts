import { routes, type RouteId } from '@mcs/shared';
import { DATA_SOURCE_IDS, DATA_SOURCES } from '@mcs/shared/layout';
import { focusManager } from '@tanstack/react-query';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFakeApi, errorResponse, type FakeApi, type FakeHandlers } from '../../test/fake-api.ts';
import * as fixtures from '../../test/fixtures/index.ts';
import { renderHookWithProviders } from '../../test/render.tsx';
import { useDataSource, type UseDataSourceOptions } from './use-data-source.ts';

const INSTANCE = fixtures.makeInstance();
const IID = INSTANCE.instanceId;

const ANSWERS: FakeHandlers = {
  listSessions: () => fixtures.makeSessionPage([fixtures.makeSession()]),
  listAgents: () => fixtures.makeAgentPage([fixtures.makeAgent()]),
  listEvents: () => fixtures.makeEventPage([fixtures.makeEvent()]),
  workItemBoard: () => fixtures.makeWorkItemBoard(),
  analyticsUsage: () => fixtures.makeUsageReport(),
  analyticsSeries: () => fixtures.makeUsageSeries(),
  analyticsTools: () => fixtures.makeToolFrequencyReport(),
  overview: () => fixtures.makeOverview(),
  health: () => fixtures.makeHealth('ok'),
  listAlerts: () => fixtures.makePage([]),
};

const fakeApi = (handlers: FakeHandlers = {}): FakeApi =>
  createFakeApi({ instance: () => INSTANCE, ...ANSWERS, ...handlers });

const options = (patch: Partial<UseDataSourceOptions> = {}): UseDataSourceOptions => ({
  source: 'sessions',
  query: {},
  refreshSeconds: 10,
  visible: true,
  ...patch,
});

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const SECOND = 1000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  focusManager.setFocused(undefined);
  vi.useRealTimers();
});

describe('useDataSource', () => {
  it('DP-08 gives the answer of the route and refreshes it at its interval', async () => {
    const api = fakeApi();
    const hook = renderHookWithProviders(() => useDataSource(options({ query: { limit: 5 } })), { api });
    expect(hook.result.current.status).toEqual({ kind: 'loading' });
    await flush();
    expect(hook.result.current.data).toEqual(fixtures.makeSessionPage([fixtures.makeSession()]));
    expect(hook.result.current.status).toMatchObject({ kind: 'ok' });
    expect(hook.result.current.error).toBeNull();
    expect(api.callsTo('listSessions').map((call) => call.query.toString())).toEqual(['limit=5']);
    await flush(9 * SECOND);
    expect(api.callsTo('listSessions')).toHaveLength(1);
    await flush(2 * SECOND);
    expect(api.callsTo('listSessions')).toHaveLength(2);
    expect(api.violations).toEqual([]);
  });

  it('DP-08 starts every key with the instance id and holds the route and the query text', async () => {
    const hook = renderHookWithProviders(() => useDataSource(options({ query: { limit: 5 } })), { api: fakeApi() });
    await flush();
    const keys = hook.queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey);
    expect(keys).toContainEqual(['mcs', IID, 'data', 'listSessions', 'limit=5']);
  });

  it('DP-08 asks once per interval for two panels with one source and query, also when the second comes later', async () => {
    const api = fakeApi();
    const panel = (query: UseDataSourceOptions['query']) => () => useDataSource(options({ query }));
    const first = renderHookWithProviders(panel({ limit: 5, dir: 'asc' }), { api });
    await flush(3 * SECOND);
    // a second panel of the same page: the same client, three seconds later
    renderHookWithProviders(panel({ dir: 'asc', limit: 5 }), { api, queryClient: first.queryClient });
    await flush();
    expect(api.callsTo('listSessions')).toHaveLength(1);
    await flush(60 * SECOND);
    // one at the start and one for each ten seconds after it
    expect(api.callsTo('listSessions').length).toBeGreaterThanOrEqual(6);
    expect(api.callsTo('listSessions').length).toBeLessThanOrEqual(7);
  });

  it('DP-08 never refreshes faster than five seconds', async () => {
    const api = fakeApi();
    renderHookWithProviders(() => useDataSource(options({ refreshSeconds: 1 })), { api });
    await flush();
    await flush(4 * SECOND);
    expect(api.callsTo('listSessions')).toHaveLength(1);
    await flush(2 * SECOND);
    expect(api.callsTo('listSessions')).toHaveLength(2);
  });

  it('DP-08 is silent while hidden, keeps what it had and asks again when shown', async () => {
    const api = fakeApi();
    const hook = renderHookWithProviders(({ visible }: { visible: boolean }) => useDataSource(options({ visible })), {
      api,
      initialProps: { visible: false },
    });
    await flush(60 * SECOND);
    expect(api.callsTo('listSessions')).toHaveLength(0);
    hook.rerender({ visible: true });
    await flush();
    expect(api.callsTo('listSessions')).toHaveLength(1);
    hook.rerender({ visible: false });
    await flush(60 * SECOND);
    expect(api.callsTo('listSessions')).toHaveLength(1);
    expect(hook.result.current.data).toBeDefined();
    hook.rerender({ visible: true });
    await flush();
    expect(api.callsTo('listSessions')).toHaveLength(2);
  });

  it('DP-08 does not refresh while the page is hidden', async () => {
    const api = fakeApi();
    renderHookWithProviders(() => useDataSource(options()), { api });
    await flush();
    focusManager.setFocused(false);
    await flush(60 * SECOND);
    expect(api.callsTo('listSessions')).toHaveLength(1);
  });

  it('DP-08 has at most two requests in flight for all panels', async () => {
    const gates: (() => void)[] = [];
    const held = (answer: () => unknown) => () =>
      new Promise((resolve) => {
        gates.push(() => {
          resolve(answer());
        });
      });
    const api = fakeApi({
      listSessions: held(() => fixtures.makeSessionPage([])),
      listAgents: held(() => fixtures.makeAgentPage([])),
      overview: held(() => fixtures.makeOverview()),
    });
    renderHookWithProviders(
      () => {
        useDataSource(options({ source: 'sessions' }));
        useDataSource(options({ source: 'agents' }));
        useDataSource(options({ source: 'overview' }));
      },
      { api },
    );
    await flush();
    expect(api.calls.map((call) => call.id)).toEqual(['listSessions', 'listAgents']);
    gates[0]?.();
    await flush();
    expect(api.calls.map((call) => call.id)).toEqual(['listSessions', 'listAgents', 'overview']);
    gates[1]?.();
    gates[2]?.();
    await flush();
  });

  it('DP-08 cancels the request of a panel that goes away and frees its slot', async () => {
    const signals: (AbortSignal | null)[] = [];
    const never: FakeHandlers = {
      listSessions: (_query, request) => {
        signals.push(request.signal);
        return new Promise(() => undefined);
      },
      listAgents: (_query, request) => {
        signals.push(request.signal);
        return new Promise(() => undefined);
      },
    };
    const api = fakeApi(never);
    const hook = renderHookWithProviders(
      () => {
        useDataSource(options({ source: 'sessions' }));
        useDataSource(options({ source: 'agents' }));
      },
      { api },
    );
    await flush();
    hook.unmount();
    await flush();
    expect(signals.map((signal) => signal?.aborted)).toEqual([true, true]);
    const next = renderHookWithProviders(() => useDataSource(options({ source: 'overview' })), { api });
    await flush();
    expect(next.result.current.data).toBeDefined();
  });

  it('DP-08 keeps the last good data when a refresh fails, and says so', async () => {
    const api = fakeApi();
    const hook = renderHookWithProviders(() => useDataSource(options()), { api });
    await flush();
    const good = hook.result.current.data;
    api.handlers = { ...api.handlers, listSessions: () => errorResponse('internal_error') };
    await flush(11 * SECOND);
    expect(hook.result.current.data).toEqual(good);
    expect(hook.result.current.status).toMatchObject({ kind: 'error' });
    expect(hook.result.current.status).not.toMatchObject({ lastGoodAt: null });
    expect(hook.result.current.error?.info.code).toBe('internal_error');

    api.handlers = { ...api.handlers, ...ANSWERS };
    act(() => {
      hook.result.current.retry();
    });
    await flush();
    expect(hook.result.current.status).toMatchObject({ kind: 'ok' });
    expect(hook.result.current.error).toBeNull();
  });

  it('DP-09 asks nothing for a query that may not be asked, and keeps it apart from a real entry', async () => {
    const api = fakeApi();
    const hook = renderHookWithProviders(
      () => ({
        good: useDataSource(options({ source: 'health' })),
        bad: useDataSource(options({ source: 'health', query: { session: 'x' } })),
      }),
      { api },
    );
    await flush();
    expect(api.callsTo('health')).toHaveLength(1);
    expect(hook.result.current.bad.data).toBeUndefined();
    expect(hook.result.current.bad.status).toMatchObject({ kind: 'error', lastGoodAt: null });
    act(() => {
      hook.result.current.bad.retry();
    });
    await flush(60 * SECOND);
    expect(api.calls.every((call) => call.query.size === 0)).toBe(true);
  });

  it('DP-09 sends only GET requests, to the ten source routes', async () => {
    const api = fakeApi();
    renderHookWithProviders(
      () => {
        // a fixed list: the hooks run in the same order every time
        for (const source of DATA_SOURCE_IDS) {
          // eslint-disable-next-line react-hooks/rules-of-hooks -- the ten ids are a constant
          useDataSource(options({ source }));
        }
      },
      { api },
    );
    await flush(21 * SECOND);
    const sourceRoutes: RouteId[] = DATA_SOURCE_IDS.map((id) => DATA_SOURCES[id].routeId);
    expect([...new Set(api.calls.map((call) => call.id))].sort()).toEqual([...sourceRoutes].sort());
    for (const call of api.calls) {
      expect(call.method, call.id).toBe('GET');
      expect(call.body, call.id).toBeUndefined();
      // every id is a source route by the assertion above; the fake also knows the layout routes
      expect(new URL(call.url, 'http://fake.invalid').pathname, call.id).toBe(routes[call.id as RouteId].path);
    }
    for (const id of sourceRoutes) expect(api.callsTo(id), id).toHaveLength(3);
    expect(api.violations).toEqual([]);
  });
});
