import { describe, expect, it } from 'vitest';

import type { LayoutDocument, LayoutNode } from './document.ts';
import { MAX_DEPTH } from './limits.ts';
import { parseLayoutValue } from './parse.ts';
import { checkStructure } from './structure.ts';

const size = { weight: 1 };
const panel = (id: string): LayoutNode => ({ type: 'panel', id });

function document(root: LayoutNode, ids: readonly string[]): LayoutDocument {
  return {
    schema: 'caw.layout/1',
    id: 'sample',
    title: 'Sample',
    narrow: 'tabs',
    root,
    panels: Object.fromEntries(ids.map((id) => [id, { use: 'caw.health', config: {} }])),
  };
}

/** A tree of `depth` node levels, with tabs at the deepest level. */
function tower(depth: number): { root: LayoutNode; ids: string[] } {
  const ids = ['t0', 't1'];
  let root: LayoutNode = { type: 'tabs', active: 't0', items: ['t0', 't1'] };
  for (let level = 2; level <= depth; level += 1) {
    const id = `p${String(level)}`;
    ids.push(id);
    root = {
      type: 'split',
      dir: 'row',
      children: [
        { size, node: root },
        { size, node: panel(id) },
      ],
    };
  }
  return { root, ids };
}

describe('layout structure', () => {
  it('LAY-L1a accepts a document at the maximum depth, through the whole parse', () => {
    const { root, ids } = tower(MAX_DEPTH);
    const parsed = parseLayoutValue(document(root, ids));
    expect(parsed.ok ? [] : parsed.findings).toEqual([]);
    expect(checkStructure(document(root, ids))).toEqual([]);
  });

  it('LAY-L1a answers layout_depth, not json_too_deep, one level past the maximum', () => {
    const { root, ids } = tower(MAX_DEPTH + 1);
    const parsed = parseLayoutValue(document(root, ids));
    expect(parsed.ok).toBe(true);
    expect(checkStructure(document(root, ids)).map((f) => [f.code, f.path])).toEqual([['layout_depth', '/root']]);
  });

  it('LAY-L1a names the exact path of each structure finding', () => {
    const root: LayoutNode = {
      type: 'split',
      dir: 'row',
      children: [
        { size: { px: 100 }, min: { px: 200 }, node: panel('a') },
        { size, node: { type: 'tabs', active: 'x', items: ['a', 'gone'] } },
      ],
    };
    expect(checkStructure(document(root, ['a', 'parked'])).map((f) => [f.code, f.path])).toEqual([
      ['panel_id_duplicate', '/root/children/1/node/items/0'],
      ['panel_ref_missing', '/root/children/1/node/items/1'],
      ['size_below_min', '/root/children/0/size'],
      ['tabs_active_invalid', '/root/children/1/node/active'],
      ['panel_unplaced', '/panels/parked'],
    ]);
  });

  it('LAY-L1a calls a tree that places nothing root_empty', () => {
    const empty = document({ type: 'split', dir: 'row', children: [] }, []);
    expect(checkStructure(empty).map((f) => f.code)).toEqual(['root_empty']);
  });
});
