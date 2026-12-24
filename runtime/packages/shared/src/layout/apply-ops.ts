// The one place a layout is changed by operations (ADR 0120). Pure and atomic: the input is never written to, and a batch
// gives either the whole new document or findings. The result is structurally sound and parses again from its file; whether
// each config suits its panel type is the validator's question, asked by every caller afterwards. Nothing throws.
import type { PanelCatalogue } from './catalogue.ts';
import { formatLayout, normalizeLayout } from './canonical.ts';
import type { LayoutChange, LayoutChangeKind } from './diff.ts';
import type { LayoutDocument, LayoutNode, LayoutSize, PanelInstance, SplitChild, SplitNode } from './document.ts';
import { makeFinding, sortFindings, type Finding, type FindingCode, type JsonPatchOp } from './findings.ts';
import { suggestInstanceId } from './ids.ts';
import { cloneJson } from './json.ts';
import { FINDINGS_MAX, MAX_PANELS, MAX_SPLIT_CHILDREN, MAX_TAB_ITEMS } from './limits.ts';
import { parseLayoutOp, type LayoutOp, type LayoutSide } from './ops.ts';
import { parseLayoutText } from './parse.ts';
import { checkStructure } from './structure.ts';
import { collapse, locate, placedIds, roundWeight } from './tree.ts';

export type ApplyOpsResult =
  { ok: true; doc: LayoutDocument; changes: LayoutChange[] } | { ok: false; failedAt: number; findings: Finding[] };

/** A field of an op that one other value would repair. */
interface Repair {
  readonly field: 'panel' | 'beside' | 'into' | 'id';
  readonly value: string;
}

interface Refusal {
  readonly findings: Finding[];
  readonly repair?: Repair | undefined;
}

/** How an op leaves this module's steps when it cannot be done; never leaves the module. */
class Refused extends Error {
  readonly refusal: Refusal;

  constructor(refusal: Refusal) {
    super('layout operation refused');
    this.refusal = refusal;
  }
}

interface Context {
  /** The document being changed: a private copy. */
  readonly doc: LayoutDocument;
  readonly index: number;
  readonly catalogue: PanelCatalogue | undefined;
}

function refuse(
  ctx: Context,
  code: FindingCode,
  field: string,
  options: { message?: string; hint?: Record<string, string | number | string[]>; repair?: Repair | undefined } = {},
): never {
  const { repair, ...finding } = options;
  const path = `/ops/${String(ctx.index)}${field === '' ? '' : `/${field}`}`;
  throw new Refused({ findings: [makeFinding(code, path, finding)], repair });
}

/** Inserted, removed or replaced: at most one character apart. */
function oneEditApart(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1) return false;
  let at = 0;
  while (at < short.length && short[at] === long[at]) at += 1;
  const skip = short.length === long.length ? 1 : 0;
  return short.slice(at + skip) === long.slice(at + 1);
}

type Field = 'panel' | 'beside' | 'into';

function requirePanel(ctx: Context, id: string, field: Field): void {
  if (Object.hasOwn(ctx.doc.panels, id)) return;
  const ids = Object.keys(ctx.doc.panels).sort();
  const [near, second] = ids.filter((known) => oneEditApart(known, id));
  refuse(ctx, 'op_target_missing', field, {
    message: `there is no panel "${id}"`,
    hint: { ids },
    repair: near !== undefined && second === undefined ? { field, value: near } : undefined,
  });
}

function requirePlaced(ctx: Context, id: string, field: Field): void {
  requirePanel(ctx, id, field);
  if (locate(ctx.doc.root, id) !== undefined) return;
  refuse(ctx, 'op_target_parked', field, { message: `the panel "${id}" is parked; show it first` });
}

interface Place {
  readonly beside?: string | undefined;
  readonly side?: LayoutSide | undefined;
  readonly into?: string | undefined;
}

/** The targets of a place, checked before the tree changes. */
function requireTargets(ctx: Context, panel: string | undefined, place: Place): void {
  for (const field of ['into', 'beside'] as const) {
    const target = place[field];
    if (target === undefined) continue;
    if (target === panel) refuse(ctx, 'op_position_invalid', field, { message: 'a panel cannot be placed by itself' });
    requirePlaced(ctx, target, field);
  }
}

function replaceNode(doc: LayoutDocument, parent: { split: SplitNode; index: number } | undefined, node: LayoutNode) {
  const child = parent?.split.children[parent.index];
  if (child === undefined) doc.root = node;
  else child.node = node;
}

/** The weight of a new child: the mean of its siblings that have one. */
function meanSize(siblings: readonly SplitChild[]): LayoutSize {
  const weights = siblings.flatMap(({ size }) => ('weight' in size ? [size.weight] : []));
  const sum = weights.reduce((total, weight) => total + weight, 0);
  return { weight: weights.length === 0 ? 1 : roundWeight(sum / weights.length) };
}

function insert(split: SplitNode, index: number, id: string, size: LayoutSize | undefined): void {
  split.children.splice(index, 0, { size: size ?? meanSize(split.children), node: { type: 'panel', id } });
}

/**
 * Places an unplaced panel. A split that already runs the right way takes it as one more child; otherwise the target (the
 * whole tab group for a tab) is split in two.
 */
function attach(ctx: Context, id: string, place: Place, size: LayoutSize | undefined): void {
  const { doc } = ctx;
  if (place.into !== undefined) {
    const at = locate(doc.root, place.into);
    if (at === undefined) return;
    if (at.node.type === 'tabs') {
      if (at.node.items.length >= MAX_TAB_ITEMS) {
        refuse(ctx, 'op_position_invalid', 'into', {
          message: 'the tab group is full',
          hint: { maxItems: MAX_TAB_ITEMS },
        });
      }
      at.node.items.push(id);
      at.node.active = id;
      return;
    }
    replaceNode(doc, at.ancestors.at(-1), { type: 'tabs', active: id, items: [place.into, id] });
    return;
  }
  const side = place.side ?? 'right';
  const dir = side === 'left' || side === 'right' ? 'row' : 'column';
  const first = side === 'left' || side === 'top';
  const at = place.beside === undefined ? undefined : locate(doc.root, place.beside);
  const parent = at?.ancestors.at(-1);
  // the split that could take one more child: the root for a window edge, else the parent of the target
  const split = at === undefined ? doc.root : parent?.split;
  if (split?.type === 'split' && split.dir === dir && split.children.length < MAX_SPLIT_CHILDREN) {
    const before = at === undefined ? (first ? 0 : split.children.length) : (parent?.index ?? 0) + (first ? 0 : 1);
    insert(split, before, id, size);
    return;
  }
  const kept: SplitChild = { size: { weight: 1 }, node: at?.node ?? doc.root };
  const added: SplitChild = { size: size ?? { weight: 1 }, node: { type: 'panel', id } };
  replaceNode(doc, parent, { type: 'split', dir, children: first ? [added, kept] : [kept, added] });
}

/** The tree without the panel; `undefined` when it held nothing else. */
function detach(node: LayoutNode, id: string): LayoutNode | undefined {
  if (node.type === 'panel') return node.id === id ? undefined : node;
  if (node.type === 'tabs') return collapse({ ...node, items: node.items.filter((item) => item !== id) });
  const children = node.children.flatMap((child) => {
    const kept = detach(child.node, id);
    return kept === undefined ? [] : [{ ...child, node: kept }];
  });
  return collapse({ ...node, children });
}

/** Takes a placed panel out of the tree, refusing to empty it. */
function takeOut(ctx: Context, id: string): void {
  const rest = placedIds(ctx.doc.root).length > 1 ? detach(ctx.doc.root, id) : undefined;
  if (rest === undefined) refuse(ctx, 'op_last_panel', 'panel');
  ctx.doc.root = rest;
}

function add(ctx: Context, op: Extract<LayoutOp, { op: 'add' }>): string {
  const { doc } = ctx;
  const taken = Object.keys(doc.panels);
  if (op.id !== undefined && Object.hasOwn(doc.panels, op.id)) {
    refuse(ctx, 'op_id_taken', 'id', {
      message: `the id "${op.id}" is already used`,
      repair: { field: 'id', value: suggestInstanceId(op.use, taken) },
    });
  }
  const facts = ctx.catalogue?.get(op.use);
  if (facts?.single === true && Object.values(doc.panels).some((panel) => panel.use === op.use)) {
    refuse(ctx, 'instances_single', 'use');
  }
  if (taken.length >= MAX_PANELS) refuse(ctx, 'panel_limit', '', { hint: { maxPanels: MAX_PANELS } });
  requireTargets(ctx, undefined, op);
  const id = op.id ?? suggestInstanceId(op.use, taken);
  const instance: PanelInstance = {
    use: op.use,
    ...(op.title === undefined ? {} : { title: op.title }),
    config: { ...facts?.defaultConfig(), ...op.config },
  };
  doc.panels[id] = instance;
  attach(ctx, id, op, op.size);
  return id;
}

function move(ctx: Context, op: Extract<LayoutOp, { op: 'move' }>): void {
  requirePlaced(ctx, op.panel, 'panel');
  requireTargets(ctx, op.panel, op);
  const rest = detach(ctx.doc.root, op.panel);
  // the only placed panel has nowhere else to go
  if (rest === undefined) return;
  ctx.doc.root = rest;
  attach(ctx, op.panel, op, undefined);
}

function resize(ctx: Context, op: Extract<LayoutOp, { op: 'resize' }>): void {
  requirePlaced(ctx, op.panel, 'panel');
  const ancestors = locate(ctx.doc.root, op.panel)?.ancestors ?? [];
  const up = op.up ?? 0;
  const step = ancestors.at(-1 - up);
  const child = step?.split.children[step.index];
  if (child === undefined) {
    refuse(ctx, 'op_size_no_slot', up === 0 ? 'panel' : 'up', {
      hint: ancestors.length === 0 ? {} : { maxUp: ancestors.length - 1 },
    });
  }
  const min = op.min ?? child.min;
  if (min !== undefined && 'px' in op.size && op.size.px < min.px) {
    refuse(ctx, 'size_invalid', 'size', { message: 'the size is under the minimum', hint: { minPx: min.px } });
  }
  child.size = op.size;
  if (op.min !== undefined) child.min = op.min;
}

function show(ctx: Context, op: Extract<LayoutOp, { op: 'show' }>): void {
  requirePanel(ctx, op.panel, 'panel');
  if (locate(ctx.doc.root, op.panel) !== undefined) {
    refuse(ctx, 'op_position_invalid', 'panel', { message: `the panel "${op.panel}" is already placed` });
  }
  requireTargets(ctx, undefined, op);
  attach(ctx, op.panel, op, op.size);
}

function set(ctx: Context, op: Extract<LayoutOp, { op: 'set' }>): LayoutChangeKind[] {
  requirePanel(ctx, op.panel, 'panel');
  const instance = ctx.doc.panels[op.panel];
  if (instance === undefined) return [];
  const kinds: LayoutChangeKind[] = [];
  const patch = op.config ?? {};
  if (Object.keys(patch).length > 0) {
    const removed = (key: string): boolean => Object.hasOwn(patch, key) && patch[key] === null;
    const merged = Object.entries({ ...instance.config, ...patch });
    instance.config = Object.fromEntries(merged.filter(([key]) => !removed(key)));
    kinds.push('configured');
  }
  if (op.title !== undefined) {
    if (op.title === null) delete instance.title;
    else instance.title = op.title;
    kinds.push('retitled');
  }
  return kinds;
}

function perform(ctx: Context, op: LayoutOp): LayoutChange[] {
  const change = (kind: LayoutChangeKind, panel: string): LayoutChange[] => [{ kind, panel }];
  switch (op.op) {
    case 'add':
      return change('added', add(ctx, op));
    case 'remove':
      requirePanel(ctx, op.panel, 'panel');
      if (locate(ctx.doc.root, op.panel) !== undefined) takeOut(ctx, op.panel);
      ctx.doc.panels = Object.fromEntries(Object.entries(ctx.doc.panels).filter(([id]) => id !== op.panel));
      return change('removed', op.panel);
    case 'move':
      move(ctx, op);
      return change('moved', op.panel);
    case 'resize':
      resize(ctx, op);
      return change('resized', op.panel);
    case 'hide':
      requirePlaced(ctx, op.panel, 'panel');
      takeOut(ctx, op.panel);
      return change('hidden', op.panel);
    case 'show':
      show(ctx, op);
      return change('shown', op.panel);
    case 'set':
      return set(ctx, op).flatMap((kind) => change(kind, op.panel));
  }
}

const errorsOf = (findings: readonly Finding[]): Finding[] => findings.filter((f) => f.severity === 'error');

/** The structure rules, then the file of the result read back: every limit a stored layout has. */
function gate(doc: LayoutDocument, index: number): LayoutDocument {
  let findings = errorsOf(checkStructure(doc));
  if (findings.length === 0) {
    const parsed = parseLayoutText(formatLayout(doc));
    if (parsed.ok) return parsed.doc;
    findings = parsed.findings;
  }
  const path = `/ops/${String(index)}`;
  // the paths and fixes of these point into the result document, which the caller never sees
  throw new Refused({
    findings: findings.map(({ code, message, hint }) => makeFinding(code, path, { message, hint })),
  });
}

type Step = { ok: true; doc: LayoutDocument; changes: LayoutChange[] } | { ok: false; refusal: Refusal };

function step(doc: LayoutDocument, op: LayoutOp, index: number, catalogue: PanelCatalogue | undefined): Step {
  try {
    const copy = cloneJson(doc);
    const changes = perform({ doc: copy, index, catalogue }, op);
    return { ok: true, doc: gate(copy, index), changes };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.refusal };
    const code = error instanceof RangeError ? 'json_too_deep' : 'op_invalid';
    return { ok: false, refusal: { findings: [makeFinding(code, `/ops/${String(index)}`)] } };
  }
}

/** A fix is offered only when the repaired op can be done, so it never trades one finding for another. */
function fixOf(
  doc: LayoutDocument,
  op: LayoutOp,
  index: number,
  repair: Repair,
  catalogue: PanelCatalogue | undefined,
): JsonPatchOp[] | undefined {
  const repaired = parseLayoutOp({ ...op, [repair.field]: repair.value }, index);
  if (!repaired.ok || !step(doc, repaired.value, index, catalogue).ok) return undefined;
  return [{ op: 'replace', path: `/ops/${String(index)}/${repair.field}`, value: repair.value }];
}

function refusal(failedAt: number, findings: readonly Finding[]): ApplyOpsResult {
  return { ok: false, failedAt, findings: sortFindings(findings).slice(0, FINDINGS_MAX) };
}

/**
 * The operations in order, all or none. `failedAt` is the index of the first that cannot be done. The catalogue gives the
 * default config of an added panel and the single-instance rule; without it both are left to the validator.
 */
export function applyOps(doc: LayoutDocument, ops: readonly LayoutOp[], catalogue?: PanelCatalogue): ApplyOpsResult {
  let current: LayoutDocument;
  try {
    const broken = errorsOf(checkStructure(doc));
    // the operations assume a sound tree; these paths point into the document, not into the request
    if (broken.length > 0) return refusal(0, broken);
    current = normalizeLayout(doc);
  } catch (error) {
    return refusal(0, [makeFinding(error instanceof RangeError ? 'json_too_deep' : 'layout_schema', '')]);
  }
  const changes: LayoutChange[] = [];
  for (const [index, raw] of ops.entries()) {
    const parsed = parseLayoutOp(raw, index);
    if (!parsed.ok) return refusal(index, parsed.findings);
    const done = step(current, parsed.value, index, catalogue);
    if (!done.ok) {
      const { findings, repair } = done.refusal;
      const fix = repair === undefined ? undefined : fixOf(current, parsed.value, index, repair, catalogue);
      return refusal(index, fix === undefined ? findings : findings.map((finding) => ({ ...finding, fix })));
    }
    current = done.doc;
    changes.push(...done.changes);
  }
  return { ok: true, doc: current, changes };
}
