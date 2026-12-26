// DP-02: the config of a `caw.data` panel (ADR 0131): the defaults, the value rules of the query, the keys a file may never
// set and the closed shape of the three views.
import { describe, expect, it } from 'vitest';

import { PanelConfigSchema } from '../document.ts';
import { DataPanelConfigSchema, dataQuerySchema } from './config.ts';
import { EXCLUDED_QUERY_KEYS, DATA_SOURCE_IDS } from './source-types.ts';
import { validateDataPanelConfig } from './validate.ts';

// written as code points: the characters themselves would be invisible in this file
const RIGHT_TO_LEFT_OVERRIDE = String.fromCodePoint(0x202e);
const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);

// FIXTURE: invented data for tests
const table = {
  source: 'agents',
  query: { state: ['running', 'working'], limit: 20 },
  view: {
    kind: 'table',
    columns: [
      { field: 'label', render: 'text', title: { en: 'Agent', vi: 'Agent' }, link: { session: 'sessionId' } },
      { field: 'state.state', render: 'state', title: 'State' },
    ],
  },
} as const;
const list = {
  source: 'sessions',
  view: { kind: 'list', primary: { field: 'label', render: 'text', maxChars: 60 } },
  empty: 'Nothing is waiting',
} as const;
const stats = {
  source: 'usage',
  refreshSeconds: 60,
  view: {
    kind: 'stats',
    tiles: [
      { label: 'Tokens', value: { agg: 'value', field: 'totals.usage.total' }, render: 'tokens' },
      { label: 'Models', value: { agg: 'count' }, where: { field: 'key', equals: 'model-a' } },
    ],
  },
} as const;

const ok = (config: unknown): boolean => DataPanelConfigSchema.safeParse(config).success;
const column = { field: 'label', render: 'text', title: 'Agent' } as const;
const withColumns = (count: number): unknown => ({
  ...table,
  view: { kind: 'table', columns: Array.from({ length: count }, () => column) },
});
const tile = { label: 'Rows', value: { agg: 'count' } } as const;
const withTiles = (count: number): unknown => ({
  ...stats,
  view: { kind: 'stats', tiles: Array.from({ length: count }, () => tile) },
});

describe('DP-02 the config of a data panel', () => {
  it('DP-02a fills the defaults and has five top-level keys', () => {
    const parsed = DataPanelConfigSchema.parse(list);
    expect(parsed.query).toEqual({});
    expect(parsed.refreshSeconds).toBe(10);
    expect(Object.keys(DataPanelConfigSchema.shape).sort()).toEqual([
      'empty',
      'query',
      'refreshSeconds',
      'source',
      'view',
    ]);
  });

  it('DP-02b accepts a table, a list and stats, and each fits a panel config of the layout document', () => {
    for (const config of [table, list, stats]) {
      const parsed = DataPanelConfigSchema.safeParse(config);
      expect(parsed.error?.issues).toBeUndefined();
      expect(PanelConfigSchema.safeParse(config).success).toBe(true);
    }
  });

  it('DP-02c refuses an unknown source and a missing view', () => {
    expect(ok({ ...list, source: 'projects' })).toBe(false);
    expect(ok({ source: 'agents' })).toBe(false);
    expect(ok({ view: list.view })).toBe(false);
  });

  it('DP-02d never takes an identity, paging or time key in the query of any source', () => {
    const forbidden = [...EXCLUDED_QUERY_KEYS];
    expect(forbidden).toEqual(
      expect.arrayContaining(['session', 'project', 'workItem', 'agent', 'cursor', 'from', 'to']),
    );
    for (const source of DATA_SOURCE_IDS) {
      for (const key of forbidden) {
        expect(dataQuerySchema(source).safeParse({ [key]: 'x1' }).success, `${source}.${key}`).toBe(false);
        expect(ok({ source, query: { [key]: 'x1' }, view: stats.view }), `${source}.${key}`).toBe(false);
      }
    }
  });

  it('AUD-97 says why a project or session key is refused, and nothing of it for a paging key', () => {
    const said = (key: string): string | undefined =>
      validateDataPanelConfig({ source: 'agents', query: { [key]: 'x1' }, view: stats.view }).findings.find(
        (finding) => finding.code === 'query_key_not_allowed',
      )?.message;
    for (const key of ['project', 'session', 'workItem', 'agent']) {
      expect(said(key), key).toBe(
        `the source agents takes no query key "${key}": a layout names no project or session`,
      );
    }
    expect(said('cursor')).toBe('the source agents takes no query key "cursor"');
  });

  it('DP-02e holds each query value to the rule of its source', () => {
    const accepts = (source: (typeof DATA_SOURCE_IDS)[number], query: unknown): boolean =>
      dataQuerySchema(source).safeParse(query).success;
    expect(accepts('sessions', { state: 'active', limit: 100, hasErrors: true, q: 'build', tokensMin: 0 })).toBe(true);
    expect(accepts('sessions', { state: ['running'], model: ['model-a', 'model-b'] })).toBe(true);
    expect(accepts('sessions', { limit: 101 })).toBe(false);
    expect(accepts('sessions', { limit: '10' })).toBe(false);
    expect(accepts('sessions', { state: ['sleeping'] })).toBe(false);
    expect(accepts('sessions', { state: [] })).toBe(false);
    expect(accepts('sessions', { q: 'x' })).toBe(false);
    expect(accepts('sessions', { q: `a${RIGHT_TO_LEFT_OVERRIDE}b` })).toBe(false);
    expect(accepts('sessions', { model: ['a,b'] })).toBe(false);
    expect(accepts('usage', { groupBy: 'model' })).toBe(true);
    expect(accepts('usage', { groupBy: 'none', includeCost: true, limit: 50 })).toBe(true);
    for (const groupBy of ['session', 'project', 'workItem', 'agent']) {
      expect(accepts('usage', { groupBy }), groupBy).toBe(false);
    }
    expect(accepts('usage', { limit: 51 })).toBe(false);
    expect(accepts('events', { range: '7d', severity: ['error'] })).toBe(true);
    expect(accepts('events', { range: '30d' })).toBe(false);
    expect(accepts('events', { range: 'all' })).toBe(false);
    expect(accepts('events', { q: 'text' })).toBe(false);
    expect(accepts('events', { tool: 'Bash' })).toBe(false);
    expect(accepts('usage-series', { bucket: 'hour', tzOffsetMinutes: -420 })).toBe(true);
    expect(accepts('usage-series', { groupBy: 'model' })).toBe(false);
    expect(accepts('health', {})).toBe(true);
    expect(accepts('health', { range: '7d' })).toBe(false);
  });

  it('DP-02f places a refused query value under query in the issues', () => {
    const parsed = DataPanelConfigSchema.safeParse({ ...table, query: { limit: 0 } });
    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([['query', 'limit']]);
  });

  it('DP-02k refuses a query that each rule takes but the route refuses', () => {
    const refusedAt = (source: (typeof DATA_SOURCE_IDS)[number], query: unknown): PropertyKey[][] =>
      DataPanelConfigSchema.safeParse({ source, query, view: stats.view }).error?.issues.map((issue) => issue.path) ??
      [];
    // the route trims a text before it counts the minimum of 2
    for (const source of ['sessions', 'agents', 'work-items'] as const) {
      for (const q of ['  ', 'a ', ' a ']) {
        expect(refusedAt(source, { q }), `${source} "${q}"`).toEqual([['query', 'q']]);
        expect(dataQuerySchema(source).safeParse({ q }).success, `${source} "${q}"`).toBe(false);
      }
      expect(refusedAt(source, { q: ' ab ' }), source).toEqual([]);
    }
    expect(refusedAt('sessions', { tokensMin: 10, tokensMax: 1 })).toEqual([['query', 'tokensMin']]);
    expect(dataQuerySchema('sessions').safeParse({ tokensMin: 10, tokensMax: 1 }).success).toBe(false);
    expect(refusedAt('sessions', { tokensMin: 10, tokensMax: 10 })).toEqual([]);
  });

  it('DP-02g takes at most 8 columns and 8 tiles, one equality where', () => {
    expect(ok(withColumns(8))).toBe(true);
    expect(ok(withColumns(9))).toBe(false);
    expect(ok(withColumns(0))).toBe(false);
    expect(ok(withTiles(8))).toBe(true);
    expect(ok(withTiles(9))).toBe(false);
    const where = (given: unknown): boolean =>
      ok({ ...stats, view: { kind: 'stats', tiles: [{ ...tile, where: given }] } });
    expect(where({ field: 'state.state', equals: 'running' })).toBe(true);
    expect(where({ field: 'errorCount', equals: 0 })).toBe(true);
    expect(where({ field: 'pinned', equals: true })).toBe(true);
    expect(where([{ field: 'pinned', equals: true }])).toBe(false);
    expect(where({ field: 'errorCount', greaterThan: 0 })).toBe(false);
    expect(where({ field: 'errorCount', equals: 0, or: {} })).toBe(false);
  });

  it('DP-02h keeps the refresh between 5 and 300 seconds', () => {
    expect(ok({ ...list, refreshSeconds: 5 })).toBe(true);
    expect(ok({ ...list, refreshSeconds: 300 })).toBe(true);
    expect(ok({ ...list, refreshSeconds: 4 })).toBe(false);
    expect(ok({ ...list, refreshSeconds: 301 })).toBe(false);
    expect(ok({ ...list, refreshSeconds: 7.5 })).toBe(false);
  });

  it('DP-02i has no sort, group, filter, arithmetic, text view or config reference', () => {
    for (const key of ['sort', 'group', 'filter']) {
      expect(ok({ ...table, view: { ...table.view, [key]: 'label' } }), key).toBe(false);
      expect(ok({ ...table, [key]: 'label' }), key).toBe(false);
    }
    expect(ok({ ...stats, view: { kind: 'stats', tiles: [{ ...tile, expr: 'a+b' }] } })).toBe(false);
    expect(ok({ ...stats, view: { kind: 'stats', tiles: [{ ...tile, value: { agg: 'ratio' } }] } })).toBe(false);
    expect(ok({ ...stats, view: { kind: 'text', text: 'hello' } })).toBe(false);
    expect(ok({ ...table, query: { limit: { $config: 'count' } } })).toBe(false);
    expect(ok({ ...table, query: { state: { $config: 'states' } } })).toBe(false);
    expect(ok({ ...table, fields: [] })).toBe(false);
  });

  it('DP-02j needs a field of an aggregate other than count, and refuses unsafe text', () => {
    const value = (given: unknown): boolean =>
      ok({ ...stats, view: { kind: 'stats', tiles: [{ label: 'x', value: given }] } });
    expect(value({ agg: 'count' })).toBe(true);
    expect(value({ agg: 'sum', field: 'usage.total' })).toBe(true);
    expect(value({ agg: 'sum' })).toBe(false);
    expect(value({ agg: 'count', field: 'usage.total' })).toBe(false);
    expect(value({ agg: 'sum', field: '../secret' })).toBe(false);
    expect(ok({ ...list, empty: `a${ZERO_WIDTH_SPACE}b` })).toBe(false);
    expect(ok({ ...table, view: { kind: 'table', columns: [{ ...column, render: 'html' }] } })).toBe(false);
    expect(ok({ ...table, view: { kind: 'table', columns: [{ ...column, maxChars: 201 }] } })).toBe(false);
    expect(ok({ ...table, view: { kind: 'table', columns: [{ ...column, link: { url: 'https://x' } }] } })).toBe(false);
  });
});
