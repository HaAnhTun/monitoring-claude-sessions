// DP-03: the printed forms of the source catalogue stay within their byte budgets, and `describeDataPanel` says in plain words
// what a panel reads, how sensitive it is and how often it asks.
import { describe, expect, it } from 'vitest';

import { utf8ByteLength } from '../json.ts';
import { isSafeText } from '../safe-text.ts';
import { DataPanelConfigSchema, type DataPanelConfig, type DataViewKind } from './config.ts';
import { describeDataPanel, describeSource, describeSources } from './describe.ts';
import { DATA_LIMITS } from './limits.ts';
import { DATA_SOURCE_IDS, EXCLUDED_QUERY_KEYS, type DataSourceId } from './source-types.ts';
import { DATA_SOURCES } from './sources/index.ts';

const VIEW_KINDS: readonly DataViewKind[] = ['table', 'list', 'stats'];

// FIXTURE: invented data for tests
function fixture(id: DataSourceId, kind: DataViewKind): DataPanelConfig | null {
  const { collection, rootFields } = DATA_SOURCES[id];
  const first = collection?.fields[0];
  let view: unknown;
  if (collection === null || first === undefined) {
    const root = rootFields[0];
    if (kind !== 'stats' || root === undefined) return null;
    view = { kind, tiles: [{ label: 'Value', value: { agg: 'value', field: root.path } }] };
  } else if (kind === 'table') {
    view = { kind, columns: [{ field: first.path, render: 'text', title: 'First' }] };
  } else if (kind === 'list') {
    view = { kind, primary: { field: first.path, render: 'text' } };
  } else {
    view = { kind, tiles: [{ label: 'Rows', value: { agg: 'count' }, where: { field: first.path, equals: 'a' } }] };
  }
  return DataPanelConfigSchema.parse({ source: id, view });
}

describe('DP-03 the printed forms of the source catalogue', () => {
  it('DP-03a lists every source and the excluded query keys within 3,600 bytes', () => {
    const printed = describeSources();
    expect(utf8ByteLength(printed)).toBeLessThanOrEqual(DATA_LIMITS.sourcesPrintMaxBytes);
    for (const id of DATA_SOURCE_IDS) expect(printed).toContain(`\n${id} `);
    expect(printed).toContain(EXCLUDED_QUERY_KEYS.join(', '));
  });

  it.each(DATA_SOURCE_IDS)('DP-03b %s: one source within 4,000 bytes, with every query key and field', (id) => {
    const source = DATA_SOURCES[id];
    const printed = describeSource(id);
    expect(utf8ByteLength(printed)).toBeLessThanOrEqual(DATA_LIMITS.sourcePrintMaxBytes);
    expect(printed).toContain(source.routeId);
    expect(printed).toContain(source.dataClass);
    for (const key of Object.keys(source.query)) expect(printed, key).toContain(key);
    for (const field of [...(source.collection?.fields ?? []), ...source.rootFields]) {
      expect(printed, field.path).toContain(field.path);
    }
    expect(isSafeText(printed.replaceAll('\n', ' '))).toBe(true);
  });

  it.each(DATA_SOURCE_IDS)('DP-03c %s: says what a panel of each view kind reads', (id) => {
    const source = DATA_SOURCES[id];
    for (const kind of VIEW_KINDS) {
      const config = fixture(id, kind);
      if (config === null) continue;
      const described = describeDataPanel(config);
      expect(described).toMatchObject({ source: id, view: kind, dataClass: source.dataClass, refreshSeconds: 10 });
      expect(described.fields.length).toBeGreaterThan(0);
      expect(described.text).toContain(source.title);
      expect(described.text).toContain('every 10 seconds');
      expect(described.text).toContain(source.dataClass === 'D2' ? 'may carry prompt text' : 'no free text');
      for (const field of described.fields) expect(described.text).toContain(field);
    }
    // health has no rows, so only stats of its values can be shown
    expect(VIEW_KINDS.filter((kind) => fixture(id, kind) !== null)).toEqual(id === 'health' ? ['stats'] : VIEW_KINDS);
  });

  it('DP-03d names each field of a view once, with the link and the where field', () => {
    const config = DataPanelConfigSchema.parse({
      source: 'agents',
      query: { state: ['running', 'working'], limit: 20 },
      refreshSeconds: 30,
      view: {
        kind: 'table',
        columns: [
          { field: 'label', render: 'text', title: 'Agent', link: { session: 'sessionId' } },
          { field: 'label', render: 'badge', title: 'Again' },
          { field: 'state.state', render: 'state', title: 'State' },
        ],
      },
    });
    const described = describeDataPanel(config);
    expect(described.fields).toEqual(['label', 'sessionId', 'state.state']);
    expect(described.query).toEqual(['state=running,working', 'limit=20']);
    expect(described.text).toBe(
      'Reads the list of agents (D2: may carry prompt text) every 30 seconds. ' +
        'Shows a table of label, sessionId, state.state. Asks only for state=running,working, limit=20.',
    );
  });

  it('DP-03f leaves out a flag set to false: nothing is sent for it, so it restricts nothing', () => {
    const view = { kind: 'list', primary: { field: 'label', render: 'text' } };
    for (const [source, key] of [
      ['sessions', 'hasErrors'],
      ['agents', 'includeInternal'],
    ] as const) {
      const off = describeDataPanel(DataPanelConfigSchema.parse({ source, query: { [key]: false }, view }));
      expect(off.query, key).toEqual([]);
      expect(off.text, key).not.toContain('Asks only');
      const on = describeDataPanel(DataPanelConfigSchema.parse({ source, query: { [key]: true }, view }));
      expect(on.query, key).toEqual([`${key}=true`]);
    }
    const mixed = DataPanelConfigSchema.parse({
      source: 'usage',
      query: { includeCost: false, limit: 5 },
      view: { kind: 'list', primary: { field: 'key', render: 'text' } },
    });
    expect(describeDataPanel(mixed).query).toEqual(['limit=5']);
  });

  it('DP-03e clips the words a query carries', () => {
    const config = DataPanelConfigSchema.parse({
      source: 'sessions',
      query: { q: 'z'.repeat(200) },
      view: { kind: 'list', primary: { field: 'label', render: 'text' } },
    });
    const described = describeDataPanel(config);
    expect(described.query[0]?.length).toBeLessThanOrEqual(60);
    expect(described.text.length).toBeLessThan(300);
  });
});
