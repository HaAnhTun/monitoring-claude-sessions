// DP-04, DP-05 and DP-06: the validator of a `caw.data` config (ADR 0131). The corpus is invented data: one config per file
// in `fixtures/invalid/`, with the exact codes and paths it must give in `expected.json`.
import { readFileSync, readdirSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import type { LayoutDocument } from '../document.ts';
import { FINDING_CODES, FINDING_CODE_NAMES, FindingSchema, type Finding, type FindingCode } from '../findings.ts';
import { applyFix } from '../fixes.ts';
import type { JsonValue } from '../json.ts';
import { parseLayoutText, parseLayoutValue } from '../parse.ts';
import { catalogueFromDefinitions, parsePanelDefinition, validatePanelConfig } from '../panel-definition.ts';
import { validateLayout } from '../validate.ts';
import { DataPanelConfigSchema } from './config.ts';
import { EXAMPLE_DATA_PANELS } from './examples.ts';
import { DATA_RENDERS, FIELD_KINDS, renderAccepts, type DataRender, type FieldKind } from './field-kinds.ts';
import { DATA_SOURCE_IDS, type DataFieldDefinition, type DataSourceId } from './source-types.ts';
import { DATA_SOURCES } from './sources/index.ts';
import { DATA_FINDINGS_MAX, examineDataPanelConfig, validateDataPanelConfig } from './validate.ts';

const CORPUS = new URL('fixtures/invalid/', import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, CORPUS), 'utf8');

type Expected = [code: string, path: string, fix?: 'fix'];
const expected = JSON.parse(read('expected.json')) as Record<string, Expected[]>;
const corpus = (name: string): unknown => JSON.parse(read(`${name}.json`)) as unknown;

const shapeOf = (findings: readonly Finding[]): string[] =>
  findings.map((f) => [f.code, f.path, ...(f.fix === undefined ? [] : ['fix'])].join(' ')).sort();
const keyOf = (f: Finding): string => `${f.code} ${f.path}`;
const errorsOf = (findings: readonly Finding[]): string[] => findings.filter((f) => f.severity === 'error').map(keyOf);
const found = (config: unknown): Finding[] => validateDataPanelConfig(config).findings;
const codesAt = (config: unknown): string[] => found(config).map((f) => `${f.code} ${f.path}`);

/** Every fix of `value` clears its own finding and adds no error. Returns how many were applied. */
function proveFixes(value: unknown): number {
  const before = found(value);
  const known = new Set(errorsOf(before));
  let applied = 0;
  for (const finding of before) {
    if (finding.fix === undefined) continue;
    const fixed = applyFix(value, finding.fix);
    expect(fixed.ok, keyOf(finding)).toBe(true);
    if (!fixed.ok) continue;
    const after = found(fixed.value);
    expect(after.map(keyOf)).not.toContain(keyOf(finding));
    expect(errorsOf(after).filter((error) => !known.has(error))).toEqual([]);
    applied += 1;
  }
  return applied;
}

const column = (field: string, render: DataRender = 'text') => ({ field, render, title: 'Column' });
const table = (source: DataSourceId, columns: unknown[], extra: object = {}): unknown => ({
  source,
  view: { kind: 'table', columns },
  ...extra,
});
const stats = (source: DataSourceId, tiles: unknown[]): unknown => ({ source, view: { kind: 'stats', tiles } });
const tile = (value: unknown, extra: object = {}): unknown => ({ label: 'Figure', value, ...extra });

const fittingRender = (kind: FieldKind): DataRender => {
  const render = DATA_RENDERS.find((candidate) => renderAccepts(candidate, kind));
  if (render === undefined) throw new Error(`no render for ${kind}`);
  return render;
};

interface Sample {
  readonly source: DataSourceId;
  readonly field: DataFieldDefinition;
  /** A field of the rows, or a scalar of the response: a tile reads either, a cell and `where` only the first. */
  readonly row: boolean;
}

/** One readable field of each kind, with the source that has it. Only the response of `health` has bytes. */
function fieldOfKind(kind: FieldKind): Sample {
  const ofKind = (candidate: DataFieldDefinition): boolean => candidate.kind === kind;
  for (const source of DATA_SOURCE_IDS) {
    const field = DATA_SOURCES[source].collection?.fields.find(ofKind);
    if (field !== undefined) return { source, field, row: true };
  }
  for (const source of DATA_SOURCE_IDS) {
    const field = DATA_SOURCES[source].rootFields.find(ofKind);
    if (field !== undefined) return { source, field, row: false };
  }
  throw new Error(`no source has a ${kind} field`);
}

describe('DP-04 the invalid corpus', () => {
  it('DP-04a lists every file of the corpus, about 20 cases', () => {
    const files = readdirSync(CORPUS).filter((name) => name !== 'expected.json' && !name.endsWith('.frozen.json'));
    expect(files.map((name) => name.replace(/\.json$/, '')).sort()).toEqual(Object.keys(expected).sort());
    expect(files.length).toBeGreaterThanOrEqual(20);
  });

  it.each(Object.keys(expected))('DP-04b %s gives exactly its codes, paths and fixes', (name) => {
    const findings = found(corpus(name));
    expect(shapeOf(findings)).toEqual((expected[name] ?? []).map((entry) => entry.join(' ')).sort());
    for (const finding of findings) expect(FindingSchema.safeParse(finding).success, keyOf(finding)).toBe(true);
    expect(validateDataPanelConfig(corpus(name)).config).toBeNull();
  });

  it('DP-04c says of a file that is not JSON that the document is broken', () => {
    const parsed = parseLayoutText(read('broken-syntax.frozen.json'));
    expect(parsed.ok ? [] : parsed.findings.map((f) => [f.code, f.path])).toEqual([['layout_syntax', '']]);
  });

  it('DP-04d never repeats more than 40 characters of the config', () => {
    const long = 'z'.repeat(200);
    const configs: unknown[] = [
      { source: long, view: { kind: long }, [long]: 1 },
      {
        source: 'agents',
        query: { [long]: long, state: long, q: long.repeat(2), limit: long },
        empty: { en: long.repeat(3), [long]: 'x' },
        view: {
          kind: 'table',
          rowKey: long,
          columns: [
            { field: long, render: long, title: long.repeat(3), link: { session: long, [long]: 1 }, [long]: 1 },
          ],
        },
      },
      stats('agents', [
        tile({ agg: 'sum', field: long }, { where: { field: 'state.state', equals: long.slice(0, 60) } }),
        { label: long.repeat(3), value: { agg: long }, render: long, where: { field: long, equals: long } },
      ]),
    ];
    for (const config of configs) {
      const findings = found(config);
      expect(findings.length).toBeGreaterThan(0);
      for (const finding of findings) {
        expect(finding.message).not.toContain('z'.repeat(41));
        expect(JSON.stringify(finding.hint ?? {})).not.toContain('z'.repeat(41));
        expect(finding.path).not.toContain('z'.repeat(65));
      }
    }
  });

  it('DP-04e stops at 50 findings and says so', () => {
    const many = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`k${String(i)}`, 1]));
    const config = { source: 'agents', query: many, view: { kind: 'table', columns: [column('label')] } };
    const findings = found(config);
    expect(DATA_FINDINGS_MAX).toBe(50);
    expect(findings).toHaveLength(50);
    expect(findings.filter((f) => f.code === 'findings_truncated')).toEqual([findings[49]]);
    expect(findings[49]?.severity).toBe('info');
    expect(examineDataPanelConfig(config).findings).toHaveLength(50);
  });

  it('DP-04f never throws', () => {
    const cycle: Record<string, unknown> = {};
    cycle['self'] = cycle;
    let deep: unknown = 1;
    for (let i = 0; i < 5_000; i += 1) deep = [deep];
    const hostile = JSON.parse('{"source":"agents","view":{"__proto__":{"a":1}}}') as unknown;
    const angry = {
      get source(): string {
        throw new Error('no');
      },
    };
    const cases: unknown[] = [undefined, null, 7, 'agents', cycle, { view: deep }, hostile, angry, { source: 1n }];
    for (const value of cases) {
      const answer = validateDataPanelConfig(value);
      expect(answer.config).toBeNull();
      expect(answer.findings.some((f) => f.severity === 'error')).toBe(true);
      expect(examineDataPanelConfig(value).config).toBeNull();
    }
    expect(codesAt(hostile)).toEqual(['field_unknown /view/__proto__']);
    const big = table('agents', [column('label')], { empty: 'x'.repeat(5_000) });
    expect(codesAt(big)).toEqual(['config_too_large ']);
  });

  it('DP-04g treats a key of the object prototype as any unknown key', () => {
    const config = table('agents', [column('constructor')], { query: { toString: 1 } });
    expect(codesAt(config)).toEqual(['query_key_not_allowed /query/toString', 'field_unknown /view/columns/0/field']);
    expect(codesAt(table('constructor' as DataSourceId, [column('label')]))).toEqual(['source_unknown /source']);
  });

  it('DP-04h names the rule in the hint: unsafe text, a limit, a text in an unknown language', () => {
    // written as a code point: the character itself would be invisible in this file
    const hidden = `a${String.fromCodePoint(0x200b)}b`;
    const plain = table('agents', [column('label')], { empty: hidden });
    expect(found(plain).map((f) => [f.code, f.path, f.hint?.['issue']])).toEqual([
      ['config_invalid', '/empty', 'unsafe_text'],
    ]);
    expect(found(corpus('refresh-too-fast'))[0]?.hint).toEqual({ issue: 'too_small', limit: 5 });
    expect(found(corpus('view-too-wide'))[0]?.hint).toEqual({ issue: 'too_big', limit: 8 });
    const language = table('agents', [{ ...column('label'), title: { en: 'Agent', ve: 'Agent' } }]);
    expect(shapeOf(found(language))).toEqual(['field_unknown /view/columns/0/title/ve fix']);
    expect(proveFixes(language)).toBe(1);
  });
});

describe('DP-05 fixes, renders, links, aggregates and where', () => {
  it('DP-05a every fix of the corpus clears its finding and adds no error', () => {
    const applied = Object.keys(expected).reduce((sum, name) => sum + proveFixes(corpus(name)), 0);
    const promised = Object.values(expected)
      .flat()
      .filter((entry) => entry[2] === 'fix').length;
    expect(applied).toBe(promised);
    expect(applied).toBeGreaterThan(8);
  });

  it('DP-05b offers no rename when two names are near or the target is taken', () => {
    const taken = table('agents', [column('label')], { refreshSeconds: 30, refreshSecond: 30 });
    expect(shapeOf(found(taken))).toEqual(['field_unknown /refreshSecond']);
    const twice = table('agents', [column('label')], { query: { limt: 1, limti: 2 } });
    expect(found(twice).map((f) => f.fix)).toEqual([undefined, undefined]);
  });

  it('DP-05c gives a mismatch for each render that a kind does not take, over every kind', () => {
    for (const kind of FIELD_KINDS) {
      const { source, field, row } = fieldOfKind(kind);
      const fitting = DATA_RENDERS.filter((render) => renderAccepts(render, kind));
      for (const render of DATA_RENDERS) {
        const config = row
          ? table(source, [column(field.path, render)])
          : stats(source, [tile({ agg: 'value', field: field.path }, { render })]);
        const findings = found(config);
        const at = `${source}.${field.path} ${render}`;
        if (renderAccepts(render, kind)) expect(findings, at).toEqual([]);
        else {
          const path = row ? '/view/columns/0/render' : '/view/tiles/0/render';
          expect(findings.map(keyOf), at).toEqual([`render_mismatch ${path}`]);
          expect(findings[0]?.hint, at).toEqual({ kind, allowed: fitting });
          expect(findings[0]?.fix !== undefined, at).toBe(fitting.length === 1);
        }
      }
    }
  });

  it('DP-05d accepts every readable field of every source and refuses every excluded path', () => {
    for (const source of DATA_SOURCE_IDS) {
      const { collection, rootFields, excluded } = DATA_SOURCES[source];
      for (const field of collection?.fields ?? []) {
        const config = table(source, [column(field.path, fittingRender(field.kind))]);
        expect(found(config), `${source} ${field.path}`).toEqual([]);
      }
      for (const field of rootFields) {
        const config = stats(source, [tile({ agg: 'value', field: field.path })]);
        expect(found(config), `${source} ${field.path}`).toEqual([]);
      }
      for (const { path } of excluded) {
        const prefix = collection === null ? '' : `${collection.path}.`;
        const isRow = collection !== null && path.startsWith(prefix);
        const config = isRow
          ? table(source, [column(path.slice(prefix.length))])
          : stats(source, [tile({ agg: 'value', field: path })]);
        const at = isRow ? '/view/columns/0/field' : '/view/tiles/0/value/field';
        expect(codesAt(config), `${source} ${path}`).toEqual([`field_excluded ${at}`]);
      }
    }
    const reason = found(table('agents', [column('state.evidence')]))[0]?.hint?.['reason'];
    expect(reason).toContain('internal detail');
  });

  it('DP-05e takes sum, max, min and avg over numbers only, first and count over anything', () => {
    const numeric: readonly FieldKind[] = ['int', 'number', 'ms', 'bytes', 'tokens', 'pct'];
    for (const kind of FIELD_KINDS) {
      const { source, field, row } = fieldOfKind(kind);
      if (!row) continue;
      for (const agg of ['sum', 'max', 'min', 'avg', 'first'] as const) {
        const findings = codesAt(stats(source, [tile({ agg, field: field.path })]));
        const fine = agg === 'first' || numeric.includes(kind);
        expect(findings, `${agg} ${kind}`).toEqual(fine ? [] : ['agg_invalid /view/tiles/0/value/field']);
      }
    }
    expect(found(stats('agents', [tile({ agg: 'count' }, { render: 'number' })]))).toEqual([]);
    expect(codesAt(stats('agents', [tile({ agg: 'count' }, { render: 'state' })]))).toEqual([
      'render_mismatch /view/tiles/0/render',
    ]);
  });

  it('DP-05f compares where by the kind of the field', () => {
    const values: Readonly<Record<'string' | 'number' | 'boolean', string | number | boolean>> = {
      string: 'x',
      number: 1,
      boolean: true,
    };
    for (const kind of FIELD_KINDS) {
      const { source, field, row } = fieldOfKind(kind);
      if (!row) continue;
      const numeric = ['int', 'number', 'ms', 'bytes', 'tokens', 'pct'].includes(kind);
      const want = numeric ? 'number' : kind === 'bool' ? 'boolean' : 'string';
      for (const [type, value] of Object.entries(values)) {
        const equals = type === 'string' && field.values !== undefined ? field.values[0] : value;
        const findings = codesAt(stats(source, [tile({ agg: 'count' }, { where: { field: field.path, equals } })]));
        const fine = type === want;
        expect(findings, `${kind} ${type}`).toEqual(fine ? [] : ['agg_invalid /view/tiles/0/where/equals']);
      }
    }
    const unreadable = stats('agents', [tile({ agg: 'count' }, { where: { field: 'seq', equals: 1 } })]);
    expect(codesAt(unreadable)).toEqual(['field_excluded /view/tiles/0/where/field']);
  });

  it('DP-05g links a session only through a session id, with no fix where the source has none', () => {
    const none = table('usage', [{ ...column('label'), link: { session: 'key' } }]);
    expect(shapeOf(found(none))).toEqual(['link_invalid /view/columns/0/link/session']);
    const fine = table('events', [{ ...column('summary'), link: { session: 'sessionId' } }]);
    expect(found(fine)).toEqual([]);
  });

  it('DP-05h has an error for every config the schema refuses, and gives the parsed config otherwise', () => {
    for (const name of Object.keys(expected)) {
      const config = corpus(name);
      if (!DataPanelConfigSchema.safeParse(config).success) expect(errorsOf(found(config)), name).not.toEqual([]);
    }
    const config = table('agents', [column('label')]);
    expect(validateDataPanelConfig(config)).toEqual({ findings: [], config: DataPanelConfigSchema.parse(config) });
  });

  it('DP-05i gives the port the same findings and leaves the proof of a fix to the layout', () => {
    for (const name of Object.keys(expected)) {
      const config = corpus(name);
      expect(examineDataPanelConfig(config).findings.map(keyOf), name).toEqual(found(config).map(keyOf));
    }
  });
});

// The definition CAW-139 will declare for `caw.data`, reduced to what the catalogue needs. FIXTURE: invented data for tests.
function dataDefinition(extra: object = {}) {
  return parsePanelDefinition({
    id: 'data',
    name: { en: 'Data' },
    description: { en: 'A data panel' },
    category: 'custom',
    icon: 'database',
    kind: 'builtin',
    permissions: [],
    api: 1,
    since: '4.1.0',
    configKind: 'data',
    ...extra,
  });
}

function catalogue() {
  const parsed = dataDefinition();
  if (!parsed.ok) throw new Error('the fixture definition is not valid');
  return { definition: parsed.definition, port: catalogueFromDefinitions([parsed.definition]) };
}

function layoutWith(config: Record<string, JsonValue>): LayoutDocument {
  const parsed = parseLayoutValue({
    schema: 'caw.layout/1',
    id: 'data-test',
    title: 'Data',
    root: { type: 'panel', id: 'board' },
    panels: { board: { use: 'caw.data', config } },
  });
  if (!parsed.ok) throw new Error('the fixture layout is not valid');
  return parsed.doc;
}

describe('DP-06 the panel catalogue, the examples and the codes', () => {
  it('DP-06a a data definition reaches the catalogue: validateLayout reports the config and proves the fix', () => {
    const { port } = catalogue();
    const doc = layoutWith({ source: 'agents', view: { kind: 'table', columns: [column('state.stat', 'state')] } });
    const findings = validateLayout(doc, port);
    expect(findings.map(keyOf)).toEqual(['field_unknown /panels/board/config/view/columns/0/field']);
    const fix = findings[0]?.fix;
    expect(fix).toEqual([{ op: 'replace', path: '/panels/board/config/view/columns/0/field', value: 'state.state' }]);
    const fixed = applyFix(doc, fix ?? []);
    expect(fixed.ok).toBe(true);
    if (!fixed.ok) return;
    const parsed = parseLayoutValue(fixed.value);
    expect(parsed.ok && validateLayout(parsed.doc, port)).toEqual([]);
  });

  it('DP-06b reports a panel with no config and keeps the default config empty', () => {
    const { port } = catalogue();
    expect(validateLayout(layoutWith({}), port).map(keyOf)).toEqual([
      'config_invalid /panels/board/config/source',
      'view_invalid /panels/board/config/view',
    ]);
    expect(port.get('caw.data')?.defaultConfig()).toEqual({});
    expect(port.get('caw.data')?.bindingOf({})).toBeNull();
  });

  it('DP-06c gives the host the parsed config of a valid panel and none of an invalid one', () => {
    const { definition } = catalogue();
    const config = { source: 'agents', view: { kind: 'table', columns: [column('label')] } };
    const answer = validatePanelConfig(definition, config);
    expect(answer.findings).toEqual([]);
    expect(answer.config).toEqual({ ...config, query: {}, refreshSeconds: 10 });
    const bad = validatePanelConfig(definition, { ...config, refreshSeconds: 1 });
    expect(bad.findings.map(keyOf)).toEqual(['config_invalid /refreshSeconds']);
    expect(bad.config).toEqual({});
  });

  it('DP-06d refuses fields beside a data config', () => {
    const parsed = dataDefinition({ fields: [{ key: 'limit', label: 'Rows', type: 'int' }] });
    expect(parsed.ok ? [] : parsed.findings.map((f) => [f.code, f.path])).toEqual([['config_invalid', '/fields']]);
  });

  it('DP-06e every example validates, alone and in a layout', () => {
    expect(EXAMPLE_DATA_PANELS.map((example) => example.id)).toEqual([
      'agents-table',
      'usage-stats',
      'waiting-list',
      'errors-list',
    ]);
    const { port } = catalogue();
    for (const { id, config } of EXAMPLE_DATA_PANELS) {
      const answer = validateDataPanelConfig(config);
      expect(answer.findings, id).toEqual([]);
      expect(answer.config, id).not.toBeNull();
      expect(validateLayout(layoutWith(config as Record<string, JsonValue>), port), id).toEqual([]);
    }
  });

  it('DP-06f has the data codes in the table, each with a severity and a meaning', () => {
    const data: readonly FindingCode[] = [
      'collection_unknown',
      'query_key_not_allowed',
      'query_invalid',
      'field_excluded',
      'render_mismatch',
      'link_invalid',
      'agg_invalid',
      'view_invalid',
      'findings_truncated',
    ];
    for (const code of data) {
      expect(FINDING_CODE_NAMES).toContain(code);
      expect(FINDING_CODES[code].severity, code).toBe(code === 'findings_truncated' ? 'info' : 'error');
    }
    for (const name of Object.keys(expected)) {
      for (const finding of found(corpus(name))) {
        if (finding.fix !== undefined) expect(FINDING_CODES[finding.code].fixable, finding.code).toBe(true);
      }
    }
    expect(FINDING_CODE_NAMES.filter((code) => code.startsWith('mod_'))).toEqual([]);
  });
});
