// DP-10 and DP-11 (ADR 0131, 0132): the data panel. Its three views and its states in English and Vietnamese, two instances
// with different config in one render, the keyboard, compact cards, axe, and strings of a source or of a config drawn as text.
import type { SessionSummary } from '@mcs/shared';
import {
  DataPanelConfigSchema,
  parsePanelDefinition,
  type DataPanelConfig,
  type ExampleDataPanel,
} from '@mcs/shared/layout';
import { QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { PanelHostContext } from '../../layout-host/host-context.ts';
import { AXE_TAGS } from '../../test/axe-rules.ts';
import { createFakeApi, errorResponse, type FakeApi, type FakeHandlers } from '../../test/fake-api.ts';
import {
  iso,
  makeInstance,
  makeSession,
  makeSessionPage,
  makeState,
  makeUsageReport,
  sessionId,
} from '../../test/fixtures/index.ts';
import { msg } from '../../test/msg.ts';
import { createTestHost, renderPanel } from '../../test/panel-host.tsx';
import { renderWithIntl } from '../../test/render.tsx';
import { scopedMsg } from '../../test/scoped-msg.ts';
import { definition } from './definition.ts';
import { messages } from './i18n.ts';
import Panel from './Panel.tsx';

const configOf = (raw: ExampleDataPanel['config']): DataPanelConfig => DataPanelConfigSchema.parse(raw);

// FIXTURE: invented data for tests
const TABLE = configOf({
  source: 'sessions',
  query: { limit: 20 },
  view: {
    kind: 'table',
    columns: [
      { field: 'label', render: 'text', title: { en: 'Session', vi: 'Session name' }, link: { session: 'id' } },
      { field: 'state.state', render: 'state', title: 'State' },
      { field: 'errorCount', render: 'number', title: 'Errors' },
      { field: 'lastActivityAt', render: 'relative-time', title: 'Last activity' },
    ],
  },
  empty: 'FIXTURE nothing here',
});
const LIST = configOf({
  source: 'sessions',
  view: {
    kind: 'list',
    primary: { field: 'label', render: 'text', link: { session: 'id' } },
    secondary: { field: 'projectLabel', render: 'text' },
    meta: { field: 'durationMs', render: 'duration' },
    badge: { field: 'state.state', render: 'state' },
  },
});
const STATS = configOf({
  source: 'usage',
  refreshSeconds: 60,
  view: {
    kind: 'stats',
    tiles: [
      { label: 'Tokens', value: { agg: 'value', field: 'totals.usage.total' }, render: 'tokens' },
      { label: 'Models', value: { agg: 'count' } },
    ],
  },
});

const sessions = (): SessionSummary[] => [
  makeSession({ id: sessionId(1), label: 'FIXTURE first', errorCount: 2, durationMs: 250 }),
  makeSession({ id: sessionId(2), label: 'FIXTURE second', state: makeState('waiting_input'), projectLabel: null }),
];

const INSTANCE = makeInstance();

function fakeApi(handlers: FakeHandlers = {}): FakeApi {
  return createFakeApi({
    instance: () => INSTANCE,
    listSessions: () => makeSessionPage(sessions()),
    analyticsUsage: () => makeUsageReport(),
    ...handlers,
  });
}

const provenance = (source: string, locale: 'en' | 'vi' = 'en'): string =>
  scopedMsg(messages, 'provenance', { source }, locale);

async function violations(container: Element): Promise<string[]> {
  const result = await axe.run(container, {
    runOnly: { type: 'tag', values: [...AXE_TAGS] },
    rules: { 'color-contrast': { enabled: false } },
  });
  return result.violations.map((found) => `${found.id}: ${String(found.nodes.length)}`);
}

describe('DP-10 the data panel definition', () => {
  it('is a data panel: its config is the spec of ADR 0131, not a list of fields', () => {
    const parsed = parsePanelDefinition(definition);
    expect(parsed.ok && parsed.definition).toMatchObject({ id: 'data', configKind: 'data', fields: [] });
  });
});

describe('DP-10 the views', () => {
  it('draws a table with a caption, column headers and the fixed first line', async () => {
    const { api } = renderPanel(Panel, { config: TABLE, api: fakeApi() });
    const table = await screen.findByRole('table');
    expect(table).toHaveAccessibleName(scopedMsg(messages, 'table.caption', { source: 'sessions', id: 'one' }));
    const headers = within(table).getAllByRole('columnheader');
    expect(headers.map((header) => header.textContent)).toEqual(['Session', 'State', 'Errors', 'Last activity']);
    expect(headers.every((header) => header.getAttribute('scope') === 'col')).toBe(true);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByRole('button', { name: 'FIXTURE first' })).toHaveAttribute(
      'title',
      scopedMsg(messages, 'link.openSession'),
    );
    expect(within(rows[0]!).getByText('2')).toHaveClass('is-num');
    expect(screen.getByText(provenance('sessions'))).toBeInTheDocument();
    expect(api.callsTo('listSessions').map((call) => call.query.toString())).toEqual(['limit=20']);
    expect(api.violations).toEqual([]);
  });

  it('draws a list, leaves out an empty slot and writes a short duration in milliseconds', async () => {
    renderPanel(Panel, { config: LIST, api: fakeApi() });
    const list = await screen.findByRole('list');
    expect(list).toHaveAccessibleName(scopedMsg(messages, 'list.caption', { source: 'sessions', id: 'one' }));
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('FIXTURE project');
    expect(items[0]).toHaveTextContent(scopedMsg(messages, 'value.ms', { value: '250' }));
    expect(items[1]).not.toHaveTextContent('FIXTURE project');
    expect(items[1]?.querySelector('[data-state="waiting_input"]')).not.toBeNull();
  });

  it('draws figures as terms and values, and says when a figure is a lower bound', async () => {
    const api = fakeApi({ analyticsUsage: () => makeUsageReport({ rowsTruncated: true }) });
    const view = renderPanel(Panel, { config: STATS, api });
    await screen.findByText('Models');
    const terms = [...view.container.querySelectorAll('dt')].map((term) => term.textContent);
    expect(terms).toEqual(['Tokens', 'Models']);
    const [tokens, models] = view.container.querySelectorAll('dd');
    expect(tokens).not.toHaveTextContent(scopedMsg(messages, 'stat.atLeast'));
    expect(models).toHaveTextContent(`${scopedMsg(messages, 'stat.atLeast')} 1`);
    expect(screen.getByText(scopedMsg(messages, 'truncated.stats'))).toBeInTheDocument();
  });

  it('says how many rows are shown when the server has more', async () => {
    const api = fakeApi({ listSessions: () => makeSessionPage(sessions(), { nextCursor: 'FIXTURE-next' }) });
    renderPanel(Panel, { config: TABLE, api });
    expect(await screen.findByText(scopedMsg(messages, 'truncated', { count: 2 }))).toBeInTheDocument();
  });

  it('becomes cards on a narrow panel: the first column names the card', async () => {
    const view = renderPanel(Panel, {
      config: TABLE,
      api: fakeApi(),
      host: { size: { width: 320, height: 240, compact: true } },
    });
    const list = await screen.findByRole('list');
    expect(screen.queryByRole('table')).toBeNull();
    const [first] = within(list).getAllByRole('listitem');
    expect(within(first!).getByRole('button', { name: 'FIXTURE first' })).toBeInTheDocument();
    const terms = [...first!.querySelectorAll('dt')].map((term) => term.textContent);
    expect(terms).toEqual(['State', 'Errors', 'Last activity']);
    expect(view.container.querySelector('a')).toBeNull();
  });

  // a list or figures taller than the panel scroll its body: the keyboard reaches them only through a region that takes focus
  it.each([
    ['list', LIST, {}, 'list.caption'],
    ['stats', STATS, {}, 'stats.caption'],
    ['table as cards', TABLE, { size: { width: 320, height: 240, compact: true } }, 'table.caption'],
  ] as const)('puts a %s in a region the keyboard can scroll', async (_name, config, host, caption) => {
    const user = userEvent.setup();
    renderPanel(Panel, { config, host, api: fakeApi() });
    const region = await screen.findByRole('region', {
      name: scopedMsg(messages, caption, { source: config.source, id: 'one' }),
    });
    expect(region).toHaveAttribute('tabindex', '0');
    await user.tab();
    expect(region).toHaveFocus();
  });

  it('keeps two instances with different config side by side, each with its own request', async () => {
    const api = fakeApi();
    const hosts = [createTestHost({ instanceId: 'one' }).host, createTestHost({ instanceId: 'two' }).host] as const;
    renderWithIntl(
      <>
        <section aria-label="first">
          <PanelHostContext value={hosts[0]}>
            <Panel instanceId="one" config={TABLE} host={hosts[0]} />
          </PanelHostContext>
        </section>
        <section aria-label="second">
          <PanelHostContext value={hosts[1]}>
            <Panel instanceId="two" config={STATS} host={hosts[1]} />
          </PanelHostContext>
        </section>
      </>,
      { api },
    );
    const first = within(screen.getByRole('region', { name: 'first' }));
    const second = within(screen.getByRole('region', { name: 'second' }));
    expect(await first.findByRole('table')).toBeInTheDocument();
    expect(await second.findByText('Models')).toBeInTheDocument();
    expect(first.getByText(provenance('sessions'))).toBeInTheDocument();
    expect(second.getByText(provenance('usage'))).toBeInTheDocument();
    expect(second.queryByRole('table')).toBeNull();
    expect(api.callsTo('listSessions')).toHaveLength(1);
    expect(api.callsTo('analyticsUsage')).toHaveLength(1);
  });

  it('opens a session with the keyboard, after the scrolling table took focus', async () => {
    const user = userEvent.setup();
    const { record } = renderPanel(Panel, { config: TABLE, api: fakeApi() });
    await screen.findByRole('table');
    await user.tab();
    expect(
      screen.getByRole('region', { name: scopedMsg(messages, 'table.caption', { source: 'sessions', id: 'one' }) }),
    ).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'FIXTURE first' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(record.sessions).toEqual([sessionId(1)]);
  });

  it('speaks Vietnamese, the titles of the config included', async () => {
    renderPanel(Panel, { config: TABLE, api: fakeApi(), locale: 'vi' });
    const table = await screen.findByRole('table');
    expect(table).toHaveAccessibleName(scopedMsg(messages, 'table.caption', { source: 'sessions', id: 'one' }, 'vi'));
    expect(within(table).getByRole('columnheader', { name: 'Session name' })).toBeInTheDocument();
    expect(screen.getByText(provenance('sessions', 'vi'))).toBeInTheDocument();
  });

  it.each(['en', 'vi'] as const)('has no axe violation in any view (%s)', async (locale) => {
    const compact = { size: { width: 320, height: 240, compact: true } };
    const cases = [
      { config: TABLE, host: {} },
      { config: TABLE, host: compact },
      { config: LIST, host: {} },
      { config: STATS, host: {} },
    ];
    for (const { config, host } of cases) {
      const view = renderPanel(Panel, { config, host, api: fakeApi(), locale });
      await waitFor(() => {
        expect(view.record.statuses.at(-1)?.kind).toBe('ok');
      });
      expect(await violations(view.container)).toEqual([]);
      view.unmount();
    }
  });

  it('draws with the classes of the design system, no inline style, anchor or script', async () => {
    const view = renderPanel(Panel, { config: TABLE, api: fakeApi() });
    const table = await screen.findByRole('table');
    expect(table).toHaveClass('data-table');
    expect(view.container.querySelectorAll('a, script, style, [style]')).toHaveLength(0);
  });
});

describe('DP-10 the states', () => {
  it('shows the shape of the view while the first answer is on its way', () => {
    const api = fakeApi({ listSessions: () => new Promise(() => undefined) });
    const { container, record } = renderPanel(Panel, { config: TABLE, api });
    expect(screen.getByText(scopedMsg(messages, 'loading'))).toBeInTheDocument();
    expect(container.querySelector('.skeleton--table')).not.toBeNull();
    expect(record.statuses.at(-1)).toEqual({ kind: 'loading' });
  });

  it.each([
    ['en', TABLE, 'FIXTURE nothing here'],
    ['en', LIST, scopedMsg(messages, 'empty')],
    ['vi', LIST, scopedMsg(messages, 'empty', undefined, 'vi')],
  ] as const)('says the empty text of the config, or its own (%s)', async (locale, config, text) => {
    renderPanel(Panel, { config, api: fakeApi({ listSessions: () => makeSessionPage([]) }), locale });
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('says that the first load failed, without the English of the server, and retries', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ listSessions: () => errorResponse('internal_error') });
    const { record } = renderPanel(Panel, { config: TABLE, api, locale: 'vi' });
    const retry = await screen.findByRole('button', { name: msg('common.retryNow', undefined, 'vi') });
    expect(record.statuses.at(-1)).toEqual({
      kind: 'error',
      message: { key: 'panels.status.loadFailed' },
      lastGoodAt: null,
    });
    expect(screen.queryByText(scopedMsg(messages, 'empty', undefined, 'vi'))).toBeNull();
    api.handlers.listSessions = () => makeSessionPage(sessions());
    await user.click(retry);
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });

  it('keeps the data when a refresh fails: stale while it retries, then an error with a retry', async () => {
    const api = fakeApi();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 30 } } });
    const { record } = renderPanel(Panel, { config: TABLE, api, queryClient });
    await screen.findByRole('table');
    api.handlers.listSessions = () => errorResponse('internal_error');
    await act(() => queryClient.refetchQueries());
    await waitFor(() => {
      expect(record.statuses.at(-1)).toMatchObject({ kind: 'error', lastGoodAt: expect.any(Number) as number });
    });
    expect(record.statuses.map((status) => status.kind)).toContain('stale');
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: msg('common.retryNow') })).toBeInTheDocument();
  });

  it('is unavailable when the monitor does not serve the source', async () => {
    const api = fakeApi({ listSessions: () => errorResponse('route_not_found') });
    renderPanel(Panel, { config: TABLE, api });
    expect(await screen.findByText(scopedMsg(messages, 'unavailable.route'))).toBeInTheDocument();
    expect(screen.getByText(scopedMsg(messages, 'unavailable.title'))).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it.each(['en', 'vi'] as const)('asks nothing for a query its source does not allow (%s)', async (locale) => {
    const api = fakeApi();
    const config = { ...TABLE, query: { session: sessionId(1) } };
    const view = renderPanel(Panel, { config, api, locale });
    expect(screen.getByText(scopedMsg(messages, 'unavailable.refused', undefined, locale))).toBeInTheDocument();
    expect(await violations(view.container)).toEqual([]);
    expect(api.callsTo('listSessions')).toEqual([]);
  });

  it('asks nothing while it is hidden', () => {
    const api = fakeApi();
    renderPanel(Panel, { config: TABLE, api, host: { visible: false } });
    expect(api.callsTo('listSessions')).toEqual([]);
  });
});

describe('DP-11 strings of a source and of a config are text', () => {
  // written as code points: the characters themselves would be invisible in this file
  const OVERRIDE = String.fromCodePoint(0x202e);
  const ZERO_WIDTH = String.fromCodePoint(0x200b);
  const MARKUP = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const hostile = `${MARKUP}${OVERRIDE}a${ZERO_WIDTH}b`;
  const shown = `${MARKUP}ab`;
  const evil = makeSessionPage([
    makeSession({ label: hostile, projectLabel: '<a href="javascript:x">link</a>', lastModel: hostile }),
  ]);
  // past the schema of the config, which refuses such a title: the view model cleans it again
  const titled: DataPanelConfig = {
    ...TABLE,
    view: {
      kind: 'table',
      columns: [
        { field: 'label', render: 'text', title: hostile, link: { session: 'id' } },
        { field: 'lastModel', render: 'badge', title: 'Model' },
      ],
    },
  };

  it.each([
    ['table', titled],
    ['list', LIST],
  ])('draws markup and hidden characters as characters in a %s', async (_name, config) => {
    const view = renderPanel(Panel, { config, api: fakeApi({ listSessions: () => evil }) });
    expect(await screen.findByRole('button', { name: shown })).toHaveTextContent(shown);
    expect(view.container.querySelectorAll('img, script, a, iframe')).toHaveLength(0);
    expect(view.container.textContent).not.toContain(OVERRIDE);
    expect(view.container.textContent).not.toContain(ZERO_WIDTH);
  });

  it('isolates the direction of a text of the source', async () => {
    renderPanel(Panel, { config: TABLE, api: fakeApi() });
    const button = await screen.findByRole('button', { name: 'FIXTURE first' });
    expect(button.querySelector('bdi')).not.toBeNull();
  });

  it('draws a time of the config render as a time element', async () => {
    const config = configOf({
      source: 'sessions',
      view: {
        kind: 'table',
        columns: [{ field: 'startedAt', render: 'time', title: 'Started' }],
      },
    });
    const view = renderPanel(Panel, { config, api: fakeApi() });
    await screen.findByRole('table');
    expect(view.container.querySelector('time')).toHaveAttribute('datetime', iso(-3600));
  });
});
