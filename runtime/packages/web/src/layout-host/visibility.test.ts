// LH-15 (ADR 0126): the one visibility policy of the layout host, as pure rules. A shown panel is mounted and a hidden one is
// not (no pool, no linger), at most two terminals are shown, one session is shown once, and a panel that is switched off or
// only framed by a preview holds no terminal.
import type { PanelBinding } from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { MAX_VISIBLE_TERMINALS } from './constants.ts';
import type { RenderNode } from './layout-adapter.ts';
import { shownPanels, visibilityOf, type PanelFacts } from './visibility.ts';

const panel = (id: string): RenderNode => ({ kind: 'panel', id });
const tabs = (ids: string[], active = ids[0] ?? ''): RenderNode => ({
  kind: 'tabs',
  id: ids[0] ?? '',
  active,
  items: ids.map((id) => ({ id, title: id })),
});
const group = (...nodes: RenderNode[]): RenderNode => ({
  kind: 'group',
  key: 'g',
  path: 'root',
  orientation: 'horizontal',
  weighted: false,
  children: nodes.map((node, index) => ({
    id: `c${String(index)}`,
    title: '',
    resizeBehavior: 'preserve-relative-size',
    node,
  })),
});

const data: PanelFacts = { terminal: false, binding: null, inert: false };
const terminal = (binding: PanelBinding | null): PanelFacts => ({ terminal: true, binding, inert: false });
const selected = terminal({ kind: 'selected' });
const slot = (name: string): PanelFacts => terminal({ kind: 'slot', slot: name });

function verdicts(facts: Readonly<Record<string, PanelFacts>>, off: readonly string[] = []) {
  const found = visibilityOf(
    Object.keys(facts),
    (id) => facts[id] ?? data,
    (id) => off.includes(id),
  );
  return Object.fromEntries(found);
}

describe('LH-15 shown panels', () => {
  it('names every panel of the splits and only the active item of a tab group, in document order', () => {
    const tree = group(panel('a'), tabs(['b', 'c'], 'c'), group(panel('d'), tabs(['e', 'f'])));
    expect(shownPanels(tree, new Map())).toEqual(['a', 'c', 'd', 'e']);
    // the pick of the person goes before the active item of the document
    expect(shownPanels(tree, new Map([['e', 'f']]))).toEqual(['a', 'c', 'd', 'f']);
  });
});

describe('LH-15 the policy', () => {
  it('mounts every shown panel and knows nothing of a hidden one', () => {
    expect(verdicts({ a: data, b: selected })).toEqual({ a: 'mounted', b: 'mounted' });
    expect(verdicts({})).toEqual({});
  });

  it(`shows at most ${String(MAX_VISIBLE_TERMINALS)} terminals, the first ones of the document`, () => {
    expect(MAX_VISIBLE_TERMINALS).toBe(2);
    expect(verdicts({ a: selected, b: slot('a'), c: slot('b'), d: data })).toEqual({
      a: 'mounted',
      b: 'mounted',
      c: 'terminal_cap',
      d: 'mounted',
    });
  });

  it('refuses a second terminal of the same session', () => {
    expect(verdicts({ a: selected, b: selected })).toEqual({ a: 'mounted', b: 'duplicate_session' });
    expect(verdicts({ a: slot('x'), b: slot('x'), c: slot('y') })).toEqual({
      a: 'mounted',
      b: 'duplicate_session',
      c: 'mounted',
    });
    // a terminal that says no session collides with none
    expect(verdicts({ a: terminal(null), b: terminal(null) })).toEqual({ a: 'mounted', b: 'mounted' });
  });

  it('leaves a switched off panel out of the count of terminals and of sessions', () => {
    expect(verdicts({ a: selected, b: selected, c: slot('a') }, ['a'])).toEqual({
      a: 'off',
      b: 'mounted',
      c: 'mounted',
    });
  });

  it('holds nothing for a panel that a preview only frames', () => {
    const framed: PanelFacts = { ...selected, inert: true };
    expect(verdicts({ a: framed, b: framed, c: framed, d: selected })).toEqual({
      a: 'inert',
      b: 'inert',
      c: 'inert',
      d: 'mounted',
    });
  });
});
