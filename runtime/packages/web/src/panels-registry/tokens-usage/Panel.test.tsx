// LH-10 (ADR 0124): the token usage panel. Two instances with different config in one render, the address unchanged, in English
// and Vietnamese, the query it asks, and what it says while the series is loading, failing or switched off.
import { toQuery, type InstanceInfo } from '@mcs/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';

import { toAnalyticsSeriesFilter } from '../../data/endpoints.ts';
import { analyticsSpec, parseUrlState } from '../../lib/url-state.ts';
import { createFakeApi } from '../../test/fake-api.ts';
import { makeInstance, makeSeriesPoint, makeUsageSeries } from '../../test/fixtures/index.ts';
import { msg } from '../../test/msg.ts';
import { createTestHost, renderPanel } from '../../test/panel-host.tsx';
import { renderWithIntl, type RenderOptions } from '../../test/render.tsx';
import { scopedMsg } from '../../test/scoped-msg.ts';
import { definition } from './definition.ts';
import { messages } from './i18n.ts';
import Panel, { type TokensUsageConfig } from './Panel.tsx';

const INSTANCE = makeInstance();
const NO_TREND = makeInstance({ features: { ...INSTANCE.features, usageTrend: false } });

function usageApi(instance: InstanceInfo = INSTANCE) {
  return createFakeApi({
    instance: () => instance,
    analyticsSeries: (query) =>
      makeUsageSeries({ bucket: query.get('bucket') === 'hour' ? 'hour' : 'day', points: [makeSeriesPoint()] }),
  });
}

function Address() {
  const { pathname, search } = useLocation();
  return <output aria-label="address">{`${pathname}${search}`}</output>;
}

function two(first: TokensUsageConfig, second: TokensUsageConfig, options: RenderOptions = {}) {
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
    { api: usageApi(), ...options },
  );
}

const part = (name: string) => within(screen.getByRole('region', { name }));
const headings = () => screen.queryAllByRole('heading', { level: 2, name: msg('analytics.trend.title') });

/** The query of the Analytics page for the same range and bucket, as the sorted pairs of an address. */
function expected(range: TokensUsageConfig['range'], bucket: 'hour' | 'day'): [string, string][] {
  const defaults = parseUrlState(analyticsSpec, new URLSearchParams()).value;
  const query = toQuery({
    ...toAnalyticsSeriesFilter({ ...defaults, range: { kind: 'preset', preset: range }, bucket }),
    tzOffsetMinutes: -new Date().getTimezoneOffset() || 0,
  });
  return sorted(new URLSearchParams(query));
}

const sorted = (query: URLSearchParams): [string, string][] => [...query].sort(([a], [b]) => (a < b ? -1 : 1));

describe('LH-10 the token usage panel', () => {
  it('has one setting, the range, with the last day as its default', () => {
    expect(definition.fields).toHaveLength(1);
    expect(definition.fields[0]).toMatchObject({ key: 'range', type: 'range', default: '24h' });
  });

  it('asks the series of each range, by hour for one day and by day for longer, and changes no address', async () => {
    const { api } = two({ range: '24h' }, { range: '30d' });
    await waitFor(() => {
      expect(headings()).toHaveLength(2);
      expect(screen.getAllByRole('figure')).toHaveLength(8);
    });
    expect(api.callsTo('analyticsSeries').map((call) => sorted(call.query))).toEqual([
      expected('24h', 'hour'),
      expected('30d', 'day'),
    ]);
    const [one, other] = headings();
    expect(one?.id).not.toBe(other?.id);
    expect(screen.getByRole('status', { name: 'address' })).toHaveTextContent(/^\/$/);
    expect(api.violations).toEqual([]);
  });

  it('keeps the table switch of one instance apart from the other', async () => {
    two({ range: '7d' }, { range: '7d' });
    await waitFor(() => {
      expect(screen.getAllByRole('figure')).toHaveLength(8);
    });
    await act(async () => {
      part('first')
        .getByRole('button', { name: msg('analytics.trend.showTable') })
        .click();
      await Promise.resolve();
    });
    expect(part('first').getByRole('table')).toBeInTheDocument();
    expect(part('second').queryByRole('table')).toBeNull();
    expect(part('second').getAllByRole('figure')).toHaveLength(4);
  });

  it('speaks Vietnamese, also while it loads', async () => {
    two({ range: '24h' }, { range: '7d' }, { locale: 'vi' });
    expect(
      screen.getAllByRole('heading', { level: 2, name: scopedMsg(messages, 'title', undefined, 'vi') }),
    ).toHaveLength(2);
    await waitFor(() => {
      expect(screen.getAllByRole('figure')).toHaveLength(8);
    });
    expect(scopedMsg(messages, 'title', undefined, 'vi')).toBe(msg('analytics.trend.title', undefined, 'vi'));
    expect(scopedMsg(messages, 'title')).toBe(msg('analytics.trend.title'));
  });

  it('says that the trend is switched off and asks for no series', () => {
    const api = usageApi(NO_TREND);
    renderPanel(Panel, { config: { range: '24h' }, api, instance: NO_TREND });
    expect(screen.getByRole('heading', { level: 2, name: scopedMsg(messages, 'title') })).toBeInTheDocument();
    expect(screen.getByText(scopedMsg(messages, 'off'))).toBeInTheDocument();
    expect(api.callsTo('analyticsSeries')).toEqual([]);
  });

  it('keeps its heading when the series cannot be loaded and offers a retry', async () => {
    const api = createFakeApi({
      instance: () => INSTANCE,
      analyticsSeries: () => new Response('no', { status: 500 }),
    });
    renderPanel(Panel, { config: { range: '24h' }, api });
    expect(await screen.findByRole('button', { name: msg('common.retryNow') })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: scopedMsg(messages, 'title') })).toBeInTheDocument();
  });

  it('reports the age of the data, and a failed refresh with the chart kept', async () => {
    const api = usageApi();
    const { record, queryClient } = renderPanel(Panel, { config: { range: '24h' }, api });
    await screen.findAllByRole('figure');
    await waitFor(() => {
      expect(record.statuses.at(-1)?.kind).toBe('ok');
    });
    api.handlers.analyticsSeries = () => new Response('no', { status: 500 });
    await act(() => queryClient.refetchQueries());
    await waitFor(() => {
      expect(record.statuses.at(-1)).toMatchObject({ kind: 'error', lastGoodAt: expect.any(Number) as number });
    });
    expect(screen.getAllByRole('figure')).toHaveLength(4);
  });
});
