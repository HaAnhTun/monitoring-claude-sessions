// What "the same layout" means to the scorer (design G3 5.4), and the predicates a task with many right answers is judged by.
// Both are pure. The normal form drops what a person does not see as the arrangement (ids, titles, notes, minimum sizes,
// settings left at their default) and keeps what they do: the tree, the order, the shares and the settings. It is itself a
// layout-like value, so it can be normalized again.
import { BUILTIN_PANELS, type JsonValue, type PanelDefinition } from '@mcs/shared/layout';
import { z } from 'zod';

const TERMINAL = 'caw.terminal';
/** Weights become shares in steps of 1/20. */
const STEPS = 20;
/** The screen the predicates about places and sizes are judged on. */
const VIEW = { width: 1440, height: 900 };

export type SizeLike = { readonly weight: number } | { readonly px: number };

export type NodeLike =
  | { readonly type: 'panel'; readonly id: string }
  | { readonly type: 'tabs'; readonly active: string; readonly items: readonly string[] }
  | {
      readonly type: 'split';
      readonly dir: 'row' | 'column';
      readonly children: readonly { readonly size: SizeLike; readonly node: NodeLike }[];
    };

export interface PanelLike {
  readonly use: string;
  readonly config?: Readonly<Record<string, JsonValue>> | undefined;
}

/** A layout document, or the normal form of one. */
export interface LayoutLike {
  readonly root: NodeLike;
  readonly panels: Readonly<Record<string, PanelLike>>;
}

export interface NormalPanel {
  readonly use: string;
  readonly config: Readonly<Record<string, JsonValue>>;
}

export interface NormalLayout {
  readonly root: NodeLike;
  /** By `<type>#<n>`: the placed panels in the order of the tree, then the hidden ones. */
  readonly panels: Readonly<Record<string, NormalPanel>>;
}

/** JSON with sorted keys: equal values give equal text. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${stable(inner)}`).join(',')}}`;
}

function withoutDefaults(panel: PanelLike, definitions: ReadonlyMap<string, PanelDefinition>): NormalPanel {
  const fields = definitions.get(panel.use)?.fields ?? [];
  const defaults = new Map(fields.map((field) => [field.key, stable(field.default)]));
  const config = Object.entries(panel.config ?? {})
    .filter(([key, value]) => defaults.get(key) !== stable(value))
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return { use: panel.use, config: Object.fromEntries(config) };
}

/**
 * The shares of the weights of one split, each a step of 1/20, which add up to one: the largest remainders take the steps
 * that rounding down leaves. That keeps the shares of shares the same.
 */
function shares(weights: readonly number[]): number[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) return weights.map(() => 0);
  // the small term keeps a share that is a whole step from being read as just below it
  const exact = weights.map((weight) => (weight / total) * STEPS + 1e-9);
  const steps = exact.map(Math.floor);
  const left = STEPS - steps.reduce((sum, step) => sum + step, 0);
  const byRemainder = exact
    .map((value, at) => ({ at, remainder: value - Math.floor(value) }))
    .sort((a, b) => (Math.abs(a.remainder - b.remainder) < 1e-6 ? a.at - b.at : b.remainder - a.remainder));
  for (const { at } of byRemainder.slice(0, left)) steps[at] = (steps[at] ?? 0) + 1;
  return steps.map((step) => step / STEPS);
}

export function normalizeLayout(doc: LayoutLike, definitions: readonly PanelDefinition[]): NormalLayout {
  const byType = new Map(definitions.map((definition) => [`caw.${definition.id}`, definition]));
  const names = new Map<string, string>();
  const counts = new Map<string, number>();
  const panels: Record<string, NormalPanel> = {};
  const name = (id: string): string => {
    const known = names.get(id);
    if (known !== undefined) return known;
    const panel = doc.panels[id];
    if (panel === undefined) return id;
    const count = (counts.get(panel.use) ?? 0) + 1;
    counts.set(panel.use, count);
    const given = `${panel.use}#${String(count)}`;
    names.set(id, given);
    panels[given] = withoutDefaults(panel, byType);
    return given;
  };
  const walk = (node: NodeLike): NodeLike => {
    if (node.type === 'panel') return { type: 'panel', id: name(node.id) };
    if (node.type === 'tabs') {
      const items = node.items.map(name);
      return { type: 'tabs', active: name(node.active), items };
    }
    const weights = shares(node.children.flatMap((child) => ('weight' in child.size ? [child.size.weight] : [])));
    let next = 0;
    const children = node.children.map((child) => ({
      size: 'px' in child.size ? { px: child.size.px } : { weight: weights[next++] ?? 0 },
      node: walk(child.node),
    }));
    return { type: 'split', dir: node.dir, children };
  };
  const root = walk(doc.root);
  // the hidden panels, in an order their ids cannot change
  const hidden = Object.entries(doc.panels)
    .filter(([id]) => !names.has(id))
    .map(([id, panel]) => ({ id, key: stable(withoutDefaults(panel, byType)) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const { id } of hidden) name(id);
  return { root, panels };
}

function nodesEqual(a: NodeLike, b: NodeLike, tolerance: number): boolean {
  if (a.type === 'panel') return b.type === 'panel' && a.id === b.id;
  if (a.type === 'tabs') return b.type === 'tabs' && a.active === b.active && stable(a.items) === stable(b.items);
  if (b.type !== 'split' || a.dir !== b.dir || a.children.length !== b.children.length) return false;
  return a.children.every((child, at) => {
    const other = b.children[at];
    if (other === undefined) return false;
    const sizes =
      'px' in child.size
        ? 'px' in other.size && child.size.px === other.size.px
        : 'weight' in other.size && Math.abs(child.size.weight - other.size.weight) <= tolerance + 1e-9;
    return sizes && nodesEqual(child.node, other.node, tolerance);
  });
}

/** Equal trees and panels, with every share within `tolerance`. Both sides are normal forms. */
export function layoutsEqual(a: NormalLayout, b: NormalLayout, tolerance: number): boolean {
  return stable(a.panels) === stable(b.panels) && nodesEqual(a.root, b.root, tolerance);
}

// ---- the predicates

const Use = z.string().min(1);
const pair = <const T extends string>(is: T) => z.strictObject({ is: z.literal(is), a: Use, b: Use });
const one = <const T extends string>(is: T) => z.strictObject({ is: z.literal(is), use: Use });

const SimpleConstraintSchema = z.discriminatedUnion('is', [
  /** At least `n` panels of the type are placed. */
  z.strictObject({ is: z.literal('has'), use: Use, n: z.int().min(1).default(1) }),
  /** No panel of the type is placed or hidden. */
  one('absent'),
  pair('leftOf'),
  pair('rightOf'),
  pair('above'),
  pair('below'),
  pair('sameTabs'),
  one('visible'),
  one('hidden'),
  /** The settings of the panels of the type, and their number, are what they were. */
  one('unchanged'),
  /** The visible panels of the type take more of the screen than before. */
  one('grown'),
  z.strictObject({ is: z.literal('terminalsVisible'), max: z.int().min(0) }),
  z.strictObject({ is: z.literal('config'), use: Use, key: z.string().min(1), value: z.json() }),
  z.strictObject({ is: z.literal('maxPlaced'), n: z.int().min(1) }),
  z.strictObject({ is: z.literal('only'), uses: z.array(Use).min(1) }),
]);

export const ConstraintSchema = z.union([
  SimpleConstraintSchema,
  z.strictObject({ is: z.literal('anyOf'), of: z.array(SimpleConstraintSchema).min(1) }),
]);
export type Constraint = z.input<typeof ConstraintSchema>;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface Placed {
  readonly use: string;
  readonly box: Box;
  readonly visible: boolean;
  /** The tab group, when the panel is in one. */
  readonly group: number | null;
}

/** Where every placed panel sits on the judging screen. */
function placed(layout: LayoutLike): Placed[] {
  const out: Placed[] = [];
  let groups = 0;
  const add = (id: string, box: Box, visible: boolean, group: number | null): void => {
    out.push({ use: layout.panels[id]?.use ?? '', box, visible, group });
  };
  const walk = (node: NodeLike, box: Box): void => {
    if (node.type === 'panel') {
      add(node.id, box, true, null);
      return;
    }
    if (node.type === 'tabs') {
      groups += 1;
      for (const id of node.items) add(id, box, id === node.active, groups);
      return;
    }
    const along = node.dir === 'row' ? box.width : box.height;
    const fixed = node.children.reduce((sum, child) => sum + ('px' in child.size ? child.size.px : 0), 0);
    const weights = node.children.reduce((sum, child) => sum + ('weight' in child.size ? child.size.weight : 0), 0);
    let at = 0;
    for (const child of node.children) {
      const length =
        'px' in child.size
          ? child.size.px
          : (Math.max(0, along - fixed) * child.size.weight) / (weights > 0 ? weights : 1);
      walk(
        child.node,
        node.dir === 'row'
          ? { x: box.x + at, y: box.y, width: length, height: box.height }
          : { x: box.x, y: box.y + at, width: box.width, height: length },
      );
      at += length;
    }
  };
  walk(layout.root, { x: 0, y: 0, ...VIEW });
  return out;
}

const of = (panels: readonly Placed[], use: string): Placed[] => panels.filter((panel) => panel.use === use);
const area = (panels: readonly Placed[]): number =>
  panels.filter((panel) => panel.visible).reduce((sum, panel) => sum + panel.box.width * panel.box.height, 0);

/** Some panel of `a` and some panel of `b` for which `test` holds. */
function some(panels: readonly Placed[], a: string, b: string, test: (a: Placed, b: Placed) => boolean): boolean {
  return of(panels, a).some((first) => of(panels, b).some((second) => test(first, second)));
}

const leftOf = (a: Placed, b: Placed): boolean => a.box.x + a.box.width <= b.box.x + 0.5;
const above = (a: Placed, b: Placed): boolean => a.box.y + a.box.height <= b.box.y + 0.5;

const defaultOf = (use: string, key: string): unknown =>
  BUILTIN_PANELS.find((definition) => `caw.${definition.id}` === use)?.fields.find((field) => field.key === key)
    ?.default;

/** The panels of a type, as their settings, in any order. */
function settingsOf(layout: NormalLayout, use: string): string {
  return stable(
    Object.values(layout.panels)
      .filter((panel) => panel.use === use)
      .map((panel) => stable(panel.config))
      .sort(),
  );
}

function holds(constraint: z.output<typeof ConstraintSchema>, after: NormalLayout, before: NormalLayout): boolean {
  const panels = placed(after);
  switch (constraint.is) {
    case 'has':
      return of(panels, constraint.use).length >= constraint.n;
    case 'absent':
      return !Object.values(after.panels).some((panel) => panel.use === constraint.use);
    case 'leftOf':
      return some(panels, constraint.a, constraint.b, leftOf);
    case 'rightOf':
      return some(panels, constraint.a, constraint.b, (a, b) => leftOf(b, a));
    case 'above':
      return some(panels, constraint.a, constraint.b, above);
    case 'below':
      return some(panels, constraint.a, constraint.b, (a, b) => above(b, a));
    case 'sameTabs':
      return some(panels, constraint.a, constraint.b, (a, b) => a.group !== null && a.group === b.group);
    case 'visible':
      return of(panels, constraint.use).some((panel) => panel.visible);
    case 'hidden':
      return !of(panels, constraint.use).some((panel) => panel.visible);
    case 'unchanged':
      return settingsOf(after, constraint.use) === settingsOf(before, constraint.use);
    case 'grown':
      return area(of(panels, constraint.use)) > area(of(placed(before), constraint.use)) + 1;
    case 'terminalsVisible':
      return of(panels, TERMINAL).filter((panel) => panel.visible).length <= constraint.max;
    case 'config': {
      // a setting at its default is not kept in the normal form, so an absent one reads as the default
      const fallback = defaultOf(constraint.use, constraint.key);
      return Object.values(after.panels).some(
        (panel) =>
          panel.use === constraint.use && stable(panel.config[constraint.key] ?? fallback) === stable(constraint.value),
      );
    }
    case 'maxPlaced':
      return panels.length <= constraint.n;
    case 'only':
      return panels.every((panel) => constraint.uses.includes(panel.use));
    case 'anyOf':
      return constraint.of.some((inner) => holds(inner, after, before));
  }
}

/** The constraints that do not hold for `after`, a change of `before`. */
export function unmet(constraints: readonly Constraint[], after: NormalLayout, before: NormalLayout): Constraint[] {
  return constraints.filter((constraint) => !holds(ConstraintSchema.parse(constraint), after, before));
}
