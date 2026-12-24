import { describe, expect, it } from 'vitest';

import type { LayoutNode } from './document.ts';
import { collapse, depthOf, locate, mapTree, placedIds, placements, roundWeight, walkNodes } from './tree.ts';

const panel = (id: string): LayoutNode => ({ type: 'panel', id });
const size = { weight: 1 };

const tree: LayoutNode = {
  type: 'split',
  dir: 'row',
  children: [
    { size, node: panel('a') },
    {
      size,
      node: {
        type: 'split',
        dir: 'column',
        children: [
          { size, node: { type: 'tabs', active: 'b', items: ['b', 'c'] } },
          { size, node: panel('a') },
        ],
      },
    },
  ],
};

describe('layout tree', () => {
  it('lists the placed ids in document order, once each, and every placement with its path', () => {
    expect(placedIds(tree)).toEqual(['a', 'b', 'c']);
    expect(placements(tree).map((p) => [p.id, p.path.join('/')])).toEqual([
      ['a', 'root/children/0/node/id'],
      ['b', 'root/children/1/node/children/0/node/items/0'],
      ['c', 'root/children/1/node/children/0/node/items/1'],
      ['a', 'root/children/1/node/children/1/node/id'],
    ]);
    expect(walkNodes(tree).map((n) => [n.node.type, n.depth])).toEqual([
      ['split', 1],
      ['panel', 2],
      ['split', 2],
      ['tabs', 3],
      ['panel', 3],
    ]);
  });

  it('measures depth in nodes, without recursion', () => {
    expect(depthOf(panel('a'))).toBe(1);
    expect(depthOf(tree)).toBe(3);
    let deep = panel('a');
    for (let i = 0; i < 50_000; i += 1) deep = { type: 'split', dir: 'row', children: [{ size, node: deep }] };
    expect(depthOf(deep)).toBe(50_001);
  });

  it('locates a panel with the splits above it', () => {
    const found = locate(tree, 'c');
    expect(found?.node.type).toBe('tabs');
    expect(found?.path).toEqual(['root', 'children', 1, 'node', 'children', 0, 'node']);
    expect(found?.ancestors.map((a) => [a.split.dir, a.index])).toEqual([
      ['row', 1],
      ['column', 0],
    ]);
    expect(locate(tree, 'a')?.ancestors).toHaveLength(1);
    expect(locate(tree, 'z')).toBeUndefined();
  });

  it('maps the tree bottom up without touching the input', () => {
    const before = JSON.stringify(tree);
    const renamed = mapTree(tree, (node) => (node.type === 'panel' ? { ...node, id: `${node.id}-x` } : node));
    expect(placedIds(renamed)).toEqual(['a-x', 'b', 'c']);
    expect(JSON.stringify(tree)).toBe(before);
  });

  it('collapses trivial parents', () => {
    const lonely: LayoutNode = {
      type: 'split',
      dir: 'row',
      children: [
        { size, node: { type: 'tabs', active: 'z', items: ['a'] } },
        { size, node: { type: 'split', dir: 'column', children: [] } },
      ],
    };
    expect(collapse(lonely)).toEqual(panel('a'));
    expect(collapse({ type: 'tabs', active: 'a', items: [] })).toBeUndefined();
    expect(collapse({ type: 'tabs', active: 'z', items: ['a', 'b'] })).toEqual({
      type: 'tabs',
      active: 'a',
      items: ['a', 'b'],
    });
    expect(collapse(tree)).toEqual(tree);
  });

  it('rounds a weight to three decimals and never to zero', () => {
    expect(roundWeight(1.23456)).toBe(1.235);
    expect(roundWeight(0.00001)).toBe(0.001);
    expect(roundWeight(3)).toBe(3);
  });
});
