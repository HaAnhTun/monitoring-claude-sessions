// How narrow a layout can be drawn (ADR 0120). There is one rule for a wide layout that does not fit: the validator refuses a
// row whose minimum widths exceed the reference width. The host has one narrow rule of its own, in the web adapter.
import type { PanelCatalogue } from './catalogue.ts';
import type { LayoutDocument, LayoutNode, SplitNode } from './document.ts';
import { walkNodes } from './tree.ts';

/** The window width, in CSS pixels, that every row of a layout has to fit. */
export const REFERENCE_WIDTH_PX = 1_024;

/**
 * The minimum width of every node under `root`. A panel has the floor of its type (0 for none, or for an unknown type), a
 * tab group its widest item (each can be made active), a column its widest child and a row the sum, in which a child counts
 * at least its own `min`. The `min` of a child of a column is a height, so it does not count.
 */
export function minWidths(
  doc: LayoutDocument,
  catalogue: PanelCatalogue,
  root: LayoutNode = doc.root,
): Map<LayoutNode, number> {
  const floor = (id: string): number => {
    const use = Object.hasOwn(doc.panels, id) ? doc.panels[id]?.use : undefined;
    return use === undefined ? 0 : (catalogue.get(use)?.minWidthPx ?? 0);
  };
  const widths = new Map<LayoutNode, number>();
  const widest = (of: readonly number[]): number => Math.max(0, ...of);
  const childrenOf = (split: SplitNode): number[] =>
    split.children.map((child) => {
      const content = widths.get(child.node) ?? 0;
      return split.dir === 'row' ? Math.max(content, child.min?.px ?? 0) : content;
    });
  const widthOf = (node: LayoutNode): number => {
    if (node.type === 'panel') return floor(node.id);
    if (node.type === 'tabs') return widest(node.items.map(floor));
    const children = childrenOf(node);
    return node.dir === 'column' ? widest(children) : children.reduce((sum, width) => sum + width, 0);
  };
  // backwards through the document order, so the children of a split come before it
  for (const { node } of walkNodes(root).reverse()) widths.set(node, widthOf(node));
  return widths;
}

/**
 * What each column of a row needs, as `ids width`: the ids are the panels that set the width, joined with `+` when they stand
 * side by side. Side by side, only what adds width counts, by the floor of its panels or the `min` of its place. A column
 * that needs nothing names its first panel: it may hold a fixed px size, which does not count.
 */
export function columnWidths(doc: LayoutDocument, catalogue: PanelCatalogue, row: SplitNode): string[] {
  const widthOf = (node: LayoutNode): number => minWidthPx(doc, catalogue, node);
  const inRow = ({ node, min }: SplitNode['children'][number]): number => Math.max(widthOf(node), min?.px ?? 0);
  const setters = (node: LayoutNode): string[] => {
    if (node.type === 'panel') return [node.id];
    if (node.type === 'split' && node.dir === 'row') {
      const counted = node.children.filter((child) => inRow(child) > 0);
      return (counted.length === 0 ? node.children.slice(0, 1) : counted).flatMap((child) => setters(child.node));
    }
    const inside =
      node.type === 'tabs'
        ? node.items.map((id): LayoutNode => ({ type: 'panel', id }))
        : node.children.map((child) => child.node);
    // a tab group and a column are as wide as their widest item: the first one of that width names it
    return setters(inside.reduce((best, item) => (widthOf(item) > widthOf(best) ? item : best)));
  };
  return row.children.map((child) => `${setters(child.node).join('+')} ${String(inRow(child))}`);
}

/** The narrowest the node can be drawn; the whole tree when no node is given. */
export function minWidthPx(doc: LayoutDocument, catalogue: PanelCatalogue, node: LayoutNode = doc.root): number {
  return minWidths(doc, catalogue, node).get(node) ?? 0;
}
