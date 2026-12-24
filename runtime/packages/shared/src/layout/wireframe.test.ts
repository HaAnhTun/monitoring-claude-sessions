// FIXTURE: invented data for tests (packages/shared/test/fixtures/layout/v1 and wireframes).
import { readFileSync, readdirSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { DEFAULT_LAYOUT } from './builtin.ts';
import type { LayoutDocument, LayoutNode } from './document.ts';
import { MAX_PANELS } from './limits.ts';
import { parseLayoutText } from './parse.ts';
import { renderWireframe } from './wireframe.ts';

const V1 = new URL('../../test/fixtures/layout/v1/valid/', import.meta.url);
const WIREFRAMES = new URL('../../test/fixtures/layout/wireframes/', import.meta.url);

const VIEWPORTS = [
  { w: 1440, h: 900, cols: 72, rows: 18 },
  { w: 1024, h: 768, cols: 52, rows: 14 },
];
const FIXTURES: [string, URL][] = [
  ['default', V1],
  ['four-agents', V1],
  ['tabs-root', V1],
  ['panel-root', V1],
  ['parked', WIREFRAMES],
  ['crowded', WIREFRAMES],
];

function load(name: string, base: URL): LayoutDocument {
  const parsed = parseLayoutText(readFileSync(new URL(`${name}.json`, base), 'utf8'));
  if (!parsed.ok) throw new Error(`the fixture does not parse: ${JSON.stringify(parsed.findings)}`);
  return parsed.doc;
}

const ASCII = /^[\x20-\x7e\n]*$/;

function bounded(text: string, cols: number): void {
  expect(text).toMatch(ASCII);
  expect(text.endsWith('\n')).toBe(true);
  for (const line of text.split('\n')) {
    expect(line.length).toBeLessThanOrEqual(cols);
    expect(line).toBe(line.trimEnd());
  }
}

describe('layout wireframe', () => {
  it('LAY-L1c draws the default layout at 1440x900', () => {
    const edge = `+${'-'.repeat(14)}+${'-'.repeat(55)}+`;
    const empty = `|${' '.repeat(14)}|${' '.repeat(55)}|`;
    const label = `|projects      |terminal${' '.repeat(47)}|`;
    const lines = [edge, label, ...Array.from({ length: 15 }, () => empty), edge];
    expect(renderWireframe(DEFAULT_LAYOUT)).toBe(`${lines.join('\n')}\n`);
  });

  it('LAY-L1c matches the wireframe goldens at 1440x900 and 1024x768', () => {
    const goldens: string[] = [];
    for (const [name, base] of FIXTURES) {
      for (const { w, h, cols } of VIEWPORTS) {
        const file = `${name}.${String(w)}x${String(h)}.txt`;
        const text = renderWireframe(load(name, base), { viewport: { w, h } });
        expect(text, file).toBe(readFileSync(new URL(file, WIREFRAMES), 'utf8'));
        bounded(text, cols);
        goldens.push(file);
      }
    }
    expect(readdirSync(WIREFRAMES).filter((name) => name.endsWith('.txt'))).toEqual(goldens.sort());
  });

  it('LAY-L1c has as many lines as the preset has rows', () => {
    for (const { w, h, rows } of VIEWPORTS) {
      const text = renderWireframe(DEFAULT_LAYOUT, { viewport: { w, h } });
      expect(text.split('\n')).toHaveLength(rows + 1);
    }
  });

  it('LAY-L1c takes titles from titleOf, falls back to the id and keeps the output ASCII', () => {
    const text = renderWireframe(DEFAULT_LAYOUT, {
      titleOf: (id) => (id === 'projects' ? String.fromCodePoint(0x110, 0x2603, 0x1b, 0x0a, 0x78) : ''),
    });
    expect(text.split('\n')[1]).toContain('|D???x ');
    expect(text.split('\n')[1]).toContain('|terminal ');
    bounded(text, 72);
  });

  it('LAY-L1c stays bounded for any viewport and grid', () => {
    for (const viewport of [
      { w: 1, h: 1 },
      { w: 800, h: 600 },
      { w: 100_000, h: 3 },
      { w: -5, h: Number.NaN },
    ]) {
      bounded(renderWireframe(DEFAULT_LAYOUT, { viewport }), 160);
    }
    bounded(renderWireframe(DEFAULT_LAYOUT, { cols: 1, rows: 1 }), 16);
    bounded(renderWireframe(DEFAULT_LAYOUT, { cols: 1e9, rows: 1e9 }), 160);
  });

  it('LAY-L1c draws 24 panels, however they are nested, within the width', () => {
    const ids = Array.from({ length: MAX_PANELS }, (_, i) => `panel-number-${String(i)}`);
    const leaves = (from: number, to: number): { size: { px: number }; node: LayoutNode }[] =>
      ids.slice(from, to).map((id) => ({ size: { px: 4_000 }, node: { type: 'panel', id } }));
    const doc: LayoutDocument = {
      ...DEFAULT_LAYOUT,
      root: {
        type: 'split',
        dir: 'row',
        children: [
          { size: { weight: 0.001 }, node: { type: 'split', dir: 'row', children: leaves(0, 12) } },
          { size: { weight: 1_000 }, node: { type: 'split', dir: 'row', children: leaves(12, 24) } },
        ],
      },
      panels: Object.fromEntries(ids.map((id) => [id, { use: 'caw.health', config: {} }])),
    };
    bounded(renderWireframe(doc), 72);
    bounded(renderWireframe(doc, { viewport: { w: 1024, h: 768 } }), 52);
  });
});
