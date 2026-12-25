// LH-10 (ADR 0124): the activity panel. Two instances with different config in one render, the address unchanged, in English
// and Vietnamese, and what it tells its frame.
import type { ActivityEvent, StreamChange } from '@mcs/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StreamProvider } from '../../stream/StreamProvider.tsx';
import { createFakeApi } from '../../test/fake-api.ts';
import { createFakeEventSources } from '../../test/fake-event-source.ts';
import {
  FIXTURE_EPOCH,
  FIXTURE_INSTANCE_ID,
  iso,
  makeEvent,
  makeEventPage,
  makeInstance,
} from '../../test/fixtures/index.ts';
import { msg } from '../../test/msg.ts';
import { createTestHost, renderPanel } from '../../test/panel-host.tsx';
import { renderWithIntl, type RenderOptions } from '../../test/render.tsx';
import { scopedMsg } from '../../test/scoped-msg.ts';
import { messages } from './i18n.ts';
import Panel, { type ActivityConfig } from './Panel.tsx';

const INSTANCE = makeInstance();

const EVENTS: ActivityEvent[] = [5, 4, 3, 2, 1].map((n) =>
  makeEvent({
    id: n,
    seq: n,
    key: `t:fixture-record-${String(n)}`,
    at: iso(-600 + n),
    summary: `FIXTURE event ${String(n)}`,
    severity: n % 2 === 0 ? 'error' : 'info',
  }),
);

function eventsApi() {
  return createFakeApi({
    instance: () => INSTANCE,
    listEvents: (query) => {
      const severity = query.get('severity')?.split(',');
      return makeEventPage(EVENTS.filter((event) => severity === undefined || severity.includes(event.severity)));
    },
  });
}

function Address() {
  const { pathname, search } = useLocation();
  return <output aria-label="address">{`${pathname}${search}`}</output>;
}

function two(first: ActivityConfig, second: ActivityConfig, options: RenderOptions = {}) {
  return renderWithIntl(
    <>
      <section aria-label="first">
        <Panel instanceId="one" config={first} host={createTestHost({ instanceId: 'one' }).host} />
      </section>
      <section aria-label="second">
        <Panel instanceId="two" config={second} host={createTestHost({ instanceId: 'two' }).host} />
      </section>
      <Address />
    </>,
    { api: eventsApi(), ...options },
  );
}

const rowsOf = (name: string) =>
  within(screen.getByRole('region', { name }))
    .getAllByRole('listitem')
    .map((item) => /FIXTURE event \d/.exec(item.textContent)?.[0]);

const HELLO = {
  instanceId: FIXTURE_INSTANCE_ID,
  epoch: FIXTURE_EPOCH,
  headSeq: INSTANCE.headSeq,
  heartbeatMs: 15_000,
  serverTime: iso(0),
  runtimeVersion: INSTANCE.runtimeVersion,
  codeStamp: INSTANCE.codeStamp,
};

function appended(event: ActivityEvent): StreamChange {
  return {
    seq: INSTANCE.headSeq + 1,
    at: iso(0),
    instanceId: FIXTURE_INSTANCE_ID,
    kind: 'event',
    op: 'append',
    sessionId: event.sessionId,
    data: { items: [event], count: 1, truncated: false },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('LH-10 the activity panel', () => {
  it('keeps two instances with different config apart, draws no heading and changes no address', async () => {
    const { api } = two({ onlyErrors: false, limit: 3 }, { onlyErrors: true, limit: 10 });
    await waitFor(() => {
      expect(screen.getAllByRole('list')).toHaveLength(2);
    });
    expect(rowsOf('first')).toEqual(['FIXTURE event 5', 'FIXTURE event 4', 'FIXTURE event 3']);
    expect(rowsOf('second')).toEqual(['FIXTURE event 4', 'FIXTURE event 2']);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByRole('status', { name: 'address' })).toHaveTextContent(/^\/$/);
    expect(api.violations).toEqual([]);
  });

  it.each(['en', 'vi'] as const)(
    'says in %s that there are no errors, not that there is no activity, when the errors-only list is empty',
    async (locale) => {
      const api = createFakeApi({ instance: () => INSTANCE, listEvents: () => makeEventPage([]) });
      two({ onlyErrors: false, limit: 3 }, { onlyErrors: true, limit: 3 }, { api, locale });
      const region = (name: string) => within(screen.getByRole('region', { name }));
      const noActivity = msg('activity.emptyCompact', undefined, locale);
      const noErrors = scopedMsg(messages, 'noErrors', undefined, locale);
      expect(await region('second').findByText(noErrors)).toBeInTheDocument();
      expect(region('second').queryByText(noActivity)).toBeNull();
      expect(await region('first').findByText(noActivity)).toBeInTheDocument();
    },
  );

  it('speaks Vietnamese', async () => {
    two({ onlyErrors: false, limit: 3 }, { onlyErrors: true, limit: 3 }, { locale: 'vi' });
    await waitFor(() => {
      expect(screen.getAllByRole('list', { name: msg('activity.list.label', undefined, 'vi') })).toHaveLength(2);
    });
  });

  it('moves the age in its frame with the stream, which does not touch the loaded page', async () => {
    // only the clock is faked: the flush window of the stream and the waits of the test run on real timers
    vi.useFakeTimers({ toFake: ['Date'] });
    const loadedAt = Date.parse(iso(0));
    vi.setSystemTime(loadedAt);
    const sources = createFakeEventSources();
    const api = eventsApi();
    const { record } = renderPanel(Panel, {
      config: { onlyErrors: false, limit: 10 },
      api,
      wrap: (children) => (
        <StreamProvider esFactory={sources.factory} windowTarget={new EventTarget()}>
          {children}
        </StreamProvider>
      ),
    });
    act(() => {
      sources.last().open();
      sources.last().emit('hello', HELLO);
    });
    await screen.findByRole('list');
    await waitFor(() => {
      expect(record.statuses.at(-1)).toEqual({ kind: 'ok', asOf: loadedAt });
    });

    const later = loadedAt + 600_000;
    vi.setSystemTime(later);
    act(() => {
      sources
        .last()
        .emit('change', appended(makeEvent({ id: 6, seq: 6, key: 't:fixture-record-6', summary: 'FIXTURE event 6' })));
    });
    expect(await screen.findByText(/FIXTURE event 6/)).toBeInTheDocument();
    await waitFor(() => {
      expect(record.statuses.at(-1)).toEqual({ kind: 'ok', asOf: later });
    });
    expect(api.callsTo('listEvents')).toHaveLength(1);
  });

  it('tells its frame the age of the data and a failed refresh', async () => {
    const api = eventsApi();
    const { record, queryClient } = renderPanel(Panel, { config: { onlyErrors: false, limit: 10 }, api });
    await screen.findByRole('list');
    await waitFor(() => {
      expect(record.statuses.at(-1)?.kind).toBe('ok');
    });
    expect(api.callsTo('listEvents')).toHaveLength(1);
    api.handlers.listEvents = () => new Response('no', { status: 500 });
    await act(() => queryClient.refetchQueries());
    await waitFor(() => {
      expect(record.statuses.at(-1)).toMatchObject({ kind: 'error', lastGoodAt: expect.any(Number) as number });
    });
    expect(screen.getByRole('list')).toBeInTheDocument();
  });
});
