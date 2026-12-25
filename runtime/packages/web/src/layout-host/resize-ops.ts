// The resize operations of one split from the sizes a renderer measured (ADR 0120). Pure, and independent of the library
// that draws the splits: it takes the percentage and the pixels of every child, in the order of the document.
//
// A weight is relative, so when the share of one weight child changes, every weight of the split is written again from the
// percentages: writing only the changed ones would mix two scales. A px child is written when it moved. The dry run applies
// the operations to the document and refuses what does not keep the dragged proportions.
import {
  applyOps,
  locate,
  walkNodes,
  type LayoutDocument,
  type LayoutNode,
  type LayoutOp,
  type SplitChild,
  type SplitNode,
} from '@mcs/shared/layout';

/** What a renderer knows of one child of a split after a resize. */
export interface ChildSize {
  readonly asPercentage: number;
  readonly inPixels: number;
}

/** A child of a split as an operation names it: a panel under it, and how many splits lie between. */
export interface ChildAddress {
  readonly panel: string;
  readonly up: number;
}

export type ResizeOp = Extract<LayoutOp, { op: 'resize' }>;

export type ResizePlan =
  | { readonly status: 'ops'; readonly ops: ResizeOp[] }
  /** The document already has these sizes. */
  | { readonly status: 'nothing' }
  /** The document no longer holds that split. */
  | { readonly status: 'gone' }
  /** The document cannot hold these sizes. */
  | { readonly status: 'inexact' };

/** Changes under these are the noise of a measurement. */
const CHANGED_POINTS = 0.5;
const CHANGED_PX = 2;
/** How far the result of the dry run may be from what was dragged. */
const EXACT_POINTS = 1;
const EXACT_PX = 1;
/** Floating point: a change of exactly the threshold counts. */
const EPSILON = 1e-9;

function addressOf(node: LayoutNode): ChildAddress {
  let at = node;
  let up = 0;
  while (at.type === 'split') {
    const first = at.children[0];
    if (first === undefined) break;
    at = first.node;
    up += 1;
  }
  const panel = at.type === 'panel' ? at.id : at.type === 'tabs' ? (at.items[0] ?? '') : '';
  return { panel, up };
}

export function addressesOf(split: SplitNode): ChildAddress[] {
  return split.children.map((child) => addressOf(child.node));
}

const sameAddresses = (split: SplitNode, addresses: readonly ChildAddress[]): boolean =>
  split.children.length === addresses.length &&
  addressesOf(split).every((own, i) => own.panel === addresses[i]?.panel && own.up === addresses[i].up);

function findSplit(root: LayoutNode, addresses: readonly ChildAddress[]): SplitNode | undefined {
  const found = walkNodes(root).find(({ node }) => node.type === 'split' && sameAddresses(node, addresses));
  return found?.node.type === 'split' ? found.node : undefined;
}

/** The sum of the weights of the split, and of the percentages its weight children were measured at. */
function weightTotals(children: readonly SplitChild[], sizes: readonly ChildSize[]) {
  let weights = 0;
  let points = 0;
  children.forEach(({ size }, i) => {
    if (!('weight' in size)) return;
    weights += size.weight;
    points += sizes[i]?.asPercentage ?? 0;
  });
  return { weights, points };
}

const hundredths = (value: number): number => Math.round(value * 100) / 100;

export function resizeOpsFor(split: SplitNode, sizes: readonly ChildSize[]): ResizeOp[] {
  if (sizes.length !== split.children.length) return [];
  const { weights, points } = weightTotals(split.children, sizes);
  const shareMoved = split.children.some(
    ({ size }, i) =>
      'weight' in size &&
      Math.abs((sizes[i]?.asPercentage ?? 0) - (size.weight / weights) * points) >= CHANGED_POINTS - EPSILON,
  );
  return split.children.flatMap((child, i): ResizeOp[] => {
    const measured = sizes[i];
    if (measured === undefined) return [];
    const { panel, up } = addressOf(child.node);
    let size: ResizeOp['size'];
    if ('px' in child.size) {
      const px = Math.round(measured.inPixels);
      if (Math.abs(px - child.size.px) < CHANGED_PX) return [];
      size = { px };
    } else {
      if (!shareMoved) return [];
      size = { weight: hundredths(measured.asPercentage) };
    }
    return [{ op: 'resize', panel, size, ...(up === 0 ? {} : { up }) }];
  });
}

/** Whether the split of the changed document has the dragged proportions. */
function keeps(split: SplitNode, sizes: readonly ChildSize[]): boolean {
  const { weights, points } = weightTotals(split.children, sizes);
  return split.children.every(({ size }, i) => {
    const measured = sizes[i];
    if (measured === undefined) return false;
    return 'px' in size
      ? Math.abs(size.px - measured.inPixels) <= EXACT_PX
      : Math.abs((size.weight / weights) * points - measured.asPercentage) <= EXACT_POINTS;
  });
}

/** The operations that give the split with these children the measured sizes, proven on a copy of the document. */
export function planResize(
  doc: LayoutDocument,
  addresses: readonly ChildAddress[],
  sizes: readonly ChildSize[],
): ResizePlan {
  const split = findSplit(doc.root, addresses);
  if (split === undefined || sizes.length !== addresses.length) return { status: 'gone' };
  const ops = resizeOpsFor(split, sizes);
  if (ops.length === 0) return { status: 'nothing' };
  const applied = applyOps(doc, ops);
  if (!applied.ok) return { status: 'inexact' };
  const [first] = addresses;
  const changed = first === undefined ? undefined : locate(applied.doc.root, first.panel)?.ancestors.at(-1 - first.up);
  const exact = changed !== undefined && sameAddresses(changed.split, addresses) && keeps(changed.split, sizes);
  return exact ? { status: 'ops', ops } : { status: 'inexact' };
}
