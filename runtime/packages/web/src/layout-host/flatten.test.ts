// LH-13: the one narrow rule. Below 900 px the whole layout is one tab group in document order; above it nothing changes.
import { DEFAULT_LAYOUT, NARROW_MAX_WIDTH_PX, type LayoutNode } from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { MIXED, NESTED } from './__fixtures__/layouts.ts';
import { NARROW_QUERY } from './constants.ts';
import { flattenForNarrow } from './flatten.ts';

describe('flattenForNarrow', () => {
  it('starts at the width at which the verdict of verify takes the one group', () => {
    expect(NARROW_QUERY).toBe(`(max-width: ${String(NARROW_MAX_WIDTH_PX)}px)`);
  });

  it('changes nothing in a wide window', () => {
    for (const doc of [DEFAULT_LAYOUT, MIXED, NESTED]) expect(flattenForNarrow(doc.root, false)).toBe(doc.root);
  });

  it('makes one tab group of every panel in document order, whatever the splits and tabs say', () => {
    expect(flattenForNarrow(MIXED.root, true)).toEqual({
      type: 'tabs',
      active: 'projects',
      items: ['projects', 'agent-a', 'monitor', 'activity', 'errors'],
    });
    expect(flattenForNarrow(NESTED.root, true)).toEqual({
      type: 'tabs',
      active: 'agent-a',
      items: ['agent-a', 'agent-b', 'tasks', 'usage', 'health'],
    });
  });

  it('leaves a single panel without a tab group', () => {
    const one: LayoutNode = { type: 'panel', id: 'a' };
    expect(flattenForNarrow(one, true)).toEqual(one);
  });

  it('is the same when applied twice', () => {
    const once = flattenForNarrow(MIXED.root, true);
    expect(flattenForNarrow(once, true)).toEqual(once);
  });
});
