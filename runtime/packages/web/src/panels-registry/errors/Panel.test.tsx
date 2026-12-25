// LH-10 (ADR 0124): the errors panel. Two instances with different config in one render, the address unchanged, in English and
// Vietnamese, and what it says while the figures are loading, failing or old.
import type { ActivityEvent } from '@mcs/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';

import { RECENT_ERRORS_CAP } from '../../pages/overview/RecentErrors.tsx';
import { createFakeApi } from '../../test/fake-api.ts';
import { iso, makeEvent, makeInstance, makeOverview, sessionId } from '../../test/fixtures/index.ts';
import { msg } from '../../test/msg.ts';
import { createTestHost, renderPanel } from '../../test/panel-host.tsx';
import { renderWithIntl, type RenderOptions } from '../../test/render.tsx';
import { scopedMsg } from '../../test/scoped-msg.ts';
import { definition } from './definition.ts';
import { messages } from './i18n.ts';
import Panel, { type ErrorsConfig } from './Panel.tsx';

const INSTANCE = makeInstance();

const ERRORS: ActivityEvent[] = [1, 2, 3, 4, 5, 6, 7].map((n) =>
  makeEvent({
    id: n,
    seq: n,
    key: `t:fixture-error-${String(n)}`,
    sessionId: sessionId(n),
    sessionLabel: `FIXTURE session ${String(n)}`,
    at: iso(-n * 30),
    type: 'tool.failure',
    category: 'error',
    severity: 'error',
    summary: `FIXTURE failure ${String(n)}`,
  }),
);

const overviewApi = () =>
  createFakeApi({ instance: () => INSTANCE, overview: () => makeOverview({ recentErrors: ERRORS }) });

function Address() {
  const { pathname, search } = useLocation();
  return <output aria-label="address">{`${pathname}${search}`}</output>;
}

function two(first: ErrorsConfig, second: ErrorsConfig, options: RenderOptions = {}) {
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
    { api: overviewApi(), ...options },
  );
}

const part = (name: string) => within(screen.getByRole('region', { name }));

describe('LH-10 the errors panel', () => {
  it('offers no more rows than the server sends', () => {
    const [limit] = definition.fields;
    expect(limit.max).toBe(RECENT_ERRORS_CAP);
  });

  it('keeps two instances with different config apart, on one request, and changes no address', async () => {
    const { api } = two({ limit: 2 }, { limit: 5 });
    await waitFor(() => {
      expect(screen.getAllByRole('list')).toHaveLength(2);
    });
    expect(part('first').getAllByRole('listitem')).toHaveLength(2);
    expect(part('second').getAllByRole('listitem')).toHaveLength(5);
    const [one, other] = screen.getAllByRole('heading', { level: 2, name: msg('overview.errors.title') });
    expect(one?.id).not.toBe(other?.id);
    expect(api.callsTo('overview')).toHaveLength(1);
    expect(screen.getByRole('status', { name: 'address' })).toHaveTextContent(/^\/$/);
    expect(api.violations).toEqual([]);
  });

  it('speaks Vietnamese, also while it loads', async () => {
    two({ limit: 2 }, { limit: 5 }, { locale: 'vi' });
    expect(screen.getAllByText(scopedMsg(messages, 'loading', undefined, 'vi'))).not.toHaveLength(0);
    expect(await screen.findAllByRole('heading', { name: msg('overview.errors.title', undefined, 'vi') })).toHaveLength(
      2,
    );
    expect(scopedMsg(messages, 'title', undefined, 'vi')).toBe(msg('overview.errors.title', undefined, 'vi'));
    expect(scopedMsg(messages, 'title')).toBe(msg('overview.errors.title'));
  });

  it('says that the figures could not be loaded, never that there are no errors', async () => {
    const api = createFakeApi({ instance: () => INSTANCE, overview: () => new Response('no', { status: 500 }) });
    renderPanel(Panel, { config: { limit: 5 }, api });
    expect(await screen.findByRole('button', { name: msg('common.retryNow') })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: scopedMsg(messages, 'title') })).toBeInTheDocument();
    expect(screen.queryByText(msg('overview.errors.empty'))).toBeNull();
  });

  it('reports a failed refresh to the frame and keeps the rows', async () => {
    const api = overviewApi();
    const { record, queryClient } = renderPanel(Panel, { config: { limit: 5 }, api });
    await screen.findByRole('list');
    await waitFor(() => {
      expect(record.statuses.at(-1)?.kind).toBe('ok');
    });
    api.handlers.overview = () => new Response('no', { status: 500 });
    await act(() => queryClient.refetchQueries());
    await waitFor(() => {
      expect(record.statuses.at(-1)).toMatchObject({ kind: 'error', lastGoodAt: expect.any(Number) as number });
    });
    expect(screen.getByRole('list')).toBeInTheDocument();
  });
});
