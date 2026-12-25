// Pure walks and rewrites of the node tree. The walks use their own stack, so a tree built by code cannot overflow them.
import type { LayoutNode, SplitNode } from './document.ts';

export type NodePath = readonly (string | number)[];

export interface VisitedNode {
  readonly node: LayoutNode;
  /** From the document root, starting with `root`. */
  readonly path: NodePath;
  /** The root is 1. */
  readonly depth: number;
  /** The splits above the node, root first, with the index of the child that leads to it. */
  readonly ancestors: readonly { readonly split: SplitNode; readonly index: number }[];
}

export interface Placement {
  readonly id: string;
  /** The path of the id itself. */
  readonly path: NodePath;
}

/** Every node in document order (a split before its children). */
export function walkNodes(root: LayoutNode): VisitedNode[] {
  const visited: VisitedNode[] = [];
  const stack: VisitedNode[] = [{ node: root, path: ['root'], depth: 1, ancestors: [] }];
  for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
    visited.push(at);
    const { node, path, depth, ancestors } = at;
    if (node.type !== 'split') continue;
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index];
      if (child === undefined) continue;
      stack.push({
        node: child.node,
        path: [...path, 'children', index, 'node'],
        depth: depth + 1,
        ancestors: [...ancestors, { split: node, index }],
      });
    }
  }
  return visited;
}

/** Every reference to a panel id, duplicates included. */
export function placements(root: LayoutNode): Placement[] {
  return walkNodes(root).flatMap(({ node, path }) => {
    if (node.type === 'panel') return [{ id: node.id, path: [...path, 'id'] }];
    if (node.type === 'tabs') return node.items.map((id, i) => ({ id, path: [...path, 'items', i] }));
    return [];
  });
}

/** The panel ids of each tab group of the tree. */
export function tabGroupsOf(root: LayoutNode): string[][] {
  return walkNodes(root).flatMap(({ node }) => (node.type === 'tabs' ? [[...node.items]] : []));
}

export function placedIds(root: LayoutNode): string[] {
  return [...new Set(placements(root).map((placement) => placement.id))];
}

/** The number of nodes on the longest way from the root to a leaf. Without the ancestor lists, so linear in the tree. */
export function depthOf(root: LayoutNode): number {
  let deepest = 0;
  const stack: [LayoutNode, number][] = [[root, 1]];
  for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
    const [node, depth] = at;
    deepest = Math.max(deepest, depth);
    if (node.type === 'split') for (const child of node.children) stack.push([child.node, depth + 1]);
  }
  return deepest;
}

/** The leaf (panel or tab group) that holds the id first. */
export function locate(root: LayoutNode, id: string): VisitedNode | undefined {
  return walkNodes(root).find(
    ({ node }) => (node.type === 'panel' && node.id === id) || (node.type === 'tabs' && node.items.includes(id)),
  );
}

/** A new tree with `fn` applied to every node, children first. For trees of bounded depth (a parsed document). */
export function mapTree(root: LayoutNode, fn: (node: LayoutNode) => LayoutNode): LayoutNode {
  if (root.type !== 'split') return fn(root);
  return fn({ ...root, children: root.children.map((child) => ({ ...child, node: mapTree(child.node, fn) })) });
}

/**
 * Removes what places nothing and replaces a parent of one by that one (the child entry keeps its size). `undefined` when
 * nothing is left. A tab group whose active item is gone activates its first item.
 */
export function collapse(root: LayoutNode): LayoutNode | undefined {
  if (root.type === 'panel') return root;
  if (root.type === 'tabs') {
    const [first, second] = root.items;
    if (first === undefined) return undefined;
    if (second === undefined) return { type: 'panel', id: first };
    return root.items.includes(root.active) ? root : { ...root, active: first };
  }
  const children = root.children.flatMap((child) => {
    const node = collapse(child.node);
    return node === undefined ? [] : [{ ...child, node }];
  });
  const [first, second] = children;
  if (first === undefined) return undefined;
  return second === undefined ? first.node : { ...root, children };
}

const WEIGHT_STEPS = 1_000;

/** Three decimals, never zero. */
export function roundWeight(weight: number): number {
  return Math.max(1, Math.round(weight * WEIGHT_STEPS)) / WEIGHT_STEPS;
}
