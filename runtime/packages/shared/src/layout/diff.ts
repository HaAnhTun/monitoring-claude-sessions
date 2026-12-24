// What changed between two layouts, in the words of the operations. For display only: the apply path uses the operations
// themselves, and which panel "moved" is a reading of two pictures, not a record of what was done.
import { z } from 'zod';

import type { LayoutDocument, PanelInstance } from './document.ts';
import { PanelInstanceIdSchema } from './ids.ts';
import { isPlainObject } from './json.ts';
import { MAX_OPS_PER_BATCH } from './limits.ts';
import { walkNodes, type VisitedNode } from './tree.ts';

export const LAYOUT_CHANGE_KINDS = [
  'removed',
  'added',
  'hidden',
  'shown',
  'moved',
  'resized',
  'configured',
  'retitled',
] as const;
export type LayoutChangeKind = (typeof LAYOUT_CHANGE_KINDS)[number];

export const LayoutChangeSchema = z
  .strictObject({ kind: z.enum(LAYOUT_CHANGE_KINDS), panel: PanelInstanceIdSchema })
  .meta({ id: 'LayoutChange' });
export type LayoutChange = z.infer<typeof LayoutChangeSchema>;

/** Changes one proposal holds at most: a batch of `set` ops can give two each. */
export const CHANGES_MAX = 2 * MAX_OPS_PER_BATCH;

const VERBS: Readonly<Record<LayoutChangeKind, string>> = {
  removed: 'removed',
  added: 'added',
  hidden: 'hid',
  shown: 'showed',
  moved: 'moved',
  resized: 'resized',
  configured: 'configured',
  retitled: 'retitled',
};

/** English lines for the CLI; a browser localizes from the list. */
export function describeChanges(changes: readonly LayoutChange[]): string[] {
  return changes.map(({ kind, panel }) => `${VERBS[kind]} ${panel}`);
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((item: unknown, i) => sameJson(item, b[i]));
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]))
  );
}

const leaves = (doc: LayoutDocument): Map<string, VisitedNode> =>
  new Map(
    walkNodes(doc.root).flatMap((at): [string, VisitedNode][] => {
      if (at.node.type === 'panel') return [[at.node.id, at]];
      return at.node.type === 'tabs' ? at.node.items.map((id) => [id, at]) : [];
    }),
  );

/** How `a` sits to `b`: in the same tab group, or before or after it along the split that parts them. */
function relation(a: VisitedNode, b: VisitedNode): string {
  for (const [level, step] of a.ancestors.entries()) {
    const other = b.ancestors[level];
    if (other === undefined) break;
    if (step.index !== other.index) return `${step.split.dir} ${step.index < other.index ? 'before' : 'after'}`;
  }
  return 'tab';
}

/**
 * The panels that moved: those of most pairs whose relation changed, then again for the pairs that are left. Two panels that
 * only traded places are both named.
 */
function movedPanels(
  ids: readonly string[],
  before: ReadonlyMap<string, VisitedNode>,
  after: ReadonlyMap<string, VisitedNode>,
): Set<string> {
  const pairs: [string, string][] = [];
  for (const [i, a] of ids.entries()) {
    for (const b of ids.slice(i + 1)) {
      const [a0, b0, a1, b1] = [before.get(a), before.get(b), after.get(a), after.get(b)];
      if (a0 === undefined || b0 === undefined || a1 === undefined || b1 === undefined) continue;
      if (relation(a0, b0) !== relation(a1, b1)) pairs.push([a, b]);
    }
  }
  const moved = new Set<string>();
  let left = pairs;
  while (left.length > 0) {
    const degrees = new Map<string, number>();
    for (const id of left.flat()) degrees.set(id, (degrees.get(id) ?? 0) + 1);
    const most = Math.max(...degrees.values());
    for (const [id, degree] of degrees) if (degree === most) moved.add(id);
    left = left.filter(([a, b]) => !moved.has(a) && !moved.has(b));
  }
  return moved;
}

/** The sizes above a leaf, its own entry last, and the shape of the splits that give them a meaning. */
function entries(at: VisitedNode): { shape: unknown; sizes: unknown[] } {
  return {
    shape: at.ancestors.map(({ split, index }) => [split.dir, index, split.children.length]),
    sizes: at.ancestors.map(({ split, index }) => {
      const child = split.children[index];
      return [child?.size, child?.min ?? null];
    }),
  };
}

/** The entry of the leaf itself changed, or a group above it was resized while the splits stayed as they were. */
function resized(before: VisitedNode, after: VisitedNode): boolean {
  const a = entries(before);
  const b = entries(after);
  if (!sameJson(a.sizes.at(-1) ?? null, b.sizes.at(-1) ?? null)) return true;
  return sameJson(a.shape, b.shape) && !sameJson(a.sizes, b.sizes);
}

/** A replacement of the whole document, or the effect of a batch, as one list. */
export function diffLayouts(a: LayoutDocument, b: LayoutDocument): LayoutChange[] {
  const found: Record<LayoutChangeKind, string[]> = {
    removed: [],
    added: [],
    hidden: [],
    shown: [],
    moved: [],
    resized: [],
    configured: [],
    retitled: [],
  };
  const instance = (doc: LayoutDocument, id: string): PanelInstance | undefined =>
    Object.hasOwn(doc.panels, id) ? doc.panels[id] : undefined;
  const before = leaves(a);
  const after = leaves(b);
  const kept: string[] = [];
  for (const id of [...new Set([...Object.keys(a.panels), ...Object.keys(b.panels)])].sort()) {
    const was = instance(a, id);
    const is = instance(b, id);
    // another type under the same id is another panel
    if (was !== undefined && was.use === is?.use) kept.push(id);
    else {
      if (was !== undefined) found.removed.push(id);
      if (is !== undefined) found.added.push(id);
    }
  }
  const moved = movedPanels(
    kept.filter((id) => before.has(id) && after.has(id)),
    before,
    after,
  );
  for (const id of kept) {
    const was = before.get(id);
    const is = after.get(id);
    if (was !== undefined && is === undefined) found.hidden.push(id);
    if (was === undefined && is !== undefined) found.shown.push(id);
    if (moved.has(id)) found.moved.push(id);
    else if (was !== undefined && is !== undefined && resized(was, is)) found.resized.push(id);
    if (!sameJson(instance(a, id)?.config, instance(b, id)?.config)) found.configured.push(id);
    if (!sameJson(instance(a, id)?.title, instance(b, id)?.title)) found.retitled.push(id);
  }
  return LAYOUT_CHANGE_KINDS.flatMap((kind) => found[kind].map((panel) => ({ kind, panel })));
}
