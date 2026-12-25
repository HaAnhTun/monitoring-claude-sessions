// LH-26 (the hook): the render report is sent after it changed, debounced and at most once a second, never in a preview or
// while customization is off; `ok: false` only when the caller says that the whole layout fell back.
import type { InstanceInfo } from '@mcs/shared';
import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFakeApi, errorResponse, type FakeApi, type FakeHandlers } from '../test/fake-api.ts';
import { layoutHash, makeAuthSession, makeInstance } from '../test/fixtures/index.ts';
import { renderHookWithProviders } from '../test/render.tsx';
import { useReportPoster, type ReportContent } from './useReportPoster.ts';

const TIMERS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] as const;
const USER: InstanceInfo = makeInstance({ kind: 'user' });

const content = (n = 1, status: 'loading' | 'mounted' = 'mounted'): ReportContent => ({
  layoutHash: layoutHash(n),
  panels: [{ id: 'one', use: 'caw.monitor', status }],
});

interface Props {
  content: ReportContent | null;
  preview: boolean;
  enabled: boolean;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await vi.advanceTimersByTimeAsync(5);
  });
}

async function mounted(initial: Partial<Props> = {}, handlers: FakeHandlers = {}, instance = USER) {
  vi.useFakeTimers({ toFake: [...TIMERS] });
  const api: FakeApi = createFakeApi({
    instance: () => instance,
    authSession: () => makeAuthSession(true),
    layoutReportPost: () => ({ accepted: true, rolledBack: false }),
    ...handlers,
  });
  const first: Props = { content: content(), preview: false, enabled: true, ...initial };
  const hook = renderHookWithProviders((props: Props) => useReportPoster(props), {
    api,
    instance,
    initialProps: first,
  });
  await flush(0);
  const set = (props: Partial<Props>) => {
    hook.rerender({ ...first, ...props });
  };
  const bodies = () => api.callsTo('layoutReportPost').map((call) => call.body as Record<string, unknown>);
  return { ...hook, api, set, bodies };
}

describe('useReportPoster (LH-26)', () => {
  it('sends one report 500 ms after the content settled, with a client id, the viewport and the visibility', async () => {
    const { bodies, api } = await mounted();
    await flush(450);
    expect(bodies()).toEqual([]);
    await flush(50);
    expect(bodies()).toEqual([
      {
        clientId: expect.stringMatching(/^c-[0-9a-z]{4,16}$/) as unknown,
        layoutHash: layoutHash(1),
        ok: true,
        visibility: 'visible',
        viewport: [window.innerWidth, window.innerHeight],
        panels: content().panels,
      },
    ]);
    await flush(60_000);
    expect(bodies()).toHaveLength(1);
    expect(api.violations).toEqual([]);
  });

  it('debounces a run of changes and keeps at least a second between two reports', async () => {
    const { bodies, set } = await mounted({ content: content(1, 'loading') });
    await flush(300);
    set({ content: content(1, 'mounted') });
    await flush(500);
    expect(bodies()).toHaveLength(1);
    set({ content: content(2) });
    await flush(900);
    expect(bodies()).toHaveLength(1);
    await flush(100);
    expect(bodies()).toHaveLength(2);
    expect(bodies()[1]).toMatchObject({ layoutHash: layoutHash(2) });
  });

  it('does not send again for an equal content in a new object', async () => {
    const { bodies, set } = await mounted();
    await flush(500);
    set({ content: content() });
    await flush(5000);
    expect(bodies()).toHaveLength(1);
  });

  it('reports a tab that was hidden', async () => {
    const { bodies } = await mounted();
    await flush(500);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush(2000);
    expect(bodies()[1]).toMatchObject({ visibility: 'hidden' });
  });

  it.each([
    ['in a preview', { preview: true }],
    ['while customization is off', { enabled: false }],
    ['before there is something to report', { content: null }],
  ])('sends nothing %s', async (_case, props) => {
    const { bodies, result } = await mounted(props);
    await flush(5000);
    if (!('content' in props)) {
      act(() => {
        result.current.reportFallback(layoutHash(1));
      });
    }
    await flush(5000);
    expect(bodies()).toEqual([]);
  });

  it('sends nothing from a task instance', async () => {
    const { bodies } = await mounted({}, {}, makeInstance({ kind: 'task' }));
    await flush(5000);
    expect(bodies()).toEqual([]);
  });

  it('reports again after a preview, as the server forgets an old report', async () => {
    const { bodies, set } = await mounted();
    await flush(500);
    set({ preview: true });
    await flush(5000);
    set({ preview: false });
    await flush(500);
    expect(bodies()).toHaveLength(2);
  });

  it('says ok: false once for a layout that fell back, only when asked', async () => {
    const { bodies, result, api } = await mounted({ content: null });
    act(() => {
      result.current.reportFallback(layoutHash(1));
      result.current.reportFallback(layoutHash(1));
    });
    await flush(0);
    expect(bodies()).toEqual([expect.objectContaining({ ok: false, layoutHash: layoutHash(1), panels: [] })]);
    expect(api.violations).toEqual([]);
  });

  it('never retries a refused report and locks the page on access_required', async () => {
    const { bodies, queryClient } = await mounted({}, { layoutReportPost: () => errorResponse('access_required') });
    await flush(500);
    await flush(30_000);
    expect(bodies()).toHaveLength(1);
    expect(
      queryClient
        .getQueryCache()
        .findAll()
        .map((query) => query.state.data),
    ).toContainEqual({
      authenticated: false,
    });
  });
});
