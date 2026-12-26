// FIXTURE: invented data for tests (packages/shared/test/fixtures/layout/v1).
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { DEFAULT_LAYOUT } from './builtin.ts';
import { BOOTSTRAP_PANEL_FACTS } from './builtin-facts.ts';
import { createStaticCatalogue } from './catalogue.ts';
import type { LayoutDocument, LayoutNode, SplitChild } from './document.ts';
import { parseLayoutValue } from './parse.ts';
import { validateLayout } from './validate.ts';
import { REFERENCE_WIDTH_PX, minWidthPx } from './width.ts';

const catalogue = createStaticCatalogue([
  ...BOOTSTRAP_PANEL_FACTS,
  {
    id: 'caw.health',
    available: true,
    single: false,
    sessionClass: false,
    sessionEntry: false,
    minWidthPx: null,
    permissions: [],
    bindingOf: () => null,
    defaultConfig: () => ({}),
  },
]);
const V1 = new URL('../../test/fixtures/layout/v1/valid/', import.meta.url);

function document(value: unknown): LayoutDocument {
  const parsed = parseLayoutValue(value);
  if (!parsed.ok) throw new Error(`the document does not parse: ${JSON.stringify(parsed.findings)}`);
  return parsed.doc;
}

const fixture = (name: string): LayoutDocument => document(JSON.parse(readFileSync(new URL(name, V1), 'utf8')));

const panel = (id: string): LayoutNode => ({ type: 'panel', id });
const child = (node: LayoutNode, min?: number): SplitChild => ({
  size: { weight: 1 },
  ...(min === undefined ? {} : { min: { px: min } }),
  node,
});
const row = (...children: SplitChild[]): LayoutNode => ({ type: 'split', dir: 'row', children });
const column = (...children: SplitChild[]): LayoutNode => ({ type: 'split', dir: 'column', children });

/** Every id that starts with `t` is a terminal on a slot of its own, every other one a panel with no floor. */
function sample(root: LayoutNode, ids: readonly string[]): LayoutDocument {
  const terminal = (slot: string) => ({ use: 'caw.terminal', config: { bind: 'slot', slot } });
  return document({
    schema: 'caw.layout/1',
    id: 'sample',
    title: 'Sample',
    root,
    panels: Object.fromEntries(
      ids.map((id) => [id, id.startsWith('t') ? terminal(id) : { use: 'caw.health', config: {} }]),
    ),
  });
}

const overflow = (doc: LayoutDocument): [string, unknown][] =>
  validateLayout(doc, catalogue)
    .filter((f) => f.code === 'min_width_overflow')
    .map((f) => [f.path, f.hint?.['minWidthPx']]);

describe('layout minimum width', () => {
  it('LAY-L1c has the reference width of 1024 px', () => {
    expect(REFERENCE_WIDTH_PX).toBe(1_024);
  });

  it('LAY-L1c gives the minimum width of the corpus documents', () => {
    const goldens: [string, number][] = [
      // projects holds at least 240 px, the terminal 600
      ['default.json', 840],
      // two terminals in a column (600) beside the monitor (its own min of 280)
      ['four-agents.json', 880],
      ['panel-root.json', 0],
    ];
    for (const [name, width] of goldens) expect(minWidthPx(fixture(name), catalogue), name).toBe(width);
    expect(minWidthPx(DEFAULT_LAYOUT, catalogue)).toBe(840);
  });

  it('LAY-L1c sums a row, takes the widest of a column and of a tab group', () => {
    const tabs: LayoutNode = { type: 'tabs', active: 'a', items: ['a', 't1'] };
    const doc = sample(row(child(column(child(tabs, 900), child(panel('b'))), 100), child(panel('c'), 50)), [
      'a',
      'b',
      'c',
      't1',
    ]);
    // the min of a child of a column is a height, so the 900 does not count; the hidden terminal tab does
    expect(minWidthPx(doc, catalogue)).toBe(650);
    const root = doc.root.type === 'split' ? doc.root.children[0]?.node : undefined;
    expect(minWidthPx(doc, catalogue, root)).toBe(600);
  });

  it('LAY-L1c accepts a row of exactly the reference width and refuses one pixel more', () => {
    const at = (min: number): LayoutDocument => sample(row(child(panel('a'), min), child(panel('t1'))), ['a', 't1']);
    expect(overflow(at(424))).toEqual([]);
    expect(overflow(at(425))).toEqual([['/root', 1_025]]);
    const [finding] = validateLayout(at(425), catalogue);
    expect(finding).toMatchObject({ severity: 'error', hint: { referenceWidthPx: 1_024 } });
    expect(finding?.fix).toBeUndefined();
  });

  it('LAY-L1c reports the outermost row that does not fit, and each separate one', () => {
    const wide = (left: string, right: string): LayoutNode => row(child(panel(left), 600), child(panel(right), 600));
    const nested = sample(column(child(row(child(wide('a', 'b')), child(panel('c')))), child(panel('d'))), [
      'a',
      'b',
      'c',
      'd',
    ]);
    expect(overflow(nested)).toEqual([['/root/children/0/node', 1_200]]);
    const twice = sample(column(child(wide('a', 'b')), child(wide('c', 'd'))), ['a', 'b', 'c', 'd']);
    expect(overflow(twice)).toEqual([
      ['/root/children/0/node', 1_200],
      ['/root/children/1/node', 1_200],
    ]);
  });

  it('AUD-96 names the columns of a row that is too wide, the panels that set each width and the px to free', () => {
    // a and b set nothing by themselves: the columns take their width from the min of the child or from a terminal
    const inner = column(child(row(child(panel('t1')), child(panel('b'), 280))), child(panel('c')));
    const side: LayoutNode = { type: 'tabs', active: 'd', items: ['d', 't2'] };
    const doc = sample(row(child(panel('a')), child(inner), child(side)), ['a', 'b', 'c', 'd', 't1', 't2']);
    const [finding] = validateLayout(doc, catalogue).filter((f) => f.code === 'min_width_overflow');
    expect(finding?.hint).toEqual({
      minWidthPx: 1_480,
      referenceWidthPx: 1_024,
      overPx: 456,
      columns: ['a 0', 't1+b 880', 't2 600'],
    });
  });

  it('AUD-96 does not name a panel that adds no width to the panels beside it', () => {
    const beside = row(child(panel('a')), child(panel('t1')));
    const none = row(child(panel('b')), child(panel('c')));
    const doc = sample(row(child(beside), child(none, 500)), ['a', 'b', 'c', 't1']);
    const [finding] = validateLayout(doc, catalogue).filter((f) => f.code === 'min_width_overflow');
    expect(finding?.hint?.['columns']).toEqual(['t1 600', 'b 500']);
  });
});
