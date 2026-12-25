// The layout document as the tree the renderer draws (ADR 0125, rules A1 to A9 of the design). Pure: it imports no component
// and no splitter library, so its output is what the fixture tests compare.
import type { LayoutNode, SplitChild, SplitNode } from '@mcs/shared/layout';

/** The width or the height. */
export type Axis = 'w' | 'h';

export interface AdapterContext {
  /**
   * Names the tree without the amounts of its sizes. The sizes of a group are defaults only, so only a change other than
   * sizes mounts the groups anew (A6).
   */
  readonly documentKey: string;
  /** The smallest size of the type of a panel along an axis, in CSS pixels; 0 for none (A5). */
  readonly minOf: (panelId: string, axis: Axis) => number;
  readonly titleOf: (panelId: string) => string;
}

export interface RenderPanelNode {
  readonly kind: 'panel';
  readonly id: string;
}

export interface RenderTabsNode {
  readonly kind: 'tabs';
  /** The first item. */
  readonly id: string;
  /** The active item of the document. */
  readonly active: string;
  readonly items: readonly { readonly id: string; readonly title: string }[];
}

export interface RenderChild {
  /** The anchor of the node, unique in its group (A4). */
  readonly id: string;
  /** The title of the anchor panel, for the name of a separator. */
  readonly title: string;
  /** A string with its unit, or a percentage without one; a number would be read as pixels (A1). */
  readonly defaultSize?: string;
  readonly minSize?: string;
  readonly resizeBehavior: 'preserve-pixel-size' | 'preserve-relative-size';
  /** The weight of a child whose share is known only from the measured length of its group (`resolveSizes`). */
  readonly weight?: number;
  readonly node: RenderNode;
}

export interface RenderGroupNode {
  readonly kind: 'group';
  readonly key: string;
  /** Where the split stands in the document: `root`, `root.1`. */
  readonly path: string;
  readonly orientation: 'horizontal' | 'vertical';
  /** Weighted children beside fixed ones: their shares are set once the group is measured. */
  readonly weighted: boolean;
  readonly children: readonly RenderChild[];
}

export type RenderNode = RenderPanelNode | RenderTabsNode | RenderGroupNode;

/** The panel a node is named after: itself, the first tab, the first panel of a split. */
function anchorPanel(node: LayoutNode): string {
  if (node.type === 'panel') return node.id;
  if (node.type === 'tabs') return node.items[0] ?? '';
  const [first] = node.children;
  return first === undefined ? '' : anchorPanel(first.node);
}

/** A dot is in no panel id, so a split never has the id of a panel beside it. */
const childId = (node: LayoutNode): string => (node.type === 'split' ? `s.${anchorPanel(node)}` : anchorPanel(node));

/** What a node needs along an axis: the sum along the axis of a split, the largest across it and among tabs. */
function contentMin(node: LayoutNode, axis: Axis, ctx: AdapterContext): number {
  if (node.type === 'panel') return ctx.minOf(node.id, axis);
  if (node.type === 'tabs') return Math.max(0, ...node.items.map((id) => ctx.minOf(id, axis)));
  const along = (node.dir === 'row') === (axis === 'w');
  if (!along) return Math.max(0, ...node.children.map((child) => contentMin(child.node, axis, ctx)));
  return node.children.reduce((sum, child) => sum + childMin(child, axis, ctx), 0);
}

/** The minimum of a child along the axis of its split: that of the document, else that of what it holds. */
const childMin = (child: SplitChild, axis: Axis, ctx: AdapterContext): number =>
  child.min?.px ?? contentMin(child.node, axis, ctx);

const percent = (share: number): string => String(Math.round(share * 100_000) / 1_000);

function groupOf(split: SplitNode, path: string, ctx: AdapterContext): RenderGroupNode {
  const axis: Axis = split.dir === 'row' ? 'w' : 'h';
  const weights = split.children.flatMap((child) => ('weight' in child.size ? [child.size.weight] : []));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const fixed = weights.length < split.children.length;
  const equal = weights.every((weight) => weight === weights[0]);

  const children = split.children.map((child, index): RenderChild => {
    const { size, node } = child;
    const min = childMin(child, axis, ctx);
    const base = {
      id: childId(node),
      title: ctx.titleOf(anchorPanel(node)),
      ...(min > 0 ? { minSize: `${String(min)}px` } : {}),
      resizeBehavior: 'preserve-relative-size' as const,
      node: renderNode(node, `${path}.${String(index)}`, ctx),
    };
    if ('px' in size) {
      // a group needs one child that follows its size: among fixed sizes only, the last one takes what is left
      if (weights.length === 0 && index === split.children.length - 1) return base;
      return { ...base, defaultSize: `${String(size.px)}px`, resizeBehavior: 'preserve-pixel-size' };
    }
    if (!fixed) return { ...base, defaultSize: percent(size.weight / total) };
    // equal weights share what the fixed children leave without being told; percentages beside pixels would not add to 100
    return equal ? base : { ...base, weight: size.weight };
  });

  return {
    kind: 'group',
    key: `${ctx.documentKey}:${path}`,
    path,
    orientation: split.dir === 'row' ? 'horizontal' : 'vertical',
    weighted: children.some((child) => child.weight !== undefined),
    children,
  };
}

function renderNode(node: LayoutNode, path: string, ctx: AdapterContext): RenderNode {
  switch (node.type) {
    case 'panel':
      return { kind: 'panel', id: node.id };
    case 'tabs':
      return {
        kind: 'tabs',
        id: anchorPanel(node),
        active: node.active,
        items: node.items.map((id) => ({ id, title: ctx.titleOf(id) })),
      };
    case 'split':
      return groupOf(node, path, ctx);
  }
}

export function toRenderTree(node: LayoutNode, ctx: AdapterContext): RenderNode {
  return renderNode(node, 'root', ctx);
}

/** What a child takes of what the fixed children leave: its weight, else its percentage, else as much as its neighbours. */
function relativeShare(child: RenderChild): number {
  if (child.defaultSize?.endsWith('px') === true) return 0;
  return child.weight ?? Number(child.defaultSize ?? 1);
}

/**
 * The shares, in percent by child id, of a group of `lengthPx` pixels (its length without the separators): a fixed child
 * keeps its pixels and the others share the rest. Nothing while the length leaves no room for them.
 */
export function resolveSizes(
  children: readonly RenderChild[],
  lengthPx: number,
): Readonly<Record<string, number>> | undefined {
  if (!Number.isFinite(lengthPx) || lengthPx <= 0) return undefined;
  const shareOfFixed = (child: RenderChild): number => (Number.parseFloat(child.defaultSize ?? '0') / lengthPx) * 100;
  const total = children.reduce((sum, child) => sum + relativeShare(child), 0);
  const rest = children.reduce((left, child) => left - (relativeShare(child) === 0 ? shareOfFixed(child) : 0), 100);
  if (total <= 0 || rest <= 0) return undefined;
  return Object.fromEntries(
    children.map((child) => {
      const share = relativeShare(child);
      return [child.id, share === 0 ? shareOfFixed(child) : (rest * share) / total];
    }),
  );
}

/** The item a tab group shows: the one the person picked while this page is open, else that of the document. */
export function activeItem(node: RenderTabsNode, picks: ReadonlyMap<string, string>): string {
  const picked = picks.get(node.id);
  return node.items.some((item) => item.id === picked) ? (picked ?? node.active) : node.active;
}
