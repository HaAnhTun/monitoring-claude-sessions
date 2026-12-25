// LH-10 (ADR 0124): the monitor panel. Two instances with different config in one render, the address unchanged, in English
// and Vietnamese, and what it says while the list is loading, failing or old.
import { ACTIVE_STATES, LIFECYCLE_STATES, type LifecycleState, type SessionSummary } from '@mcs/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';

import { RUNNING_CAP } from '../../pages/overview/RunningSessions.tsx';
import { createFakeApi } from '../../test/fake-api.ts';
import { iso, makeInstance, makeSession, makeSessionPage, makeState, sessionId } from '../../test/fixtures/index.ts';
import { msg } from '../../test/msg.ts';
import { createTestHost, renderPanel } from '../../test/panel-host.tsx';
import { renderWithIntl, type RenderOptions } from '../../test/render.tsx';
import { scopedMsg } from '../../test/scoped-msg.ts';
import { definition } from './definition.ts';
import { messages } from './i18n.ts';
import Panel, { type MonitorConfig } from './Panel.tsx';

const INSTANCE = makeInstance();
const DEFAULTS: MonitorConfig = { states: [...ACTIVE_STATES], limit: RUNNING_CAP };

function row(n: number, state: LifecycleState): SessionSummary {
  return makeSession({
    id: sessionId(n),
    label: `FIXTURE session ${String(n)}`,
    lastActivityAt: iso(-n * 60),
    state: makeState(state),
  });
}

const ROWS = [
  row(1, 'working'),
  row(2, 'waiting_input'),
  row(3, 'completed'),
  row(4, 'waiting_tool'),
  row(5, 'waiting_input'),
];

/** `GET /sessions` with the `state` filter of the server. */
function sessionsApi(rows: SessionSummary[] = ROWS) {
  return createFakeApi({
    instance: () => INSTANCE,
    listSessions: (query) => {
      const states = query.get('state')?.split(',');
      return makeSessionPage(rows.filter((item) => states === undefined || states.includes(item.state.state)));
    },
  });
}

function Address() {
  const { pathname, search } = useLocation();
  return <output aria-label="address">{`${pathname}${search}`}</output>;
}

function two(first: MonitorConfig, second: MonitorConfig, options: RenderOptions = {}) {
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
    { api: sessionsApi(), ...options },
  );
}

const part = (name: string) => within(screen.getByRole('region', { name }));
const linksOfRows = (name: string) =>
  within(part(name).getByRole('table'))
    .getAllByRole('link')
    .map((link) => link.textContent);

describe('LH-10 the monitor panel', () => {
  it('has the defaults of the Overview section', () => {
    const [states, limit] = definition.fields;
    expect(states.default).toEqual([...ACTIVE_STATES]);
    expect(limit.default).toBe(RUNNING_CAP);
  });

  it('keeps two instances with different config apart and changes no address', async () => {
    const { api } = two({ states: [...ACTIVE_STATES], limit: 1 }, { states: ['waiting_input'], limit: 8 });
    await waitFor(() => {
      expect(screen.getAllByRole('table')).toHaveLength(2);
    });
    expect(linksOfRows('first')).toEqual(['FIXTURE session 1']);
    expect(linksOfRows('second')).toEqual(['FIXTURE session 2', 'FIXTURE session 5']);
    expect(part('first').getByRole('heading', { level: 2 })).toHaveTextContent(msg('overview.running.title'));
    expect(part('second').getByRole('heading', { level: 2 })).toHaveTextContent(scopedMsg(messages, 'otherTitle'));
    expect(part('second').getByRole('table', { name: scopedMsg(messages, 'otherCaption') })).toBeInTheDocument();
    expect(part('first').getByRole('link', { name: msg('overview.running.viewAll') })).toHaveAttribute(
      'href',
      '/sessions?state=active',
    );
    const [one, other] = screen.getAllByRole('heading', { level: 2 });
    expect(one?.id).not.toBe(other?.id);
    expect(screen.getByRole('status', { name: 'address' })).toHaveTextContent(/^\/$/);
    expect(api.violations).toEqual([]);
  });

  it('asks the query of the Overview once for the default states, and the server for any other choice', async () => {
    const same = two(DEFAULTS, { ...DEFAULTS, limit: 2 });
    await waitFor(() => {
      expect(screen.getAllByRole('table')).toHaveLength(2);
    });
    expect(same.api.callsTo('listSessions').map((call) => call.query.get('state'))).toEqual([null]);
    same.unmount();

    const other = two(DEFAULTS, { states: ['completed'], limit: 8 });
    await waitFor(() => {
      expect(screen.getAllByRole('table')).toHaveLength(2);
    });
    expect(
      other.api
        .callsTo('listSessions')
        .map((call) => call.query.get('state'))
        .sort(),
    ).toEqual(['completed', null]);
  });

  it('links to the list of the chosen states, in the order of the states', async () => {
    two(DEFAULTS, { states: ['waiting_input', 'running', 'working'], limit: 1 });
    const chosen = LIFECYCLE_STATES.filter((state) => ['waiting_input', 'running', 'working'].includes(state));
    expect(await part('second').findByRole('link', { name: scopedMsg(messages, 'otherViewAll') })).toHaveAttribute(
      'href',
      `/sessions?state=${chosen.join(',')}`,
    );
  });

  it('speaks Vietnamese', async () => {
    two(DEFAULTS, { states: ['failed'], limit: 8 }, { locale: 'vi' });
    expect(await part('second').findByText(scopedMsg(messages, 'otherEmpty', undefined, 'vi'))).toBeInTheDocument();
    expect(part('second').getByRole('heading', { level: 2 })).toHaveTextContent(
      scopedMsg(messages, 'otherTitle', undefined, 'vi'),
    );
    expect(part('first').getByRole('heading', { level: 2 })).toHaveTextContent(
      msg('overview.running.title', undefined, 'vi'),
    );
  });

  it('has the heading of the Overview section in its own catalogue too', () => {
    for (const locale of ['en', 'vi'] as const) {
      expect(scopedMsg(messages, 'title', undefined, locale)).toBe(msg('overview.running.title', undefined, locale));
    }
  });

  it('says that the list could not be loaded, never that nothing is running', async () => {
    const api = createFakeApi({
      instance: () => INSTANCE,
      listSessions: () => new Response('no', { status: 500 }),
    });
    renderPanel(Panel, { config: DEFAULTS, api });
    expect(await screen.findByRole('button', { name: msg('common.retryNow') })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: scopedMsg(messages, 'title') })).toBeInTheDocument();
    expect(screen.queryByText(msg('overview.running.empty'))).toBeNull();
  });

  it('reports a failed refresh to the frame and keeps the rows', async () => {
    const api = sessionsApi();
    const { record, queryClient } = renderPanel(Panel, { config: DEFAULTS, api });
    await screen.findByRole('table');
    await waitFor(() => {
      expect(record.statuses.at(-1)?.kind).toBe('ok');
    });
    api.handlers.listSessions = () => new Response('no', { status: 500 });
    await act(() => queryClient.refetchQueries());
    await waitFor(() => {
      expect(record.statuses.at(-1)).toMatchObject({ kind: 'error', lastGoodAt: expect.any(Number) as number });
    });
    expect(screen.getByRole('table')).toBeInTheDocument();
  });
});
