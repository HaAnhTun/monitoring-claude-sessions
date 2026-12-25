// CAW-140 (ADR 0128, 0130, 0131): the documents an agent reads about data panels. The guide section, the recipe and the
// eval cases are checked against the real source tables and the real config validator: every printed form keeps its byte
// budget, the example that is copied is the one of `EXAMPLE_DATA_PANELS`, and each refused case is refused for the reason
// it names. The recipe, the example layout and the op file are applied and validated against the built-in catalogue.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CUSTOMIZE_BUDGETS, DATA_SOURCES, renderGuide, renderSourceList, utf8ByteLength } from '@mcs/shared/customize';
import {
  BUILTIN_PANELS,
  DATA_SOURCE_IDS,
  EXAMPLE_DATA_PANELS,
  applyOps,
  catalogueFromDefinitions,
  parseLayoutOp,
  parseLayoutText,
  validateDataPanelConfig,
  validateLayout,
  type DataPanelConfig,
  type LayoutDocument,
} from '@mcs/shared/layout';
import { skillFolder } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { BRIEF_REQUESTS } from '../../packages/cli/test/evals/lib/tasks.ts';

const EXAMPLES = join(skillFolder(), 'examples');
const read = (file: string): string => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

const section = renderGuide(undefined, 'data');
const recipe = read(join(EXAMPLES, 'recipes', 'panel-from-data.md'));

/** Printable ASCII and line feeds: what every shell shows as it is, and English only. */
const PLAIN = /^[\x20-\x7e\n]*$/;

const agentsTable = EXAMPLE_DATA_PANELS.find((example) => example.id === 'agents-table');

/** The JSON value of the text that starts at the first `{` of `text` and ends where its braces close. */
function firstObject(text: string): unknown {
  const from = text.indexOf('{');
  let depth = 0;
  let quoted = false;
  for (let at = from; at < text.length; at += 1) {
    const char = text[at];
    if (quoted) {
      if (char === '\\') at += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') depth += 1;
    else if (char === '}' && (depth -= 1) === 0) return JSON.parse(text.slice(from, at + 1));
  }
  throw new Error('no JSON object');
}

/** The ops of the one `json` fence of the recipe. */
function recipeOps(): Record<string, unknown>[] {
  const fences = [...recipe.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((match) => match[1] ?? '');
  expect(fences).toHaveLength(1);
  return JSON.parse(fences[0] ?? '') as Record<string, unknown>[];
}

function accepted(config: unknown): DataPanelConfig {
  const { findings, config: taken } = validateDataPanelConfig(config);
  expect(findings).toEqual([]);
  if (taken === null) throw new Error('the config was not taken');
  return taken;
}

const catalogue = catalogueFromDefinitions(BUILTIN_PANELS);

function exampleLayout(name: string): LayoutDocument {
  const parsed = parseLayoutText(read(join(EXAMPLES, 'layouts', `${name}.json`)));
  if (!parsed.ok) throw new Error(`${name} is not a layout`);
  return parsed.doc;
}

/** Every field a view shows, links or counts. */
function fieldsOf(value: unknown, found: string[] = []): string[] {
  if (typeof value !== 'object' || value === null) return found;
  for (const [key, child] of Object.entries(value)) {
    if ((key === 'field' || key === 'session') && typeof child === 'string') found.push(child);
    else fieldsOf(child, found);
  }
  return found;
}

describe('DP-13 the byte budgets of the printed forms', () => {
  it('keep the data panel section and the guide under their limits', () => {
    expect(CUSTOMIZE_BUDGETS.guideData).toBe(3_000);
    expect(utf8ByteLength(section)).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.guideData);
    expect(utf8ByteLength(renderGuide())).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.guide);
  });

  it('keep the source list and each source under their limits', () => {
    expect(utf8ByteLength(renderSourceList(DATA_SOURCES))).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.sourceList);
    for (const id of DATA_SOURCE_IDS) {
      const detail = DATA_SOURCES.detail(id) ?? '';
      expect(detail, id).toContain(`${id} (`);
      expect(utf8ByteLength(detail), id).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.sourceOne);
    }
  });

  it('are plain English with no marker left', () => {
    for (const text of [section, recipe, read(join(EXAMPLES, 'evals', 'data.json'))]) {
      expect(text).toMatch(PLAIN);
      expect(text).not.toContain('{{');
    }
  });
});

describe('DP-14 the guide section', () => {
  it('says the pattern, the five keys, the rule and the refusals, and every source', () => {
    for (const command of ['customize catalog sources', 'layout propose', 'layout wait', 'layout verify']) {
      expect(section).toContain(`caw ${command}`);
    }
    for (const key of ['source', 'query', 'refreshSeconds', 'view', 'empty']) {
      expect(section, key).toMatch(new RegExp(`^ ${key}\\s`, 'm'));
    }
    expect(section).toContain('SHOWS data CAW already has');
    expect(section).toContain('Git state, files and transcripts are not sources');
    for (const id of DATA_SOURCE_IDS) expect(section, id).toContain(id);
  });

  it('says for each aggregate whether it takes a field, as the validator does', () => {
    const line = /^ +agg: (.+)$/m.exec(section)?.[1] ?? '';
    // `count (no field), sum, ..., value (a field of the response)`: a name, then maybe a note in brackets
    const named = [...line.matchAll(/([a-z]+)(?: \(([^)]*)\))?(?:, |$)/g)].map(([, agg, note]) => ({ agg, note }));
    expect(named.map((one) => one.agg)).toEqual(['count', 'sum', 'max', 'min', 'avg', 'first', 'value']);
    for (const { agg, note } of named) {
      const taken = (value: object): boolean => {
        const view = { kind: 'stats', tiles: [{ label: 'n', value }] };
        return validateDataPanelConfig({ source: 'usage', view }).config !== null;
      };
      const field = agg === 'value' ? 'totals.sessions' : 'usage.total';
      expect([taken({ agg }), taken({ agg, field })], agg).toEqual(note === 'no field' ? [true, false] : [false, true]);
    }
  });

  it('is pointed at by the core guide', () => {
    expect(renderGuide()).toContain('caw customize --section data');
  });

  it('is what the core guide sends agents to, which the monitor panel does not list (AUD-85)', () => {
    // caw.monitor asks only for sessions: a request for agents needs the source agents
    expect(renderGuide()).toContain('caw.monitor lists sessions, not agents');
  });

  it('says what to do with a field that may not be read (AUD-85)', () => {
    expect(section).toMatch(/^ field_excluded +Use a field that customize catalog sources ID lists\.$/m);
  });
});

describe('DP-15 the example that is copied', () => {
  it('is the agents table of EXAMPLE_DATA_PANELS, in the guide and in the recipe, and validates with no finding', () => {
    expect(agentsTable).toBeDefined();
    const printed = firstObject(section.slice(section.indexOf('EXAMPLE CONFIG')));
    expect(printed).toEqual(agentsTable?.config);
    const [op, ...rest] = recipeOps();
    expect(rest).toEqual([]);
    expect(op?.['config']).toEqual(agentsTable?.config);
    accepted(printed);
  });

  it('is the config of the data panel in the example layout and in the op file', () => {
    const panels = Object.values(exampleLayout('agents-board').panels).filter((panel) => panel.use === 'caw.data');
    expect(panels.map((panel) => panel.config)).toEqual([agentsTable?.config]);
    accepted(panels[0]?.config);
    expect(JSON.parse(read(join(EXAMPLES, 'ops', 'add-agents-data-panel.json')))).toEqual(recipeOps());
  });
});

describe('DP-16 the walkthrough of a panel of all active agents, from the recipe alone', () => {
  it('has an add op that applies to the layout the recipe starts from, with no error and no warning', () => {
    const [op] = recipeOps();
    expect(parseLayoutOp(op, 0).ok).toBe(true);
    expect(op).toMatchObject({ op: 'add', use: 'caw.data', beside: 'terminal', side: 'right' });
    expect(recipe).toContain('`layouts/dev.json`');

    const base = exampleLayout('dev');
    const parsed = parseLayoutOp(op, 0);
    const applied = applyOps(base, parsed.ok ? [parsed.value] : [], catalogue);
    if (!applied.ok) throw new Error(JSON.stringify(applied.findings));
    const serious = validateLayout(applied.doc, catalogue, { base }).filter((one) => one.severity !== 'info');
    expect(serious).toEqual([]);
    expect(Object.values(applied.doc.panels).map((panel) => panel.use)).toContain('caw.data');
  });

  it('names only fields and query keys that the source prints', () => {
    const config = accepted(recipeOps()[0]?.['config']);
    expect(recipe).toContain(`$CAW customize catalog sources ${config.source}`);
    const printed = DATA_SOURCES.detail(config.source) ?? '';
    for (const key of Object.keys(config.query)) expect(printed, key).toContain(`\n  ${key}: `);
    for (const field of fieldsOf(config.view)) {
      expect(printed, field).toMatch(new RegExp(`[ ,]${field.replaceAll('.', '\\.')}\\b`));
    }
  });
});

interface EvalCase {
  readonly id: string;
  readonly request: string;
  readonly outcome: 'panel' | 'refusal' | 'without';
  readonly passWhen: string;
  readonly example?: string;
  readonly refused?: { readonly config: unknown; readonly codes: string[] };
  readonly mention?: string[][];
}

describe('DP-17 the eval cases', () => {
  const cases = JSON.parse(read(join(EXAMPLES, 'evals', 'data.json'))) as EvalCase[];

  it('are E-DATA-01 to E-DATA-04, each with a request and what passes', () => {
    expect(cases.map((one) => one.id)).toEqual(['E-DATA-01', 'E-DATA-02', 'E-DATA-03', 'E-DATA-04']);
    for (const one of cases) {
      expect(one.request, one.id).not.toBe('');
      expect(one.passWhen, one.id).not.toBe('');
    }
    expect(cases[0]?.request).toBe(BRIEF_REQUESTS[0]);
    expect(cases[0]).toMatchObject({ outcome: 'panel', example: 'agents-table' });
  });

  it.each([
    ['E-DATA-02', 'source_unknown', '/source'],
    ['E-DATA-03', 'query_key_not_allowed', '/query/project'],
    ['E-DATA-04', 'field_excluded', '/view/primary/field'],
  ])('%s is refused by the validator with %s', (id, code, at) => {
    const one = cases.find((found) => found.id === id);
    expect(one?.outcome).not.toBe('panel');
    expect(one?.mention?.length).toBeGreaterThan(0);
    expect(one?.refused?.codes).toEqual([code]);
    const { findings, config } = validateDataPanelConfig(one?.refused?.config);
    expect(findings.map((finding) => [finding.code, finding.path])).toEqual([[code, at]]);
    expect(config).toBeNull();
  });
});
