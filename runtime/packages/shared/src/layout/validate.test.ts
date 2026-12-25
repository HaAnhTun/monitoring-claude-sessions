// FIXTURE: invented data for tests (packages/shared/test/fixtures/layout/invalid).
import { readFileSync, readdirSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { applyOps } from './apply-ops.ts';
import { DEFAULT_LAYOUT } from './builtin.ts';
import { BOOTSTRAP_PANEL_FACTS } from './builtin-facts.ts';
import { createStaticCatalogue, type PanelTypeFacts } from './catalogue.ts';
import type { LayoutDocument, LayoutNode } from './document.ts';
import { FINDING_CODE_NAMES, FINDING_CODES, FindingSchema, makeFinding, type Finding } from './findings.ts';
import { applyFix } from './fixes.ts';
import { CONFIG_MAX_BYTES, FINDINGS_MAX, LAYOUT_MAX_BYTES, MAX_DEPTH, MAX_PANELS, NOTES_MAX_BYTES } from './limits.ts';
import { parseLayoutText, parseLayoutValue } from './parse.ts';
import { depthOf } from './tree.ts';
import { validateLayout } from './validate.ts';

const INVALID = new URL('../../test/fixtures/layout/invalid/', import.meta.url);
const V1 = new URL('../../test/fixtures/layout/v1/', import.meta.url);
const read = (name: string, base: URL = INVALID): string => readFileSync(new URL(name, base), 'utf8');

function fact(id: string, extra: Partial<PanelTypeFacts> = {}): PanelTypeFacts {
  return {
    id,
    available: true,
    single: false,
    sessionClass: false,
    sessionEntry: false,
    minWidthPx: null,
    permissions: [],
    bindingOf: () => null,
    defaultConfig: () => ({}),
    ...extra,
  };
}

const catalogue = createStaticCatalogue([
  ...BOOTSTRAP_PANEL_FACTS,
  fact('caw.health'),
  // the other types of the corpus
  fact('caw.activity'),
  fact('caw.errors'),
  fact('caw.tasks'),
  fact('caw.monitor'),
  fact('caw.tokens.usage'),
  fact('caw.off', { available: false, reason: 'source_off' }),
]);

/** What a file gets: the findings of the parse, else those of the validator. */
function findingsOf(text: string): Finding[] {
  const parsed = parseLayoutText(text);
  return parsed.ok ? validateLayout(parsed.doc, catalogue) : parsed.findings;
}

const located = (findings: readonly Finding[]): [string, string][] => findings.map((f) => [f.code, f.path]);
const key = (f: Finding): string => `${f.code} ${f.path}`;
const errorKeys = (findings: readonly Finding[]): string[] => findings.filter((f) => f.severity === 'error').map(key);

function document(value: unknown): LayoutDocument {
  const parsed = parseLayoutValue(value);
  if (!parsed.ok) throw new Error(`the document does not parse: ${JSON.stringify(parsed.findings)}`);
  return parsed.doc;
}

const size = { weight: 1 };
const leaf = (id: string): LayoutNode => ({ type: 'panel', id });
const split = (dir: 'row' | 'column', ...nodes: LayoutNode[]): LayoutNode => ({
  type: 'split',
  dir,
  children: nodes.map((node) => ({ size, node })),
});
const health = { use: 'caw.health', config: {} };
const slotTerminal = (slot: string) => ({ use: 'caw.terminal', config: { bind: 'slot', slot } });
const sample = (root: LayoutNode, panels: Record<string, unknown>): LayoutDocument =>
  document({ schema: 'caw.layout/1', id: 'sample', title: 'Sample', root, panels });

/** Documents too large for a file; each gives exactly one finding. */
function builtInTheTest(): [string, string, string][] {
  const base = { schema: 'caw.layout/1', id: 'sample', title: 'Sample', root: leaf('a') };
  const note = 'n'.repeat(NOTES_MAX_BYTES);
  const config = { text: 'c'.repeat(CONFIG_MAX_BYTES) };
  const parked = Object.fromEntries(Array.from({ length: MAX_PANELS + 1 }, (_, i) => [`p${String(i)}`, health]));
  return [
    ['layout_too_large', '', ' '.repeat(LAYOUT_MAX_BYTES + 1)],
    ['notes_too_large', '', JSON.stringify({ ...base, panels: { a: health }, 'x-note': note })],
    ['json_too_deep', '', '['.repeat(1_000) + ']'.repeat(1_000)],
    ['config_too_large', '/panels/a/config', JSON.stringify({ ...base, panels: { a: { ...health, config } } })],
    ['panel_limit', '/panels', JSON.stringify({ ...base, root: leaf('p0'), panels: parked })],
  ];
}

/** Codes that no document gives by itself; each is pinned where it is raised. */
const RAISED_ELSEWHERE = [
  // applyOps (apply-ops.test.ts and shared/test/fixtures/layout/ops)
  'op_invalid',
  'op_target_missing',
  'op_target_parked',
  'op_id_taken',
  'op_last_panel',
  'op_position_invalid',
  'op_size_no_slot',
  // the store, which knows the file name, the revisions and the proposals
  'id_mismatch',
  'layout_stale',
  'proposal_stale',
  'layout_exists',
  // the validator of data panels, through `checkConfig` (data/corpus.test.ts)
  'source_unknown',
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

const expected = JSON.parse(read('expected.json')) as Record<string, [string, string][]>;

describe('layout validation', () => {
  it('LAY-L1c gives each invalid fixture exactly its findings and paths', () => {
    const files = readdirSync(INVALID).filter((name) => name !== 'expected.json');
    expect(files.sort()).toEqual(Object.keys(expected).sort());
    for (const [name, findings] of Object.entries(expected)) {
      const found = findingsOf(read(name));
      expect(located(found), name).toEqual(findings);
      for (const finding of found) expect(FindingSchema.safeParse(finding).success, name).toBe(true);
    }
  });

  it('LAY-L1c gives the exact path for the documents too large for a file', () => {
    for (const [code, path, text] of builtInTheTest()) {
      const found = findingsOf(text).filter((f) => f.severity === 'error');
      expect(located(found), code).toEqual([[code, path]]);
    }
  });

  it('LAY-L1c covers every finding code, here or where it is raised', () => {
    const here = [...Object.values(expected).flat(), ...builtInTheTest()].map(([code]) => code);
    expect([...new Set([...here, ...RAISED_ELSEWHERE])].sort()).toEqual([...FINDING_CODE_NAMES].sort());
  });

  it('LAY-L1c takes the severity of each finding from the code table', () => {
    for (const name of Object.keys(expected)) {
      for (const finding of findingsOf(read(name))) {
        expect(finding.severity, name).toBe(FINDING_CODES[finding.code].severity);
      }
    }
  });

  it('LAY-L1c removes the finding of every fix and adds no error', () => {
    const fixed: string[] = [];
    for (const name of Object.keys(expected)) {
      const found = findingsOf(read(name));
      for (const finding of found) {
        if (finding.fix === undefined) continue;
        expect(FINDING_CODES[finding.code].fixable, name).toBe(true);
        const applied = applyFix(JSON.parse(read(name)), finding.fix);
        expect(applied.ok, name).toBe(true);
        if (!applied.ok) continue;
        const after = findingsOf(JSON.stringify(applied.value));
        expect(after.map(key), name).not.toContain(key(finding));
        for (const error of errorKeys(after)) expect(errorKeys(found), name).toContain(error);
        fixed.push(finding.code);
      }
    }
    expect(fixed.sort()).toEqual(['field_unknown', 'panel_type_unknown', 'size_below_min', 'tabs_active_invalid']);
  });

  it('LAY-L1c gives the built-in default layout nothing worse than an info', () => {
    const found = validateLayout(DEFAULT_LAYOUT, createStaticCatalogue(BOOTSTRAP_PANEL_FACTS));
    expect(found.filter((f) => f.severity !== 'info')).toEqual([]);
  });

  it('LAY-L1c finds no error in any valid document of the corpus', () => {
    for (const name of readdirSync(new URL('valid/', V1))) {
      const found = findingsOf(read(`valid/${name}`, V1));
      expect(errorKeys(found), name).toEqual([]);
    }
  });

  it('LAY-L1c warns about an unknown type that the base document already holds, and offers no fix', () => {
    const doc = document(JSON.parse(read('panel-type-unknown.json')));
    const [fresh] = validateLayout(doc, catalogue);
    expect(fresh).toMatchObject({ severity: 'error', hint: { didYouMean: ['caw.health'] } });
    expect(fresh?.fix).toEqual([{ op: 'replace', path: '/panels/a/use', value: 'caw.health' }]);
    const kept = validateLayout(doc, catalogue, { base: doc });
    expect(kept).toMatchObject([{ severity: 'warning', code: 'panel_type_unknown' }]);
    expect(kept[0]?.fix).toBeUndefined();
    expect(validateLayout(doc, catalogue, { base: DEFAULT_LAYOUT })[0]?.severity).toBe('error');
  });

  it('LAY-L1c gives no fix when two types are as near', () => {
    const doc = sample(leaf('a'), { a: { use: 'caw.healts', config: {} } });
    const two = createStaticCatalogue([fact('caw.health'), fact('caw.hearts')]);
    const [finding] = validateLayout(doc, two);
    expect(finding?.hint).toEqual({ didYouMean: ['caw.health', 'caw.hearts'] });
    expect(finding?.fix).toBeUndefined();
  });

  it('LAY-L1c drops a fix that would add an error', () => {
    // the near type allows one instance and the layout already has one
    const doc = sample(split('row', leaf('a'), leaf('b')), {
      a: { use: 'caw.projects', config: {} },
      b: { use: 'caw.project', config: {} },
    });
    const found = validateLayout(doc, catalogue);
    expect(located(found)).toEqual([['panel_type_unknown', '/panels/b/use']]);
    expect(found[0]?.fix).toBeUndefined();
  });

  it('LAY-L1c puts the panel path in front of what checkConfig of the port reports, and certifies its fix', () => {
    const checked = fact('demo.checked', {
      checkConfig: (config) =>
        Object.keys(config).map((name) =>
          makeFinding('config_invalid', `/${name}`, {
            fix:
              name === 'good'
                ? [{ op: 'remove', path: '/good' }]
                : [{ op: 'replace', path: `/${name}`, value: 'still wrong' }],
          }),
        ),
    });
    const doc = sample(leaf('a'), { a: { use: 'demo.checked', config: { good: 1, stuck: 2 } } });
    const found = validateLayout(doc, createStaticCatalogue([checked]));
    expect(located(found)).toEqual([
      ['config_invalid', '/panels/a/config/good'],
      ['config_invalid', '/panels/a/config/stuck'],
    ]);
    expect(found[0]?.fix).toEqual([{ op: 'remove', path: '/panels/a/config/good' }]);
    expect(found[1]?.fix).toBeUndefined();
  });

  it('LAY-L1c answers a finding, not a throw, when the catalogue code of a panel fails', () => {
    const broken = fact('demo.broken', {
      checkConfig: () => {
        throw new Error('private detail');
      },
      bindingOf: () => {
        throw new Error('private detail');
      },
    });
    const found = validateLayout(
      sample(leaf('a'), { a: { use: 'demo.broken', config: {} } }),
      createStaticCatalogue([broken]),
    );
    expect(located(found)).toEqual([['config_invalid', '/panels/a/config']]);
    expect(JSON.stringify(found)).not.toContain('private detail');
  });

  it('LAY-L1c checks the config of a parked panel but not its binding', () => {
    const doc = sample(split('row', leaf('p'), leaf('t')), {
      p: { use: 'caw.projects', config: {} },
      t: { use: 'caw.terminal', config: {} },
      parked: { use: 'caw.terminal', config: {} },
      bad: { use: 'caw.terminal', config: { bind: 'nope' } },
    });
    expect(located(validateLayout(doc, catalogue))).toEqual([
      ['config_invalid', '/panels/bad/config/bind'],
      ['panel_unplaced', '/panels/bad'],
      ['panel_unplaced', '/panels/parked'],
    ]);
  });

  it('LAY-L1c counts a tab group once toward the visible terminals', () => {
    const tabs = (active: string, ...items: string[]): LayoutNode => ({ type: 'tabs', active, items });
    const panels = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((id) => [id, slotTerminal(id)]));
    const two = split('column', tabs('a', 'a', 'b'), tabs('c', 'c', 'd'));
    const { e, ...four } = panels;
    expect(validateLayout(sample(two, four), catalogue)).toEqual([]);
    const three = split('column', tabs('a', 'a', 'b'), tabs('c', 'c', 'd'), leaf('e'));
    const found = validateLayout(sample(three, { ...four, e }), catalogue);
    expect(located(found)).toEqual([['terminals_visible_limit', '/root']]);
    expect(found[0]?.hint).toEqual({ maxVisible: 2, panels: ['a', 'c', 'e'] });
  });

  it('LAY-L1c refuses two tabs that follow the same session', () => {
    const root: LayoutNode = { type: 'tabs', active: 'a', items: ['a', 'b', 'p'] };
    const doc = sample(root, {
      a: { use: 'caw.terminal', config: {} },
      b: { use: 'caw.terminal', config: {} },
      p: { use: 'caw.projects', config: {} },
    });
    // the project list is a hidden tab here, so nothing visible can start a session
    expect(located(validateLayout(doc, catalogue))).toEqual([
      ['terminal_bind_duplicate', '/panels/b/config'],
      ['no_session_entry', '/panels/a'],
    ]);
  });

  it('LAY-L1c warns when no visible panel can start or resume a session', () => {
    const root = split('row', leaf('t'), leaf('h'));
    const selected = { use: 'caw.terminal', config: { bind: 'selected' } };
    const warned = (panels: Record<string, unknown>, node = root): string[] =>
      validateLayout(sample(node, panels), catalogue).map((f) => f.code);
    expect(warned({ t: selected, h: health })).toEqual(['no_session_entry']);
    expect(warned({ t: selected, h: { use: 'caw.projects', config: {} } })).toEqual([]);
    expect(warned({ t: slotTerminal('a'), h: health })).toEqual([]);
    // a parked project list is not visible
    expect(warned({ t: selected, h: health, p: { use: 'caw.projects', config: {} } })).toEqual([
      'no_session_entry',
      'panel_unplaced',
    ]);
    // the active tab is visible
    const tabbed = split('row', leaf('t'), { type: 'tabs', active: 'p', items: ['h', 'p'] });
    expect(warned({ t: selected, h: health, p: { use: 'caw.projects', config: {} } }, tabbed)).toEqual([]);
    const off = createStaticCatalogue([
      ...BOOTSTRAP_PANEL_FACTS.filter((entry) => entry.id !== 'caw.projects'),
      fact('caw.projects', { available: false, reason: 'disabled', sessionEntry: true }),
    ]);
    const doc = sample(root, { t: selected, h: { use: 'caw.projects', config: {} } });
    expect(validateLayout(doc, off).map((f) => f.code)).toEqual(['panel_type_unavailable', 'no_session_entry']);
  });

  it('LAY-L1c says which titles have no Vietnamese text', () => {
    const doc = document({
      schema: 'caw.layout/1',
      id: 'sample',
      title: { en: 'A', vi: 'B' },
      description: { en: 'C' },
      root: leaf('a'),
      panels: { a: { ...health, title: { en: 'D' } } },
    });
    expect(located(validateLayout(doc, catalogue))).toEqual([
      ['i18n_missing', '/description'],
      ['i18n_missing', '/panels/a/title'],
    ]);
  });

  it('LAY-L1c validates the result of the operations', () => {
    const added = applyOps(
      DEFAULT_LAYOUT,
      [{ op: 'add', use: 'caw.terminal', beside: 'terminal', side: 'right' }],
      catalogue,
    );
    if (!added.ok) throw new Error('refused');
    expect(located(validateLayout(added.doc, catalogue)).filter(([code]) => code !== 'i18n_missing')).toEqual([
      ['terminal_bind_duplicate', '/panels/terminal-2/config'],
      ['min_width_overflow', '/root'],
    ]);
  });

  it('LAY-L1c returns a bounded list', () => {
    const parked = Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [`p${String(i)}`, { use: 'caw.nothing-like-it', config: {} }]),
    );
    const doc = { ...DEFAULT_LAYOUT, panels: { ...DEFAULT_LAYOUT.panels, ...parked } };
    expect(validateLayout(doc, catalogue)).toHaveLength(FINDINGS_MAX);
  });

  it('LAY-L1c validates 24 panels at depth 6 in under 50 ms', () => {
    const ids = Array.from({ length: MAX_PANELS }, (_, i) => `p${String(i)}`);
    // five nested splits above the leaves: four panels and the next split on each level, eight panels at the bottom
    let root = split('column', ...ids.slice(16).map(leaf));
    for (let level = 0; level < 4; level += 1) {
      root = split(level % 2 === 0 ? 'row' : 'column', root, ...ids.slice(level * 4, level * 4 + 4).map(leaf));
    }
    // the two terminals are one above the other
    const panels = Object.fromEntries(ids.map((id, i) => [id, i === 4 || i === 5 ? slotTerminal(id) : health]));
    const doc = sample(root, panels);
    expect(depthOf(doc.root)).toBe(MAX_DEPTH);
    expect(errorKeys(validateLayout(doc, catalogue))).toEqual([]);
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now();
      validateLayout(doc, catalogue);
      return performance.now() - start;
    });
    // the best of five: the machine is shared, the bound is about the work
    expect(Math.min(...times)).toBeLessThan(50);
  });
});
