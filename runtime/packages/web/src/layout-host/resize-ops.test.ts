// LH-25 (the pure part): the resize operations of one split from the sizes a renderer measured, and the dry run that refuses
// what the document cannot hold exactly.
import { applyOps, type LayoutDocument, type LayoutNode, type SplitNode } from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { addressesOf, planResize, resizeOpsFor, type ChildSize } from './resize-ops.ts';

const panel = (id: string): LayoutNode => ({ type: 'panel', id });
const weighted = (weight: number, node: LayoutNode) => ({ size: { weight }, node });
const fixed = (px: number, node: LayoutNode) => ({ size: { px }, node });

function documentOf(root: SplitNode): LayoutDocument {
  const ids = ['one', 'two', 'three', 'four'];
  return {
    schema: 'caw.layout/1',
    id: 'default',
    title: 'FIXTURE',
    narrow: 'tabs',
    root,
    panels: Object.fromEntries(
      ids
        .filter((id) => JSON.stringify(root).includes(`"${id}"`))
        .map((id) => [id, { use: 'caw.monitor', config: {} }]),
    ),
  };
}

const row = (...children: SplitNode['children']): SplitNode => ({ type: 'split', dir: 'row', children });
const sizes = (...entries: [number, number][]): ChildSize[] =>
  entries.map(([asPercentage, inPixels]) => ({ asPercentage, inPixels }));

describe('addressesOf (LH-25)', () => {
  it('names a panel by itself, a tab group by its first item and a nested split by a leaf with the levels up', () => {
    const split = row(
      weighted(1, panel('one')),
      weighted(1, { type: 'tabs', active: 'three', items: ['two', 'three'] }),
      weighted(1, {
        type: 'split',
        dir: 'column',
        children: [
          weighted(1, {
            type: 'split',
            dir: 'row',
            children: [weighted(1, panel('four')), weighted(1, panel('five'))],
          }),
          weighted(1, panel('six')),
        ],
      }),
    );
    expect(addressesOf(split)).toEqual([
      { panel: 'one', up: 0 },
      { panel: 'two', up: 0 },
      { panel: 'four', up: 2 },
    ]);
  });
});

describe('resizeOpsFor (LH-25)', () => {
  const three = row(weighted(1, panel('one')), weighted(1, panel('two')), weighted(1, panel('three')));

  it('rewrites every weight of the split from the percentages, rounded to two decimals', () => {
    expect(resizeOpsFor(three, sizes([43.33349, 520], [23.33318, 280], [33.33333, 400]))).toEqual([
      { op: 'resize', panel: 'one', size: { weight: 43.33 } },
      { op: 'resize', panel: 'two', size: { weight: 23.33 } },
      { op: 'resize', panel: 'three', size: { weight: 33.33 } },
    ]);
  });

  it('emits nothing while every child is within half a point', () => {
    expect(resizeOpsFor(three, sizes([33.7, 404], [32.9, 395], [33.4, 401]))).toEqual([]);
  });

  it('rounds a px child to whole pixels and leaves the weights alone while their shares stay', () => {
    const split = row(fixed(320, panel('one')), weighted(1, panel('two')));
    expect(resizeOpsFor(split, sizes([30, 400.4], [70, 930]))).toEqual([
      { op: 'resize', panel: 'one', size: { px: 400 } },
    ]);
  });

  it('emits nothing for a px child that moved by less than two pixels', () => {
    const split = row(fixed(320, panel('one')), weighted(1, panel('two')));
    expect(resizeOpsFor(split, sizes([24, 321.4], [76, 1012]))).toEqual([]);
  });

  it('compares the weights as shares of the room the weights have, beside a px child', () => {
    const split = row(fixed(320, panel('one')), weighted(3, panel('two')), weighted(1, panel('three')));
    expect(resizeOpsFor(split, sizes([20, 320], [60, 960], [20, 320]))).toEqual([]);
    expect(resizeOpsFor(split, sizes([20, 320], [50, 800], [30, 480]))).toEqual([
      { op: 'resize', panel: 'two', size: { weight: 50 } },
      { op: 'resize', panel: 'three', size: { weight: 30 } },
    ]);
  });

  it('addresses a nested split with up', () => {
    const split = row(
      weighted(1, panel('one')),
      weighted(1, {
        type: 'split',
        dir: 'column',
        children: [weighted(1, panel('two')), weighted(1, panel('three'))],
      }),
    );
    expect(resizeOpsFor(split, sizes([60, 720], [40, 480]))).toEqual([
      { op: 'resize', panel: 'one', size: { weight: 60 } },
      { op: 'resize', panel: 'two', size: { weight: 40 }, up: 1 },
    ]);
  });

  it('emits nothing when the sizes are not one per child', () => {
    expect(resizeOpsFor(three, sizes([50, 600], [50, 600]))).toEqual([]);
  });
});

describe('planResize: the dry run (LH-25)', () => {
  const nested = row(
    fixed(320, panel('one')),
    weighted(1, {
      type: 'split',
      dir: 'column',
      children: [weighted(1, panel('two')), weighted(1, panel('three'))],
    }),
    weighted(1, panel('four')),
  );
  const doc = documentOf(nested);

  it('finds the split by the addresses of its children and plans ops that keep the dragged proportions', () => {
    const measured = sizes([20, 320], [50, 800], [30, 480]);
    const plan = planResize(doc, addressesOf(nested), measured);
    expect(plan.status).toBe('ops');
    if (plan.status !== 'ops') return;
    const applied = applyOps(doc, plan.ops);
    expect(applied.ok).toBe(true);
    if (!applied.ok || applied.doc.root.type !== 'split') return;
    expect(applied.doc.root.children.map((child) => child.size)).toEqual([{ px: 320 }, { weight: 50 }, { weight: 30 }]);
  });

  it('says nothing when the sizes are those of the document', () => {
    expect(planResize(doc, addressesOf(nested), sizes([20, 320], [40, 640], [40, 640]))).toEqual({
      status: 'nothing',
    });
  });

  it('says gone when the document no longer holds that split', () => {
    const other = documentOf(row(weighted(1, panel('one')), weighted(1, panel('two'))));
    expect(planResize(other, addressesOf(nested), sizes([20, 320], [50, 800], [30, 480]))).toEqual({
      status: 'gone',
    });
  });

  it.each([
    ['a px size under what a layout can hold', sizes([2, 30], [49, 800], [49, 800])],
    ['a weight that rounds to nothing', sizes([20, 320], [0, 0], [80, 1280])],
  ])('refuses %s', (_case, measured) => {
    expect(planResize(doc, addressesOf(nested), measured)).toEqual({ status: 'inexact' });
  });

  it('refuses a px size under the minimum of the child', () => {
    const split = row({ size: { px: 320 }, min: { px: 300 }, node: panel('one') }, weighted(1, panel('two')));
    expect(planResize(documentOf(split), addressesOf(split), sizes([15, 200], [85, 1100]))).toEqual({
      status: 'inexact',
    });
  });
});
