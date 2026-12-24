import { describe, expect, it } from 'vitest';

import { applyOps } from './apply-ops.ts';
import { DEFAULT_LAYOUT } from './builtin.ts';
import { CHANGES_MAX, LayoutChangeSchema, describeChanges, diffLayouts, type LayoutChange } from './diff.ts';
import type { LayoutDocument } from './document.ts';
import { MAX_OPS_PER_BATCH, MAX_PANELS } from './limits.ts';
import type { LayoutOp } from './ops.ts';

const base: LayoutDocument = {
  schema: 'caw.layout/1',
  id: 'base',
  title: 'Base',
  narrow: 'tabs',
  root: {
    type: 'split',
    dir: 'column',
    children: [
      {
        size: { weight: 3 },
        node: {
          type: 'split',
          dir: 'row',
          children: [
            { size: { px: 320 }, node: { type: 'panel', id: 'projects' } },
            { size: { weight: 1 }, node: { type: 'panel', id: 'terminal' } },
          ],
        },
      },
      { size: { px: 220 }, node: { type: 'panel', id: 'tokens' } },
    ],
  },
  panels: {
    projects: { use: 'caw.projects', config: {} },
    terminal: { use: 'caw.terminal', config: { bind: 'selected' } },
    tokens: { use: 'caw.tokens.usage', config: { range: '24h' } },
  },
};

function after(...ops: LayoutOp[]): LayoutDocument {
  const result = applyOps(base, ops);
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result.findings)}`);
  return result.doc;
}

const change = (kind: LayoutChange['kind'], panel: string): LayoutChange => ({ kind, panel });

describe('diffLayouts', () => {
  it('LAY-L1b finds nothing between equal documents, or between two nestings of the same picture', () => {
    expect(diffLayouts(base, base)).toEqual([]);
    expect(diffLayouts(DEFAULT_LAYOUT, DEFAULT_LAYOUT)).toEqual([]);
  });

  it('LAY-L1b names added, removed, hidden and shown panels', () => {
    expect(diffLayouts(base, after({ op: 'add', use: 'caw.health', side: 'right' }))).toEqual([
      change('added', 'health'),
    ]);
    expect(diffLayouts(base, after({ op: 'remove', panel: 'tokens' }))).toEqual([change('removed', 'tokens')]);
    const hidden = after({ op: 'hide', panel: 'tokens' });
    expect(diffLayouts(base, hidden)).toEqual([change('hidden', 'tokens')]);
    expect(diffLayouts(hidden, base)).toEqual([change('shown', 'tokens')]);
  });

  it('LAY-L1b names the panel that moved, not the ones it moved past', () => {
    expect(diffLayouts(base, after({ op: 'move', panel: 'tokens', beside: 'terminal', side: 'right' }))).toEqual([
      change('moved', 'tokens'),
    ]);
    expect(diffLayouts(base, after({ op: 'move', panel: 'tokens', into: 'terminal' }))).toEqual([
      change('moved', 'tokens'),
    ]);
  });

  it('LAY-L1b names both panels of a swap', () => {
    expect(diffLayouts(base, after({ op: 'move', panel: 'projects', beside: 'terminal', side: 'right' }))).toEqual([
      change('moved', 'projects'),
      change('moved', 'terminal'),
    ]);
  });

  it('LAY-L1b names a resize, and every panel of a resized group', () => {
    expect(diffLayouts(base, after({ op: 'resize', panel: 'tokens', size: { px: 300 } }))).toEqual([
      change('resized', 'tokens'),
    ]);
    expect(diffLayouts(base, after({ op: 'resize', panel: 'terminal', size: { weight: 9 }, up: 1 }))).toEqual([
      change('resized', 'projects'),
      change('resized', 'terminal'),
    ]);
  });

  it('LAY-L1b names a config and a title change, and a changed type as removed and added', () => {
    const set = after({ op: 'set', panel: 'tokens', config: { range: '7d' }, title: 'Week' });
    expect(diffLayouts(base, set)).toEqual([change('configured', 'tokens'), change('retitled', 'tokens')]);
    const swapped: LayoutDocument = {
      ...base,
      panels: { ...base.panels, tokens: { use: 'caw.health', config: {} } },
    };
    expect(diffLayouts(base, swapped)).toEqual([change('removed', 'tokens'), change('added', 'tokens')]);
  });

  it('LAY-L1b writes one English line per change', () => {
    expect(describeChanges([change('moved', 'tokens'), change('hidden', 'terminal')])).toEqual([
      'moved tokens',
      'hid terminal',
    ]);
  });

  it('LAY-L1b has a strict change schema with room for a whole batch', () => {
    expect(LayoutChangeSchema.safeParse(change('added', 'a')).success).toBe(true);
    expect(LayoutChangeSchema.safeParse({ ...change('added', 'a'), extra: 1 }).success).toBe(false);
    expect(LayoutChangeSchema.safeParse({ kind: 'renamed', panel: 'a' }).success).toBe(false);
    // a `set` can change the config and the title; a replacement can touch every panel in several ways
    expect(CHANGES_MAX).toBeGreaterThanOrEqual(2 * MAX_OPS_PER_BATCH);
    expect(CHANGES_MAX).toBeGreaterThanOrEqual(5 * MAX_PANELS);
  });
});
