// The panel contracts (ADR 0124): the twelve field types, the definition parser, config validation, local text and the adapter
// onto the catalogue port that the validator reads.
import { describe, expect, it } from 'vitest';

import { BOOTSTRAP_PANEL_FACTS } from './builtin-facts.ts';
import { BUILTIN_PANELS } from './builtin-panels.generated.ts';
import { createStaticCatalogue, type PanelBinding } from './catalogue.ts';
import { PANEL_FIELD_TYPES, type PanelField } from './fields.ts';
import type { JsonValue } from './json.ts';
import { TERMINAL_MIN_WIDTH_PX } from './limits.ts';
import { LocalTextSchema, localize } from './local-text.ts';
import {
  catalogueFromDefinitions,
  panelFolderName,
  panelTypeId,
  parsePanelDefinition,
  validatePanelConfig,
  type PanelDefinition,
  type PanelDefinitionInput,
} from './panel-definition.ts';

const text = (en: string) => ({ en, vi: `${en} vi` });

const minimal = {
  id: 'sample',
  name: text('Sample'),
  description: text('A panel of the tests.'),
  category: 'monitoring',
  icon: 'activity',
  kind: 'builtin',
  permissions: [],
  api: 1,
  since: '4.1.0',
} as const satisfies PanelDefinitionInput;

function parsed(input: unknown): PanelDefinition {
  const result = parsePanelDefinition(input);
  if (!result.ok) throw new Error(JSON.stringify(result.findings));
  return result.definition;
}

const problems = (input: unknown): [string, string][] => {
  const result = parsePanelDefinition(input);
  return result.ok ? [] : result.findings.map((f) => [f.code, f.path]);
};

const withFields = (...fields: unknown[]): unknown => ({ ...minimal, fields });

const configProblems = (definition: PanelDefinition, config: Record<string, JsonValue>): [string, string, unknown][] =>
  validatePanelConfig(definition, config).findings.map((f) => [f.code, f.path, f.hint?.['issue']]);

const field = (type: string, more: Record<string, unknown> = {}) => ({ key: 'it', type, label: text('It'), ...more });

interface FieldCase {
  readonly type: PanelField['type'];
  readonly extra: Record<string, unknown>;
  readonly good: readonly JsonValue[];
  readonly bad: readonly (readonly [JsonValue, string])[];
}

const CASES: readonly FieldCase[] = [
  {
    type: 'boolean',
    extra: {},
    good: [true, false],
    bad: [
      ['yes', 'not_a_boolean'],
      [null, 'not_a_boolean'],
    ],
  },
  {
    type: 'int',
    extra: { min: 1, max: 50 },
    good: [1, 50],
    bad: [
      [0, 'too_small'],
      [51, 'too_big'],
      [1.5, 'not_an_integer'],
      ['8', 'not_a_number'],
    ],
  },
  {
    type: 'number',
    extra: { min: 0, max: 1 },
    good: [0, 0.5, 1],
    bad: [
      [1.01, 'too_big'],
      [-1, 'too_small'],
    ],
  },
  {
    type: 'string',
    extra: { maxLength: 4, pattern: '^[a-z]+$' },
    good: ['ab'],
    bad: [
      ['abcde', 'too_long'],
      ['A', 'pattern'],
      [`a${String.fromCodePoint(0x202e)}`, 'unsafe_text'],
      [1, 'not_a_string'],
    ],
  },
  {
    type: 'enum',
    extra: { options: [{ value: 'a' }, { value: 'b', label: text('B') }] },
    good: ['a', 'b'],
    bad: [
      ['c', 'not_allowed'],
      [1, 'not_allowed'],
    ],
  },
  {
    type: 'multi-enum',
    extra: { options: [{ value: 'a' }, { value: 'b' }] },
    good: [[], ['b', 'a']],
    bad: [
      [['c'], 'not_allowed'],
      [['a', 'a'], 'duplicate'],
      ['a', 'not_a_list'],
    ],
  },
  {
    type: 'duration',
    extra: { max: 3600 },
    good: [1, 3600],
    bad: [
      [0, 'too_small'],
      [3601, 'too_big'],
      ['5m', 'not_a_number'],
      [2.5, 'not_an_integer'],
    ],
  },
  {
    type: 'session',
    extra: {},
    good: [{ source: 'context' }, { source: 'slot', slot: 'a' }, { source: 'newest', folder: 'p-1' }],
    bad: [
      [{ source: 'slot' }, 'not_a_session_binding'],
      [{ source: 'context', session: 'x' }, 'not_a_session_binding'],
      ['context', 'not_a_session_binding'],
    ],
  },
  {
    type: 'folder',
    extra: {},
    good: [null, 'p-1'],
    bad: [
      ['D:\\work', 'not_a_folder'],
      ['', 'not_a_folder'],
    ],
  },
  {
    type: 'state-filter',
    extra: {},
    good: [['running', 'waiting_tool']],
    bad: [
      [[], 'empty_list'],
      [['busy'], 'not_allowed'],
      [['running', 'running'], 'duplicate'],
    ],
  },
  {
    type: 'range',
    extra: {},
    good: ['24h', '7d', '30d', 'all'],
    bad: [
      ['1h', 'not_allowed'],
      [7, 'not_allowed'],
    ],
  },
  {
    type: 'string-list',
    extra: { maxLength: 3 },
    good: [[], ['ab', 'cd']],
    bad: [
      [Array.from({ length: 17 }, (_, i) => String(i)), 'too_many'],
      [['abcd'], 'too_long'],
      [[1], 'not_a_string'],
      ['ab', 'not_a_list'],
    ],
  },
];

describe('the twelve field types', () => {
  it('has a table row for each type, so none is untested', () => {
    expect(PANEL_FIELD_TYPES).toHaveLength(12);
    expect(CASES.map((c) => c.type)).toEqual([...PANEL_FIELD_TYPES]);
  });

  it.each(CASES.map((c) => [c.type, c] as const))('%s accepts its values and names what is wrong', (type, row) => {
    const definition = parsed(withFields(field(type, row.extra)));
    for (const value of row.good) {
      expect(validatePanelConfig(definition, { it: value }), JSON.stringify(value)).toEqual({
        config: { it: value },
        findings: [],
      });
    }
    for (const [value, issue] of row.bad) {
      expect(configProblems(definition, { it: value }), JSON.stringify(value)).toEqual([
        ['config_invalid', '/it', issue],
      ]);
    }
  });

  it.each(CASES.map((c) => [c.type, c] as const))('%s refuses a default that is not a value of it', (type, row) => {
    const bad = row.bad[0]?.[0];
    // a default of the wrong JSON type is a shape error of zod, a value out of bounds is one of the parser
    expect(problems(withFields(field(type, { ...row.extra, default: bad })))).not.toEqual([]);
    expect(problems(withFields(field(type, { ...row.extra, default: row.good[0] })))).toEqual([]);
  });
});

describe('parsePanelDefinition', () => {
  it('fills the defaults of a minimal definition', () => {
    expect(parsed(minimal)).toEqual({
      ...minimal,
      scope: 'instance',
      instances: 'many',
      sessionClass: false,
      sessionEntry: false,
      fields: [],
      availability: { kinds: ['user', 'task'], requires: [] },
    });
  });

  it('never throws on a value that is no definition', () => {
    for (const input of [null, 1, 'x', [], {}, { id: 'Bad Id' }]) {
      expect(problems(input).length, JSON.stringify(input)).toBeGreaterThan(0);
    }
  });

  it('names the key that is not part of the format', () => {
    expect(problems({ ...minimal, command: 'x' })).toEqual([['field_unknown', '/command']]);
    expect(problems(withFields(field('boolean', { options: [] })))).toEqual([['field_unknown', '/fields/0/options']]);
  });

  it('keeps every closed list closed', () => {
    for (const [key, value] of [
      ['category', 'fun'],
      ['icon', 'rocket'],
      ['kind', 'module'],
      ['api', 2],
      ['permissions', ['monitor.write']],
      ['availability', { kinds: ['user'], requires: ['gpu'] }],
      ['since', 'soon'],
    ] as const) {
      expect(problems({ ...minimal, [key]: value }).length, key).toBeGreaterThan(0);
    }
  });

  it('checks the fields against each other', () => {
    expect(problems(withFields(field('boolean'), field('int')))).toEqual([['config_invalid', '/fields/1/key']]);
    expect(problems(withFields(field('int', { showWhen: { key: 'other', equals: true } })))).toEqual([
      ['config_invalid', '/fields/0/showWhen/key'],
    ]);
    expect(problems(withFields(field('int', { min: 2, max: 1 })))).toEqual([['config_invalid', '/fields/0/max']]);
    expect(problems(withFields(field('string', { pattern: '(' })))).toEqual([['config_invalid', '/fields/0/pattern']]);
    expect(problems(withFields(field('enum', { options: [{ value: 'a' }, { value: 'a' }] })))).toEqual([
      ['config_invalid', '/fields/0/options'],
    ]);
  });

  it('refuses a preferred size below the minimum', () => {
    const size = { min: { w: 320, h: 160 }, preferred: { w: 300, h: 320 }, compactBelow: 420 };
    expect(problems({ ...minimal, size })).toEqual([['size_invalid', '/size/preferred/w']]);
    expect(problems({ ...minimal, size: { ...size, preferred: { w: 320, h: 160 } } })).toEqual([]);
  });
});

describe('validatePanelConfig', () => {
  const definition = parsed(
    withFields(
      {
        key: 'bind',
        type: 'enum',
        label: text('Bind'),
        options: [{ value: 'selected' }, { value: 'slot' }],
        default: 'selected',
      },
      {
        key: 'slot',
        type: 'string',
        label: text('Slot'),
        pattern: '^[a-z][a-z0-9-]{0,15}$',
        required: true,
        showWhen: { key: 'bind', equals: 'slot' },
      },
      { key: 'limit', type: 'int', label: text('Rows'), min: 1, max: 50, default: 8 },
    ),
  );

  it('merges the defaults and leaves a hidden field out', () => {
    expect(validatePanelConfig(definition, {})).toEqual({ config: { bind: 'selected', limit: 8 }, findings: [] });
    expect(validatePanelConfig(definition, { bind: 'slot', slot: 'a', limit: 3 })).toEqual({
      config: { bind: 'slot', slot: 'a', limit: 3 },
      findings: [],
    });
  });

  it('reports a required field that is missing and a field that does not apply', () => {
    expect(configProblems(definition, { bind: 'slot' })).toEqual([['config_invalid', '/slot', 'required']]);
    expect(configProblems(definition, { slot: 'a' })).toEqual([['config_invalid', '/slot', 'not_applicable']]);
  });

  it('says nothing about the fields that depend on a field that is itself wrong', () => {
    expect(configProblems(definition, { bind: 'other', slot: 'a' })).toEqual([
      ['config_invalid', '/bind', 'not_allowed'],
    ]);
  });

  it('returns only valid values and defaults, never the value it refused', () => {
    expect(validatePanelConfig(definition, { limit: 99, extra: true }).config).toEqual({ bind: 'selected', limit: 8 });
  });

  it('names an unknown key, with the allowed ones, and keeps a hostile key out of the path', () => {
    const [finding] = validatePanelConfig(definition, { nope: 1 }).findings;
    expect(finding).toMatchObject({ code: 'config_invalid', path: '/nope', hint: { issue: 'unknown_key' } });
    expect(finding?.hint?.['allowed']).toEqual(['bind', 'slot', 'limit']);
    const [hostile] = validatePanelConfig(definition, { [`a${String.fromCodePoint(0x202e)}`]: 1 }).findings;
    expect(hostile?.path).toBe('');
  });

  it('does not mistake a key of the object prototype for a value', () => {
    const inherited = parsed(withFields({ key: 'constructor', type: 'boolean', label: text('C') }));
    expect(validatePanelConfig(inherited, {})).toEqual({ config: {}, findings: [] });
  });

  it('gives a fresh copy of a list default each time', () => {
    const lists = parsed(withFields(field('state-filter', { default: ['running'] })));
    const first = validatePanelConfig(lists, {}).config['it'];
    expect(first).toEqual(['running']);
    expect(validatePanelConfig(lists, {}).config['it']).not.toBe(first);
  });
});

describe('local text', () => {
  it('reads a plain string and a text per language, English where one is missing', () => {
    expect(localize('Same', 'vi')).toBe('Same');
    expect(localize({ en: 'Rows', vi: 'Hang' }, 'vi')).toBe('Hang');
    expect(localize({ en: 'Rows', vi: 'Hang' }, 'en')).toBe('Rows');
    expect(localize({ en: 'Rows' }, 'vi')).toBe('Rows');
  });

  it('refuses an empty, an unsafe and an unknown-language text', () => {
    for (const bad of ['', { en: '' }, { vi: 'x' }, { en: 'x', fr: 'y' }, `a${String.fromCodePoint(0x200b)}`]) {
      expect(LocalTextSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('catalogueFromDefinitions', () => {
  const terminal = parsed({
    ...minimal,
    id: 'terminal',
    icon: 'terminal',
    category: 'terminal',
    sessionClass: true,
    size: {
      min: { w: TERMINAL_MIN_WIDTH_PX, h: 200 },
      preferred: { w: 800, h: 480 },
      compactBelow: TERMINAL_MIN_WIDTH_PX,
    },
    availability: { kinds: ['user'], requires: ['terminal'] },
    fields: [
      {
        key: 'bind',
        type: 'enum',
        label: text('Bind'),
        options: [{ value: 'selected' }, { value: 'slot' }],
        default: 'selected',
      },
      {
        key: 'slot',
        type: 'string',
        label: text('Slot'),
        pattern: '^[a-z][a-z0-9-]{0,15}$',
        required: true,
        showWhen: { key: 'bind', equals: 'slot' },
      },
    ],
  });
  const facts = catalogueFromDefinitions([terminal]).get('caw.terminal');
  const bootstrap = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS).get('caw.terminal');

  it('names the type with the caw namespace', () => {
    expect(panelTypeId(terminal)).toBe('caw.terminal');
    expect(catalogueFromDefinitions([terminal]).ids()).toEqual(['caw.terminal']);
    expect(facts).toMatchObject({
      available: true,
      single: false,
      sessionClass: true,
      sessionEntry: false,
      minWidthPx: TERMINAL_MIN_WIDTH_PX,
      permissions: [],
    });
  });

  it('agrees with the bootstrap facts of the terminal on every config of their table', () => {
    const configs: Record<string, JsonValue>[] = [
      {},
      { bind: 'selected' },
      { bind: 'slot', slot: 'a' },
      { bind: 'other' },
      { bind: null },
      { bind: 'slot' },
      { bind: 'slot', slot: 'Not A Slot' },
      { bind: 'selected', slot: 'a' },
      { session: 'x' },
      { cwd: 'x' },
      { command: 'x' },
    ];
    for (const config of configs) {
      const at = (entry: typeof facts) => (entry?.checkConfig?.(config) ?? []).map((f) => [f.code, f.path]);
      expect(at(facts), JSON.stringify(config)).toEqual(at(bootstrap));
      expect(facts?.bindingOf(config), JSON.stringify(config)).toEqual(bootstrap?.bindingOf(config));
    }
    expect(facts?.defaultConfig()).toEqual(bootstrap?.defaultConfig());
  });

  it('says why a type cannot run here', () => {
    const here = { kind: 'user', terminalAvailable: false, hooks: false } as const;
    expect(catalogueFromDefinitions([terminal], here).get('caw.terminal')).toMatchObject({
      available: false,
      reason: 'requires',
    });
    const task = { kind: 'task', terminalAvailable: true, hooks: true } as const;
    expect(catalogueFromDefinitions([terminal], task).get('caw.terminal')).toMatchObject({
      available: false,
      reason: 'kind_task',
    });
    const user = { kind: 'user', terminalAvailable: true, hooks: true } as const;
    expect(catalogueFromDefinitions([terminal], user).get('caw.terminal')?.available).toBe(true);
  });

  it('gives a dotted id a hyphenated folder', () => {
    expect(panelFolderName({ id: 'tokens.usage' })).toBe('tokens-usage');
    expect(panelTypeId({ id: 'tokens.usage' })).toBe('caw.tokens.usage');
  });

  it('has no binding and no minimum width for a plain panel', () => {
    const plain = catalogueFromDefinitions([parsed({ ...minimal, instances: 'single' })]).get('caw.sample');
    expect(plain).toMatchObject({ single: true, minWidthPx: null, sessionClass: false });
    expect(plain?.bindingOf({})).toBeNull();
    expect(plain?.defaultConfig()).toEqual({});
  });

  it('keeps the default of a conditional field out of the default config, so a config can switch the controlling field', () => {
    const definition = parsed({
      ...minimal,
      fields: [
        { key: 'mode', type: 'enum', label: text('Mode'), options: [{ value: 'a' }, { value: 'b' }], default: 'a' },
        { key: 'rows', type: 'int', label: text('Rows'), default: 8, showWhen: { key: 'mode', equals: 'a' } },
      ],
    });
    const sample = catalogueFromDefinitions([definition]).get('caw.sample');

    expect(sample?.defaultConfig()).toEqual({ mode: 'a' });
    const switched = { ...sample?.defaultConfig(), mode: 'b' };
    expect(sample?.checkConfig?.(switched)).toEqual([]);
    expect(validatePanelConfig(definition, { ...sample?.defaultConfig() }).config).toEqual({ mode: 'a', rows: 8 });
  });

  describe('the binding of a session field', () => {
    const viewer = (fallback?: { source: 'context' }) =>
      catalogueFromDefinitions([
        parsed({
          ...minimal,
          sessionClass: true,
          fields: [
            { key: 'shows', type: 'session', label: text('Session'), ...(fallback ? { default: fallback } : {}) },
          ],
        }),
      ]).get('caw.sample');
    const cases: [Record<string, JsonValue>, PanelBinding | null][] = [
      [{ shows: { source: 'slot', slot: 'a' } }, { kind: 'slot', slot: 'a' }],
      [{ shows: { source: 'slot', slot: 'b' } }, { kind: 'slot', slot: 'b' }],
      [{ shows: { source: 'context' } }, { kind: 'selected' }],
      [{ shows: { source: 'newest', folder: 'p-1' } }, null],
      [{ shows: { source: 'slot' } }, null],
      [{}, null],
    ];

    it.each(cases)('of %j is %j', (config, binding) => {
      expect(viewer()?.bindingOf(config)).toEqual(binding);
    });

    it('is read from the default of the field when the config says nothing', () => {
      expect(viewer({ source: 'context' })?.bindingOf({})).toEqual({ kind: 'selected' });
    });
  });
});

describe('AUD-22: the bound a number broke', () => {
  it('is in the hint, so that the next try can be right', () => {
    const definition = BUILTIN_PANELS.find((one) => one.id === 'monitor');
    if (definition === undefined) throw new Error('no monitor panel');
    expect(validatePanelConfig(definition, { limit: 100 }).findings).toMatchObject([
      { code: 'config_invalid', path: '/limit', hint: { issue: 'too_big', limit: 50 } },
    ]);
    expect(validatePanelConfig(definition, { limit: 0 }).findings).toMatchObject([
      { hint: { issue: 'too_small', limit: 1 } },
    ]);
  });
});
