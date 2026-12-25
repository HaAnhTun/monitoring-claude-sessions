import {
  DATA_SOURCES,
  DataPanelConfigSchema,
  EXAMPLE_DATA_PANELS,
  isSafeText,
  type DataPanelConfig,
  type DataSourceId,
} from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import * as fixtures from '../../test/fixtures/index.ts';
import { buildViewModel, type ViewModel } from './view-model.ts';

// The schema checks the shape and the query only, so a test can also hand the model a field the validator would refuse.
const config = (value: unknown): DataPanelConfig => DataPanelConfigSchema.parse(value);

const table = (source: DataSourceId, columns: unknown[], extra: Record<string, unknown> = {}): DataPanelConfig =>
  config({ source, view: { kind: 'table', columns }, ...extra });

const column = (field: string, render: string, extra: Record<string, unknown> = {}) => ({
  field,
  render,
  title: field,
  ...extra,
});

function tableOf(model: ViewModel) {
  if (model.kind !== 'table') throw new Error(`a table was expected, got ${model.kind}`);
  return model;
}

function statsOf(model: ViewModel) {
  if (model.kind !== 'stats') throw new Error(`stats were expected, got ${model.kind}`);
  return model;
}

const SID = fixtures.sessionId(1);
const page = (items: unknown[], extra: Record<string, unknown> = {}) => ({ items, nextCursor: null, ...extra });
const cellsOf = (model: ViewModel) => tableOf(model).rows.map((row) => row.cells);

/** Every string the model would put on the screen or use as a React key. */
function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value !== 'object' || value === null) return [];
  return Object.values(value).flatMap(stringsOf);
}

describe('buildViewModel: table', () => {
  const panel = table(
    'agents',
    [
      column('label', 'text', { link: { session: 'sessionId' }, title: { en: 'Agent', vi: 'Tac tu' } }),
      column('kind', 'badge'),
      column('state.state', 'state'),
      column('lastActivityAt', 'relative-time'),
      column('startedAt', 'time'),
      column('usage.total', 'tokens'),
      column('workflow.name', 'text'),
    ],
    { empty: { en: 'No agent', vi: 'Khong co' } },
  );
  const agent = fixtures.makeAgent();

  it('DP-07 coerces each cell by its render, reads nested fields and draws an absent value as none', () => {
    const model = tableOf(buildViewModel(panel, page([agent]), 'en'));
    expect(model.columns).toEqual([
      'Agent',
      'kind',
      'state.state',
      'lastActivityAt',
      'startedAt',
      'usage.total',
      'workflow.name',
    ]);
    expect(model.rows).toEqual([
      {
        key: `k:${agent.id}`,
        cells: [
          { kind: 'text', text: agent.label, session: agent.sessionId },
          { kind: 'badge', text: 'subagent' },
          { kind: 'state', state: 'working' },
          { kind: 'rel', iso: agent.lastActivityAt },
          { kind: 'time', iso: agent.startedAt },
          { kind: 'tok', value: agent.usage.total },
          { kind: 'none' },
        ],
      },
    ]);
    expect(model).toMatchObject({ empty: false, truncated: false, emptyText: 'No agent' });
  });

  it('DP-07 takes the titles and the empty text in the language of the page', () => {
    const model = tableOf(buildViewModel(panel, page([]), 'vi'));
    expect(model.columns[0]).toBe('Tac tu');
    expect(model).toMatchObject({ empty: true, emptyText: 'Khong co', rows: [] });
  });

  it.each([8, 20])('DP-07 reads a time whole, whatever the length of the cell (maxChars %i)', (maxChars) => {
    const times = table('agents', [
      column('startedAt', 'time', { maxChars }),
      column('lastActivityAt', 'relative-time', { maxChars }),
    ]);
    expect(cellsOf(buildViewModel(times, page([agent]), 'en'))).toEqual([
      [
        { kind: 'time', iso: agent.startedAt },
        { kind: 'rel', iso: agent.lastActivityAt },
      ],
    ]);
  });

  it('DP-07 draws a value of the wrong type as none', () => {
    const wrong = {
      id: 'x',
      sessionId: SID,
      label: { nested: true },
      kind: ['a'],
      state: { state: 'asleep' },
      lastActivityAt: 'yesterday',
      startedAt: 12,
      usage: { total: '12' },
      workflow: null,
    };
    expect(cellsOf(buildViewModel(panel, page([wrong]), 'en'))).toEqual([Array(7).fill({ kind: 'none' })]);
    const numbers = table('agents', [column('usage.total', 'number'), column('depth', 'number')]);
    const odd = { id: 'y', usage: { total: Number.NaN }, depth: Number.POSITIVE_INFINITY };
    expect(cellsOf(buildViewModel(numbers, page([odd]), 'en'))).toEqual([[{ kind: 'none' }, { kind: 'none' }]]);
  });

  it('DP-07 keeps the other renders: numbers, durations, bytes, percent, flags and numeric ids', () => {
    const tools = table('tools', [
      column('calls', 'number'),
      column('failurePct', 'percent'),
      column('medianDurationMs', 'duration'),
    ]);
    const items = [{ toolName: 'T', calls: 4, failurePct: 25, medianDurationMs: 120 }];
    expect(cellsOf(buildViewModel(tools, { items }, 'en'))).toEqual([
      [
        { kind: 'num', value: 4 },
        { kind: 'pct', value: 25 },
        { kind: 'dur', value: 120 },
      ],
    ]);
    const alerts = table('alerts', [column('id', 'text')]);
    expect(cellsOf(buildViewModel(alerts, page([{ id: 7 }]), 'en'))).toEqual([[{ kind: 'text', text: '7' }]]);
    const sessions = table('sessions', [column('pinned', 'badge'), column('durationMs', 'duration')]);
    const rows = page([{ id: SID, pinned: false, durationMs: 0 }]);
    expect(cellsOf(buildViewModel(sessions, rows, 'en'))).toEqual([
      [
        { kind: 'flag', value: false },
        { kind: 'dur', value: 0 },
      ],
    ]);
  });

  it('DP-07 reads nothing the source table does not list, and no inherited property', () => {
    const forged = table('sessions', [
      column('projectId', 'text'),
      column('sources.hooks', 'badge'),
      column('constructor', 'text'),
    ]);
    const rows = page([fixtures.makeSession()]);
    expect(cellsOf(buildViewModel(forged, rows, 'en'))).toEqual([Array(3).fill({ kind: 'none' })]);
    const inherited: unknown = Object.create({ label: 'from the prototype' });
    const label = table('sessions', [column('label', 'text')]);
    expect(cellsOf(buildViewModel(label, page([inherited]), 'en'))).toEqual([[{ kind: 'none' }]]);
  });

  it('DP-07 links only through a session id field, and only to a session id', () => {
    const linked = (field: string) => table('agents', [column('label', 'text', { link: { session: field } })]);
    const rows = page([
      { id: 'a', label: 'ok', sessionId: SID },
      { id: 'b', label: 'bad', sessionId: 'https://example.test/x' },
    ]);
    expect(cellsOf(buildViewModel(linked('sessionId'), rows, 'en'))).toEqual([
      [{ kind: 'text', text: 'ok', session: SID }],
      [{ kind: 'text', text: 'bad' }],
    ]);
    // `id` is the agent id here, not a session
    const other = page([{ id: SID, label: 'x' }]);
    expect(cellsOf(buildViewModel(linked('id'), other, 'en'))).toEqual([[{ kind: 'text', text: 'x' }]]);
  });

  it('DP-07 cleans every cell, key, title and text, and cuts a cell at its length', () => {
    const hostile = 'a‮b​c\nd<img src=x onerror=alert(1)>\u0000';
    const panelOf = table(
      'sessions',
      [column('label', 'text', { maxChars: 8 }), column('projectLabel', 'text'), column('lastModel', 'badge')],
      { empty: 'x'.repeat(300) },
    );
    const rows = page([{ id: hostile, label: hostile, projectLabel: 'p'.repeat(500), lastModel: hostile }]);
    const model = tableOf(buildViewModel(panelOf, rows, 'en'));
    for (const text of stringsOf(model)) expect(isSafeText(text), JSON.stringify(text)).toBe(true);
    const [first] = model.rows;
    expect(first?.cells[0]).toEqual({ kind: 'text', text: 'abc d...' });
    // the default length, then markup stays text
    expect(first?.cells[1]).toEqual({ kind: 'text', text: `${'p'.repeat(77)}...` });
    expect(first?.cells[2]).toMatchObject({ kind: 'badge', text: 'abc d<img src=x onerror=alert(1)>' });
    expect(model.emptyText).toHaveLength(300);
    // a value that cleaning empties is no value
    const blank = page([{ id: 'z', label: '​‮' }]);
    expect(cellsOf(buildViewModel(panelOf, blank, 'en'))[0]?.[0]).toEqual({ kind: 'none' });
  });

  it('DP-07 gives every row its own key when the row key is missing, repeated or no scalar', () => {
    const panelOf = table('sessions', [column('label', 'text')]);
    const rows = page([{ id: 'a' }, {}, { id: 'a' }, { id: { x: 1 } }, null, 'row', { id: 'i:1' }, { id: 1 }]);
    const keys = tableOf(buildViewModel(panelOf, rows, 'en')).rows.map((row) => row.key);
    expect(keys).toEqual(['k:a', 'i:1', 'i:2', 'i:3', 'i:4', 'i:5', 'k:i:1', 'k:1']);
  });

  it('DP-07 takes the row key the view names, when the source lists the field', () => {
    const byLabel = config({
      source: 'sessions',
      view: { kind: 'table', rowKey: 'label', columns: [column('label', 'text')] },
    });
    const rows = page([{ id: 'a', label: 'one' }]);
    expect(tableOf(buildViewModel(byLabel, rows, 'en')).rows[0]?.key).toBe('k:one');
    const byOther = config({
      source: 'sessions',
      view: { kind: 'table', rowKey: 'projectId', columns: [column('label', 'text')] },
    });
    expect(tableOf(buildViewModel(byOther, page([{ projectId: 'p' }]), 'en')).rows[0]?.key).toBe('i:0');
  });

  it('DP-07 caps the rows at the most the source shows and says that there are more', () => {
    const { maxRows } = DATA_SOURCES.alerts.collection ?? { maxRows: 0 };
    const panelOf = table('alerts', [column('title', 'text')]);
    const items = Array.from({ length: maxRows + 3 }, (_, i) => ({ id: i + 1, title: `t${String(i)}` }));
    const model = tableOf(buildViewModel(panelOf, page(items), 'en'));
    expect(model.rows).toHaveLength(maxRows);
    expect(model.truncated).toBe(true);
    expect(tableOf(buildViewModel(panelOf, page(items.slice(0, maxRows)), 'en')).truncated).toBe(false);
  });

  it('DP-07 says there are more rows for a next cursor and for the flags of the board, the report and the scan', () => {
    const panelOf = table('sessions', [column('label', 'text')]);
    const truncated = (extra: Record<string, unknown>) =>
      tableOf(buildViewModel(panelOf, page([{ id: 'a' }], extra), 'en')).truncated;
    expect(truncated({})).toBe(false);
    expect(truncated({ nextCursor: 'c1' })).toBe(true);
    expect(truncated({ truncated: true })).toBe(true);
    expect(truncated({ rowsTruncated: true })).toBe(true);
    expect(truncated({ scanCapped: true })).toBe(true);
    expect(truncated({ truncated: false, rowsTruncated: false, scanCapped: false })).toBe(false);
  });

  it('DP-07 draws an answer of another shape as no rows', () => {
    const panelOf = table('sessions', [column('label', 'text')]);
    for (const data of [undefined, null, {}, { items: 'x' }, []]) {
      expect(tableOf(buildViewModel(panelOf, data, 'en'))).toMatchObject({ rows: [], empty: true, truncated: false });
    }
  });
});

describe('buildViewModel: list and stats', () => {
  it('DP-07 fills the slots of a list and leaves an unused one null', () => {
    const panel = config({
      source: 'events',
      view: {
        kind: 'list',
        primary: { field: 'summary', render: 'text' },
        meta: { field: 'at', render: 'relative-time' },
        badge: { field: 'toolName', render: 'badge' },
      },
    });
    const event = fixtures.makeEvent({ toolName: null });
    const model = buildViewModel(panel, fixtures.makeEventPage([event]), 'en');
    expect(model).toEqual({
      kind: 'list',
      empty: false,
      emptyText: null,
      truncated: false,
      rows: [
        {
          key: `k:${String(event.id)}`,
          primary: { kind: 'text', text: event.summary },
          secondary: null,
          meta: { kind: 'rel', iso: event.at },
          badge: { kind: 'none' },
        },
      ],
    });
  });

  it('DP-07 counts with where and marks a lower bound when the page has a next cursor', () => {
    const panel = config({
      source: 'sessions',
      view: {
        kind: 'stats',
        tiles: [
          { label: 'All', value: { agg: 'count' } },
          { label: 'Errors', value: { agg: 'sum', field: 'errorCount' } },
          { label: 'Waiting', value: { agg: 'count' }, where: { field: 'state.state', equals: 'waiting_input' } },
          { label: 'Longest', value: { agg: 'max', field: 'durationMs' } },
          { label: 'Shortest', value: { agg: 'min', field: 'durationMs' } },
          { label: 'Latest', value: { agg: 'first', field: 'label' } },
        ],
      },
    });
    const rows = [
      fixtures.makeSession({ errorCount: 2, durationMs: 10 }),
      fixtures.makeSession({ id: fixtures.sessionId(2), state: fixtures.makeState('waiting_input'), errorCount: 1 }),
    ];
    const whole = statsOf(buildViewModel(panel, fixtures.makeSessionPage(rows), 'en'));
    expect(whole.tiles).toEqual([
      { label: 'All', cell: { kind: 'num', value: 2 }, atLeast: false },
      { label: 'Errors', cell: { kind: 'num', value: 3 }, atLeast: false },
      { label: 'Waiting', cell: { kind: 'num', value: 1 }, atLeast: false },
      { label: 'Longest', cell: { kind: 'dur', value: 3_570_000 }, atLeast: false },
      { label: 'Shortest', cell: { kind: 'dur', value: 10 }, atLeast: false },
      { label: 'Latest', cell: { kind: 'text', text: rows[0]?.label }, atLeast: false },
    ]);
    expect(whole).toMatchObject({ truncated: false, empty: false });
    const part = statsOf(buildViewModel(panel, fixtures.makeSessionPage(rows, { nextCursor: 'c1' }), 'en'));
    expect(part.truncated).toBe(true);
    expect(part.tiles.map((tile) => tile.atLeast)).toEqual([true, true, true, true, false, false]);
  });

  it('DP-07 counts every row that was fetched, not only the rows a table would show', () => {
    const panel = config({
      source: 'usage-series',
      view: { kind: 'stats', tiles: [{ label: 'Input', value: { agg: 'sum', field: 'input' } }] },
    });
    const max = DATA_SOURCES['usage-series'].collection?.maxRows ?? 0;
    const points = Array.from({ length: max + 5 }, () => ({ input: 1 }));
    const model = statsOf(buildViewModel(panel, { points }, 'en'));
    expect(model.tiles[0]).toEqual({ label: 'Input', cell: { kind: 'tok', value: max + 5 }, atLeast: false });
    expect(model.truncated).toBe(false);
  });

  it('DP-07 reads values of the response, the render given or the one of the kind, and nothing unlisted', () => {
    const panel = config({
      source: 'health',
      view: {
        kind: 'stats',
        tiles: [
          { label: 'Status', value: { agg: 'value', field: 'status' } },
          { label: 'Memory', value: { agg: 'value', field: 'runtime.rssBytes' } },
          { label: 'Uptime', value: { agg: 'value', field: 'runtime.uptimeMs' } },
          { label: 'Database', value: { agg: 'value', field: 'db.ok' } },
          { label: 'Checked', value: { agg: 'value', field: 'checkedAt' }, render: 'time' },
          { label: 'Process', value: { agg: 'value', field: 'runtime.pid' } },
          { label: 'Rows', value: { agg: 'count' } },
        ],
      },
    });
    const health = fixtures.makeHealth('ok');
    const model = statsOf(buildViewModel(panel, health, 'en'));
    expect(model.tiles.map((tile) => tile.cell)).toEqual([
      { kind: 'badge', text: 'ok' },
      { kind: 'bytes', value: health.runtime.rssBytes },
      { kind: 'dur', value: health.runtime.uptimeMs },
      { kind: 'flag', value: true },
      { kind: 'time', iso: health.checkedAt },
      { kind: 'none' },
      // a source with no rows has nothing to count
      { kind: 'none' },
    ]);
  });

  it('DP-07 says nothing about more rows when every figure is a value of the response', () => {
    const tiles = [{ label: 'Sessions', value: { agg: 'value', field: 'totals.sessions' } }];
    const report = fixtures.makeUsageReport({ rowsTruncated: true });
    const values = config({ source: 'usage', view: { kind: 'stats', tiles } });
    expect(buildViewModel(values, report, 'en').truncated).toBe(false);
    const counted = [...tiles, { label: 'Models', value: { agg: 'count' } }];
    const both = config({ source: 'usage', view: { kind: 'stats', tiles: counted } });
    expect(buildViewModel(both, report, 'en').truncated).toBe(true);
  });

  it('DP-07 aggregates and filters over listed fields only', () => {
    const panel = config({
      source: 'sessions',
      view: {
        kind: 'stats',
        tiles: [
          { label: 'Sum', value: { agg: 'sum', field: 'seq' } },
          { label: 'Where', value: { agg: 'count' }, where: { field: 'projectId', equals: 'fixture-project' } },
        ],
      },
    });
    const model = statsOf(buildViewModel(panel, fixtures.makeSessionPage([fixtures.makeSession()]), 'en'));
    expect(model.tiles.map((tile) => tile.cell)).toEqual([{ kind: 'none' }, { kind: 'none' }]);
  });
});

describe('buildViewModel: the example panels', () => {
  const answers: Record<string, unknown> = {
    'agents-table': fixtures.makeAgentPage([fixtures.makeAgent()]),
    'usage-stats': fixtures.makeUsageReport(),
    'waiting-list': fixtures.makeSessionPage([fixtures.makeSession({ state: fixtures.makeState('waiting_input') })]),
    'errors-list': fixtures.makeEventPage([
      fixtures.makeEvent({ toolName: 'FixtureTool', sessionLabel: 'FIXTURE session' }),
    ]),
  };

  it('DP-07 every example fills each of its cells from an answer of its route', () => {
    for (const example of EXAMPLE_DATA_PANELS) {
      const model = buildViewModel(config(example.config), answers[example.id], 'en');
      const cells =
        model.kind === 'table'
          ? model.rows.flatMap((row) => row.cells)
          : model.kind === 'list'
            ? model.rows.flatMap((row) => [row.primary, row.secondary, row.meta, row.badge])
            : model.tiles.map((tile) => tile.cell);
      expect(cells.length, example.id).toBeGreaterThan(0);
      expect(
        cells.filter((cell) => cell !== null && cell.kind === 'none'),
        example.id,
      ).toEqual([]);
    }
  });
});
