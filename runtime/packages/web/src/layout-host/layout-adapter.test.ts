// LH-12: the rules A1 to A9 of the adapter from the layout document to the render tree (ADR 0125), on fixture layouts.
import { DEFAULT_LAYOUT, type LayoutDocument } from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { ALL_FIXED, LOOKALIKE, MIXED, NESTED, WEIGHTS } from './__fixtures__/layouts.ts';
import {
  activeItem,
  resolveSizes,
  toRenderTree,
  type AdapterContext,
  type RenderChild,
  type RenderGroupNode,
  type RenderNode,
} from './layout-adapter.ts';

/** The floors of the types, as the definitions of the registry give them. */
const FLOORS: Record<string, { w: number; h: number }> = {
  'caw.terminal': { w: 600, h: 240 },
  'caw.monitor': { w: 280, h: 160 },
};

function contextOf(doc: LayoutDocument, documentKey = 'h1'): AdapterContext {
  return {
    documentKey,
    minOf: (id, axis) => FLOORS[doc.panels[id]?.use ?? '']?.[axis] ?? 0,
    titleOf: (id) => `Title ${id}`,
  };
}

const treeOf = (doc: LayoutDocument): RenderNode => toRenderTree(doc.root, contextOf(doc));

function groupOf(node: RenderNode | undefined): RenderGroupNode {
  if (node?.kind !== 'group') throw new Error('not a group');
  return node;
}

function groups(node: RenderNode): RenderGroupNode[] {
  return node.kind === 'group' ? [node, ...node.children.flatMap((child) => groups(child.node))] : [];
}

const childrenOf = (node: RenderNode): RenderChild[] => groups(node).flatMap((group) => group.children);

describe('toRenderTree', () => {
  it('maps the built-in default: the fixed column keeps its pixels, the only weighted child has no size', () => {
    expect(treeOf(DEFAULT_LAYOUT)).toEqual({
      kind: 'group',
      key: 'h1:root',
      path: 'root',
      orientation: 'horizontal',
      weighted: false,
      children: [
        {
          id: 'projects',
          title: 'Title projects',
          defaultSize: '320px',
          minSize: '240px',
          resizeBehavior: 'preserve-pixel-size',
          node: { kind: 'panel', id: 'projects' },
        },
        {
          id: 'terminal',
          title: 'Title terminal',
          minSize: '600px',
          resizeBehavior: 'preserve-relative-size',
          node: { kind: 'panel', id: 'terminal' },
        },
      ],
    });
  });

  it('writes a weight as the percentage string of its share among the weights (A1)', () => {
    const root = groupOf(treeOf(WEIGHTS));
    expect(root.children.map((child) => child.defaultSize)).toEqual(['37.5', '62.5']);
    expect(root.weighted).toBe(false);
  });

  it('keeps the shares of three equal weights short', () => {
    const doc: LayoutDocument = {
      ...WEIGHTS,
      root: {
        type: 'split',
        dir: 'row',
        children: ['a', 'b', 'c'].map((id) => ({ size: { weight: 1 }, node: { type: 'panel', id } })),
      },
    };
    expect(groupOf(treeOf(doc)).children.map((child) => child.defaultSize)).toEqual(['33.333', '33.333', '33.333']);
  });

  it('never passes a number as a size (A1)', () => {
    for (const doc of [DEFAULT_LAYOUT, MIXED, WEIGHTS, NESTED, ALL_FIXED]) {
      for (const child of childrenOf(treeOf(doc))) {
        for (const size of [child.defaultSize, child.minSize]) {
          if (size !== undefined) expect(size).toMatch(/^\d+(\.\d+)?(px)?$/);
        }
      }
    }
  });

  it('turns a row into a horizontal group and a column into a vertical one (A2)', () => {
    expect(groups(treeOf(NESTED)).map((group) => group.orientation)).toEqual(['horizontal', 'vertical', 'horizontal']);
  });

  it('gives weights beside a fixed child no size when they are equal, and asks for the measured length otherwise (A3)', () => {
    const root = groupOf(treeOf(MIXED));
    expect(root.weighted).toBe(true);
    expect(
      root.children.map(({ defaultSize, weight, resizeBehavior }) => [defaultSize, weight, resizeBehavior]),
    ).toEqual([
      ['320px', undefined, 'preserve-pixel-size'],
      [undefined, 5, 'preserve-relative-size'],
      [undefined, 3, 'preserve-relative-size'],
    ]);
  });

  it('keeps the last child of a group of fixed sizes relative, so the group has one that takes the rest (A3)', () => {
    expect(
      groupOf(treeOf(ALL_FIXED)).children.map(({ defaultSize, resizeBehavior }) => [defaultSize, resizeBehavior]),
    ).toEqual([
      ['300px', 'preserve-pixel-size'],
      [undefined, 'preserve-relative-size'],
    ]);
  });

  it('names a child by its anchor: the panel, the first tab, the first panel of a split (A4)', () => {
    expect(childrenOf(treeOf(MIXED)).map((child) => child.id)).toEqual([
      'projects',
      'agent-a',
      's.monitor',
      'monitor',
      'activity',
    ]);
    expect(childrenOf(treeOf(NESTED)).map((child) => child.id)).toEqual([
      'agent-a',
      's.agent-b',
      's.agent-b',
      'usage',
      'agent-b',
      'tasks',
    ]);
  });

  it('has ids that are unique inside every group, also beside a panel named like a split (A4)', () => {
    for (const doc of [MIXED, NESTED, LOOKALIKE]) {
      for (const group of groups(treeOf(doc))) {
        const ids = group.children.map((child) => child.id);
        expect(new Set(ids).size, ids.join()).toBe(ids.length);
      }
    }
  });

  it('titles a child after its anchor panel', () => {
    expect(groupOf(treeOf(MIXED)).children.map((child) => child.title)).toEqual([
      'Title projects',
      'Title agent-a',
      'Title monitor',
    ]);
  });

  it('takes the minimum of the document, else that of the type along the axis of the group (A5)', () => {
    const [row, column] = groups(treeOf(MIXED));
    // the column beside the terminal is as wide as its widest panel (the monitor, 280)
    expect(row?.children.map((child) => child.minSize)).toEqual(['240px', '600px', '280px']);
    // in the column: the 120 of the document before the 160 of the type; the tabs have none
    expect(column?.children.map((child) => child.minSize)).toEqual(['120px', undefined]);
  });

  it('adds the minimums of a split along its own axis and takes the largest across it (A5)', () => {
    const [outer, column] = groups(treeOf(NESTED));
    // across the outer row: the nested row needs its terminal (600), which is wider than the tabs
    expect(outer?.children.map((child) => child.minSize)).toEqual(['600px', '600px']);
    // down the column: the nested row is as high as its highest panel (the terminal, 240)
    expect(column?.children.map((child) => child.minSize)).toEqual(['240px', undefined]);
  });

  it('keys a group by the document and the path of its split (A6)', () => {
    expect(groups(treeOf(NESTED)).map((group) => [group.key, group.path])).toEqual([
      ['h1:root', 'root'],
      ['h1:root.1', 'root.1'],
      ['h1:root.1.0', 'root.1.0'],
    ]);
    expect(groupOf(toRenderTree(NESTED.root, contextOf(NESTED, 'h2'))).key).toBe('h2:root');
  });

  it('makes one tabs node of a tabs node, with the titles and the active item of the document (A9)', () => {
    const column = groupOf(groupOf(treeOf(MIXED)).children[2]?.node);
    expect(column.children[1]?.node).toEqual({
      kind: 'tabs',
      id: 'activity',
      active: 'errors',
      items: [
        { id: 'activity', title: 'Title activity' },
        { id: 'errors', title: 'Title errors' },
      ],
    });
  });

  it('maps a root that is one panel', () => {
    expect(toRenderTree({ type: 'panel', id: 'a' }, contextOf(WEIGHTS))).toEqual({ kind: 'panel', id: 'a' });
  });
});

describe('resolveSizes', () => {
  const children = groupOf(treeOf(MIXED)).children;

  it('turns every size into its share of the measured length, so the shares add to 100 (A3)', () => {
    // 1600 is the length of the group without its separators: 320px is 20 percent of it, and 5 to 3 share the rest
    expect(resolveSizes(children, 1600)).toEqual({ projects: 20, 'agent-a': 50, 's.monitor': 30 });
  });

  it('gives what the fixed child leaves to a child that was told no size, as in the built-in layout', () => {
    const builtin = groupOf(treeOf(DEFAULT_LAYOUT)).children;
    expect(resolveSizes(builtin, 1600)).toEqual({ projects: 20, terminal: 80 });
  });

  it.each([
    ['not measured yet', 0],
    ['no number', Number.NaN],
    ['no length at all', Number.POSITIVE_INFINITY],
    ['as short as the fixed child', 320],
    ['shorter than the fixed child', 100],
  ])('answers nothing for a length that is %s', (_name, lengthPx) => {
    expect(resolveSizes(children, lengthPx)).toBeUndefined();
  });
});

describe('activeItem', () => {
  const tabs = {
    kind: 'tabs',
    id: 'a',
    active: 'b',
    items: [
      { id: 'a', title: 'A' },
      { id: 'b', title: 'B' },
    ],
  } as const;

  it('is the active item of the document until the person picks another', () => {
    expect(activeItem(tabs, new Map())).toBe('b');
    expect(activeItem(tabs, new Map([['a', 'a']]))).toBe('a');
  });

  it('ignores a pick that the group does not hold', () => {
    expect(activeItem(tabs, new Map([['a', 'gone']]))).toBe('b');
  });
});
