import { routes, type ControlView, type ErrorCode } from '@mcs/shared';
import type { QueryClient } from '@tanstack/react-query';
import { act, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { enMessages } from '../../i18n/messages/en.ts';
import { viMessages } from '../../i18n/messages/vi.ts';
import { createCatalogues, createT } from '../../i18n/translate.ts';
import { createFakeApi, errorResponse, type FakeApi, type FakeHandlers } from '../../test/fake-api.ts';
import {
  FIXTURE_BEARER,
  FIXTURE_INSTANCE_ID,
  makeAuthSession,
  makeControlView,
  makeGrant,
  makeInstance,
} from '../../test/fixtures/index.ts';
import { renderHookWithProviders } from '../../test/render.tsx';
import { ApiError } from '../api-errors.ts';
import { qk } from '../query-keys.ts';
import { describeControlError, useControlActions } from './useControlActions.ts';
import { AUDIT_LIMIT, useControlAudit } from './useControlAudit.ts';
import { CONTROL_POLL_OFF_MS, CONTROL_POLL_ON_MS, useControlState } from './useControlState.ts';

const IID = FIXTURE_INSTANCE_ID;
const TIMERS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] as const;
const USER = makeInstance({ kind: 'user' });

afterEach(() => {
  vi.useRealTimers();
});

function setup(handlers: FakeHandlers = {}, auth = { authenticated: true }): FakeApi {
  return createFakeApi({
    instance: () => USER,
    authSession: () => makeAuthSession(auth.authenticated),
    controlState: () => makeControlView(),
    ...handlers,
  });
}

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const cached = (queryClient: QueryClient): ControlView | undefined =>
  queryClient.getQueryData<ControlView>(qk.controlState(IID));

/** Everything the page keeps of a server answer, as text: what a bearer must never be part of. */
function cacheText(queryClient: QueryClient): string {
  return JSON.stringify([
    queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.state),
    queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state),
  ]);
}

describe('useControlState', () => {
  it('TC-UI-70 asks nothing without the session cookie, and nothing on a task instance', async () => {
    const locked = setup({}, { authenticated: false });
    renderHookWithProviders(() => useControlState(), { api: locked, instance: USER });
    await waitFor(() => {
      expect(locked.callsTo('authSession')).toHaveLength(1);
    });
    expect(locked.callsTo('controlState')).toHaveLength(0);

    const task = setup({ instance: () => makeInstance() });
    renderHookWithProviders(() => useControlState(), { api: task, instance: makeInstance() });
    await waitFor(() => {
      expect(task.callsTo('authSession')).toHaveLength(1);
    });
    expect(task.callsTo('controlState')).toHaveLength(0);
  });

  it('TC-UI-70 polls every 60 s while the switch is off and every 5 s while it is on', async () => {
    vi.useFakeTimers({ toFake: [...TIMERS] });
    let mode: 'off' | 'on' = 'off';
    const api = setup({ controlState: () => makeControlView({ mode }) });
    const { result } = renderHookWithProviders(() => useControlState(), { api, instance: USER });
    await flush();
    await flush();
    expect(api.callsTo('controlState')).toHaveLength(1);
    await flush(CONTROL_POLL_OFF_MS - 1000);
    expect(api.callsTo('controlState')).toHaveLength(1);
    mode = 'on';
    await flush(1000);
    // the answer reaches the observer on a timer of its own
    await flush(10);
    expect(result.current.data?.mode).toBe('on');
    expect(api.callsTo('controlState')).toHaveLength(2);
    await flush(CONTROL_POLL_ON_MS);
    expect(api.callsTo('controlState')).toHaveLength(3);
    expect(CONTROL_POLL_OFF_MS).toBe(60_000);
    expect(CONTROL_POLL_ON_MS).toBe(5000);
    expect(api.violations).toEqual([]);
  });

  it('TC-UI-71 locks the page on a 401', async () => {
    const api = setup({ controlState: () => errorResponse('access_required') });
    const { queryClient } = renderHookWithProviders(() => useControlState(), { api, instance: USER });
    await waitFor(() => {
      expect(queryClient.getQueryData(qk.authSession(IID))).toEqual({ authenticated: false });
    });
  });
});

describe('useControlActions', () => {
  function mount(api: FakeApi) {
    return renderHookWithProviders(() => ({ state: useControlState(), actions: useControlActions() }), {
      api,
      instance: USER,
    });
  }

  it('TC-UI-71 puts the answer of the switch, of Pause and of resume into the view at once', async () => {
    const api = setup({
      controlSetMode: (_query, request) => makeControlView({ mode: (request.body as { mode: 'on' }).mode }),
      controlPause: () => makeControlView({ mode: 'paused', pausedReason: 'human' }),
      controlResume: () => makeControlView({ mode: 'on' }),
    });
    const { result, queryClient } = mount(api);
    await waitFor(() => {
      expect(result.current.state.data?.mode).toBe('off');
    });
    for (const [run, mode] of [
      [
        () => {
          result.current.actions.setMode('on');
        },
        'on',
      ],
      [
        () => {
          result.current.actions.pause();
        },
        'paused',
      ],
      [
        () => {
          result.current.actions.resume();
        },
        'on',
      ],
    ] as const) {
      act(run);
      await waitFor(() => {
        expect(cached(queryClient)?.mode).toBe(mode);
      });
    }
    expect(api.callsTo('controlSetMode')[0]?.body).toEqual({ mode: 'on' });
    // the answers came from the writes: the view was not asked again
    expect(api.callsTo('controlState')).toHaveLength(1);
    expect(api.violations).toEqual([]);
  });

  it('TC-UI-71 revokes a grant, takes a session back and reads the view again', async () => {
    let grants = [makeGrant(1), makeGrant(2)];
    const api = setup({
      controlState: () => makeControlView({ mode: 'on', grants }),
      controlRevokeGrant: (_query, request) => {
        grants = grants.filter((grant) => grant.id !== request.params['id']);
        return { id: request.params['id'] };
      },
      controlTakeOver: (_query, request) => ({ name: request.params['name'], grants: 1 }),
    });
    const { result } = mount(api);
    await waitFor(() => {
      expect(result.current.state.data?.grants).toHaveLength(2);
    });
    act(() => {
      result.current.actions.revoke(makeGrant(1).id);
    });
    await waitFor(() => {
      expect(result.current.state.data?.grants.map((grant) => grant.id)).toEqual([makeGrant(2).id]);
    });
    act(() => {
      result.current.actions.takeOver('fixture-term-1');
    });
    await waitFor(() => {
      expect(api.callsTo('controlState')).toHaveLength(3);
    });
    expect(api.callsTo('controlTakeOver')[0]?.params).toEqual({ name: 'fixture-term-1' });
    expect(api.violations).toEqual([]);
  });

  it('TC-UI-71 hands the bearer of a new grant to its caller and keeps it out of both caches', async () => {
    const grant = makeGrant(1);
    let grants: ReturnType<typeof makeGrant>[] = [];
    const api = setup({
      controlState: () => makeControlView({ mode: 'on', grants }),
      controlCreateGrant: () => {
        grants = [grant];
        return { grant, bearer: FIXTURE_BEARER };
      },
    });
    const { result, queryClient } = mount(api);
    await waitFor(() => {
      expect(result.current.state.data?.mode).toBe('on');
    });
    let bearer = '';
    await act(async () => {
      const answer = await result.current.actions.createScriptGrant({
        label: grant.label,
        verbs: grant.verbs,
        folders: [],
        named: [],
        ttlSeconds: 3600,
        budgets: grant.budgets,
        allowUnpromptedChildren: false,
      });
      bearer = answer.bearer;
    });
    expect(bearer).toBe(FIXTURE_BEARER);
    await waitFor(() => {
      expect(result.current.state.data?.grants).toHaveLength(1);
    });
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(cacheText(queryClient)).not.toContain(FIXTURE_BEARER);
    expect(api.violations).toEqual([]);
  });

  it('TC-UI-71 locks the page on a 401 of a write and keeps the failure for the view', async () => {
    const api = setup({ controlPause: () => errorResponse('access_required') });
    const { result, queryClient } = mount(api);
    await waitFor(() => {
      expect(result.current.state.data).toBeDefined();
    });
    act(() => {
      result.current.actions.pause();
    });
    await waitFor(() => {
      expect(queryClient.getQueryData(qk.authSession(IID))).toEqual({ authenticated: false });
    });
    expect(result.current.actions.error?.info.code).toBe('access_required');
    expect(api.callsTo('controlPause')).toHaveLength(1);
  });
});

describe('describeControlError', () => {
  const CODES: readonly ErrorCode[] = [
    'control_disabled',
    'grant_required',
    'grant_scope',
    'control_budget',
    'prompt_invalid',
    'prompt_unverified',
    'session_busy',
    'session_blocked',
    'not_observable',
    'human_active',
    'prompt_stalled',
    'interrupt_stalled',
    'session_replaced',
    'taken_over',
    'spawn_launch_unsafe',
    'grant_not_found',
  ];
  const catalogues = createCatalogues({ initial: { en: enMessages, vi: viMessages } });
  const failure = (code: ErrorCode): ApiError =>
    new ApiError('diagnostic', {
      kind: 'http',
      status: 409,
      code,
      endpoint: 'controlResume',
      requestId: null,
      serverMessage: 'SERVER-TEXT',
    });

  it.each(['en', 'vi'] as const)('TC-UI-71 has a sentence of its own for each of the 16 codes (%s)', (locale) => {
    const t = createT(locale, catalogues);
    const sentences = CODES.map((code) => describeControlError(failure(code), t));
    expect(CODES).toHaveLength(16);
    expect(new Set(sentences).size).toBe(16);
    for (const sentence of sentences) {
      expect(sentence).not.toContain('SERVER-TEXT');
      expect(sentence).not.toBe('');
    }
  });

  it('TC-UI-71 leaves every other failure to the common words', () => {
    const t = createT('en', catalogues);
    const other = failure('terminal_not_found');
    expect(describeControlError(other, t)).toBe(t('error.handling.terminalNotFound').replace(/[. ]+$/u, ''));
  });
});

describe('useControlAudit', () => {
  it('TC-UI-71 asks for the newest lines only while it is wanted', async () => {
    const api = setup({ controlAudit: () => ({ lines: [], total: 0 }) });
    const { result, rerender } = renderHookWithProviders((props: { open: boolean }) => useControlAudit(props.open), {
      api,
      instance: USER,
      initialProps: { open: false },
    });
    await waitFor(() => {
      expect(api.callsTo('authSession')).toHaveLength(1);
    });
    expect(api.callsTo('controlAudit')).toHaveLength(0);
    rerender({ open: true });
    await waitFor(() => {
      expect(result.current.data).toEqual({ lines: [], total: 0 });
    });
    expect(api.callsTo('controlAudit')[0]?.query.get('limit')).toBe(String(AUDIT_LIMIT));
    expect(routes.controlAudit.query.safeParse({ limit: String(AUDIT_LIMIT) }).success).toBe(true);
  });
});
