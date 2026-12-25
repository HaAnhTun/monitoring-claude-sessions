// LH-10 (ADR 0124): the tasks panel. Two instances with different config in one render, the address unchanged, in English and
// Vietnamese, its filters kept in the state of the instance, and no single-character key. It renders without a shortcut
// registry, so taking `/` would fail every test here.
import { BOARD_STATES, type BoardState } from '@mcs/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';

import { createPanelStateStore } from '../../layout-host/panel-state.ts';
import { createFakeApi } from '../../test/fake-api.ts';
import { makeInstance, makeWorkItem, makeWorkItemBoard } from '../../test/fixtures/index.ts';
import { msg } from '../../test/msg.ts';
import { createTestHost, renderPanel } from '../../test/panel-host.tsx';
import { renderWithIntl, type RenderOptions } from '../../test/render.tsx';
import { definition } from './definition.ts';
import { definitionText } from './i18n.ts';
import Panel, { type TasksConfig } from './Panel.tsx';

const INSTANCE = makeInstance();
const ALL: TasksConfig = { states: [...BOARD_STATES] };

const ITEMS = [
  makeWorkItem({ id: 1, key: 'backend', title: 'FIXTURE backend build', state: 'completed' }),
  makeWorkItem({ id: 2, key: 'review', title: 'FIXTURE release review', state: 'working' }),
  makeWorkItem({ id: 3, key: 'deploy', title: 'FIXTURE deploy to staging', state: 'failed' }),
  makeWorkItem({ id: 4, key: 'docs', title: 'FIXTURE write the docs', state: 'working' }),
];

const boardApi = () =>
  createFakeApi({ instance: () => INSTANCE, workItemBoard: () => makeWorkItemBoard({ items: ITEMS }) });

function Address() {
  const { pathname, search } = useLocation();
  return <output aria-label="address">{`${pathname}${search}`}</output>;
}

function two(first: TasksConfig, second: TasksConfig, options: RenderOptions = {}) {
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
    { api: boardApi(), ...options },
  );
}

const part = (name: string) => within(screen.getByRole('region', { name }));
const columnsOf = (name: string): (string | null)[] =>
  [...screen.getByRole('region', { name }).querySelectorAll('.board__col')].map((column) =>
    column.getAttribute('data-state'),
  );
const cardsOf = (name: string): number => part(name).queryAllByRole('article').length;
const loaded = () =>
  waitFor(() => {
    expect(screen.getAllByRole('article').length).toBeGreaterThan(0);
  });

describe('LH-10 the tasks panel', () => {
  it('offers every column of the board, all shown by default, under the words of the board', () => {
    const [states] = definition.fields;
    expect(states.default).toEqual([...BOARD_STATES]);
    expect(states.options.map((option) => option.value)).toEqual([...BOARD_STATES]);
    const words = {
      working: 'state.working.label',
      waiting: 'state.board.waiting',
      completed: 'state.completed.label',
      failed: 'state.failed.label',
      stale: 'tasks.column.stale',
      unknown: 'state.unknown.label',
    } as const satisfies Record<BoardState, string>;
    for (const state of BOARD_STATES) {
      expect(definitionText[state]).toEqual({ en: msg(words[state]), vi: msg(words[state], undefined, 'vi') });
    }
  });

  it('keeps two instances with different columns apart, on one request, and changes no address', async () => {
    const { api, container } = two({ states: ['failed', 'working'] }, ALL);
    await loaded();
    expect(columnsOf('first')).toEqual(['working', 'failed']);
    expect(columnsOf('second')).toEqual([...BOARD_STATES]);
    expect(cardsOf('first')).toBe(3);
    expect(cardsOf('second')).toBe(4);
    expect(api.callsTo('workItemBoard')).toHaveLength(1);
    const ids = [...container.querySelectorAll('[id]')].map((element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(screen.getByRole('status', { name: 'address' })).toHaveTextContent(/^\/$/);
    expect(api.violations).toEqual([]);
  });

  it('filters one instance by text without touching the other or the address', async () => {
    const user = userEvent.setup();
    two(ALL, ALL);
    await loaded();
    await user.type(part('second').getByRole('textbox', { name: msg('tasks.filter.search') }), 'staging');
    await waitFor(() => {
      expect(cardsOf('second')).toBe(1);
    });
    expect(cardsOf('first')).toBe(4);
    expect(screen.getByRole('status', { name: 'address' })).toHaveTextContent(/^\/$/);
    await user.click(part('second').getByRole('button', { name: msg('filters.clearCount', { count: 1 }) }));
    await waitFor(() => {
      expect(cardsOf('second')).toBe(4);
    });
  });

  it('offers only its own columns as a state filter', async () => {
    const user = userEvent.setup();
    renderPanel(Panel, { config: { states: ['working', 'failed'] }, api: boardApi() });
    await loaded();
    await user.click(screen.getByRole('button', { name: msg('tasks.filter.state') }));
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    await user.click(screen.getByRole('checkbox', { name: msg('state.failed.label') }));
    expect(screen.getAllByRole('article')).toHaveLength(1);
  });

  it('keeps its filters in the state of the instance, and drops a state whose column is gone', async () => {
    const state = createPanelStateStore();
    state.write('one', 'q', 'release');
    state.write('one', 'state', ['completed']);
    renderPanel(Panel, { config: { states: ['working'] }, api: boardApi(), host: { state } });
    await loaded();
    expect(screen.getByRole('textbox', { name: msg('tasks.filter.search') })).toHaveValue('release');
    expect(screen.getAllByRole('article')).toHaveLength(1);
  });

  it('shows empty columns, not a filter message, when no task is in its columns', async () => {
    const api = boardApi();
    const { container } = renderPanel(Panel, { config: { states: ['stale', 'unknown'] }, api });
    await waitFor(() => {
      expect(screen.getByRole('group', { name: msg('tasks.board') })).toBeInTheDocument();
    });
    expect(container.querySelectorAll('.board__col')).toHaveLength(2);
    expect(screen.queryByText(msg('tasks.filtered.title'))).toBeNull();
  });

  it('shows the whole board when no column is chosen', async () => {
    const { container } = renderPanel(Panel, { config: { states: [] }, api: boardApi() });
    await loaded();
    expect(container.querySelectorAll('.board__col')).toHaveLength(BOARD_STATES.length);
  });

  // the frame names the panel with its heading, so the board sits one level under it
  it.each([
    [2, 3, 4],
    [1, 2, 3],
  ] as const)(
    'under a title of level %i draws columns of level %i and cards of level %i',
    async (title, column, card) => {
      renderPanel(Panel, { config: ALL, api: boardApi(), host: { headingLevel: title } });
      await loaded();
      expect(screen.getAllByRole('heading', { level: column })).toHaveLength(BOARD_STATES.length);
      expect(screen.getAllByRole('heading', { level: card })).toHaveLength(ITEMS.length);
      expect(screen.queryAllByRole('heading', { level: title })).toEqual([]);
    },
  );

  it('speaks Vietnamese', async () => {
    two(ALL, ALL, { locale: 'vi' });
    await loaded();
    expect(screen.getAllByRole('group', { name: msg('tasks.board', undefined, 'vi') })).toHaveLength(2);
    expect(screen.getAllByRole('search', { name: msg('tasks.filter.label', undefined, 'vi') })).toHaveLength(2);
  });

  it('reports the age of the data, and a failed refresh with the board kept', async () => {
    const api = boardApi();
    const { record, queryClient } = renderPanel(Panel, { config: ALL, api });
    await loaded();
    await waitFor(() => {
      expect(record.statuses.at(-1)?.kind).toBe('ok');
    });
    api.handlers.workItemBoard = () => new Response('no', { status: 500 });
    await act(() => queryClient.refetchQueries());
    await waitFor(() => {
      expect(record.statuses.at(-1)).toMatchObject({ kind: 'error', lastGoodAt: expect.any(Number) as number });
    });
    expect(screen.getAllByRole('article')).toHaveLength(4);
  });
});
