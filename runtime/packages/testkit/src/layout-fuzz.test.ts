// The invariants of `applyOps` over seeded random batches (design G1 2.6). A failure names its seed and step; `fuzzLayout(seed, n)`
// replays it.
import {
  MAX_DEPTH,
  MAX_PANELS,
  MIN_PX,
  applyOps,
  checkStructure,
  depthOf,
  diffLayouts,
  formatLayout,
  layoutHashInput,
  parseLayoutText,
  roundWeight,
  walkNodes,
  type LayoutDocument,
  type LayoutOp,
} from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import {
  FUZZ_BASE_LAYOUT,
  FUZZ_CATALOGUE,
  createFuzzRng,
  fuzzLayout,
  mulberry32,
  randomLayout,
  type FuzzStep,
} from './layout-fuzz.ts';

const SEEDS = 200;
const OPS_PER_SEED = 40;
const BLOCK = 25;

/** The same value with the keys of every object in another order. */
function permuted<T>(value: T, next: () => number): T;
function permuted(value: unknown, next: () => number): unknown {
  if (Array.isArray(value)) return value.map((item: unknown) => permuted(item, next));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, inner]: [string, unknown]) => ({ key, inner: permuted(inner, next), at: next() }))
      .sort((a, b) => a.at - b.at)
      .map(({ key, inner }) => [key, inner]),
  );
}

/** What is wrong with a document an op produced; empty when the invariants hold. */
function broken(doc: LayoutDocument, next: () => number): string[] {
  const problems: string[] = [];
  if (checkStructure(doc).some((finding) => finding.severity === 'error')) problems.push('structure');
  if (depthOf(doc.root) > MAX_DEPTH) problems.push('depth');
  if (Object.keys(doc.panels).length > MAX_PANELS) problems.push('panels');
  for (const { node } of walkNodes(doc.root)) {
    if (node.type === 'tabs' && (node.items.length < 2 || !node.items.includes(node.active))) problems.push('tabs');
    if (node.type !== 'split') continue;
    if (node.children.length < 2) problems.push('split');
    for (const { size, min } of node.children) {
      if ('weight' in size && (size.weight <= 0 || roundWeight(size.weight) !== size.weight)) problems.push('weight');
      if ('px' in size && size.px < Math.max(MIN_PX, min?.px ?? 0)) problems.push('px');
    }
  }
  const back = parseLayoutText(formatLayout(doc));
  if (!back.ok || layoutHashInput(back.doc) !== layoutHashInput(doc)) problems.push('round trip');
  if (layoutHashInput(permuted(doc, next)) !== layoutHashInput(doc)) problems.push('hash');
  return problems;
}

/** The ids an op may change: the panel it names, and a panel it adds. */
function touched(op: LayoutOp, before: LayoutDocument, after: LayoutDocument): Set<string> {
  if (op.op !== 'add') return new Set([op.panel]);
  return new Set(Object.keys(after.panels).filter((id) => !Object.hasOwn(before.panels, id)));
}

/** The kind `diffLayouts` must report for the panel of one op, when it can be told from the two documents. */
const DIFF_KIND = { add: 'added', remove: 'removed', hide: 'hidden', show: 'shown' } as const;

function checkStep(step: FuzzStep, next: () => number): string[] {
  const { before, ops, result, input } = step;
  const problems: string[] = [];
  if (layoutHashInput(before) !== input) problems.push('the input changed');
  if (!result.ok) {
    if (result.findings.length === 0) problems.push('a refusal without a finding');
    if (result.failedAt < 0 || result.failedAt >= ops.length) problems.push('failedAt');
    const at = `/ops/${String(result.failedAt)}`;
    if (result.findings.some((f) => f.severity !== 'error' || !(f.path === at || f.path.startsWith(`${at}/`)))) {
      problems.push('finding path');
    }
    for (const finding of result.findings) {
      if (finding.fix === undefined) continue;
      // the fix removes its finding and adds no error: the failing op then applies to the document it met
      const reached = applyOps(before, ops.slice(0, result.failedAt), FUZZ_CATALOGUE);
      const fields = Object.fromEntries(finding.fix.map((p) => [p.path.slice(at.length + 1), p.value]));
      const repaired = { ...ops[result.failedAt], ...fields } as LayoutOp;
      if (!reached.ok || !applyOps(reached.doc, [repaired], FUZZ_CATALOGUE).ok) problems.push('fix');
    }
    return problems;
  }
  problems.push(...broken(result.doc, next));
  const [op] = ops;
  if (ops.length !== 1 || op === undefined) return problems;
  const ids = touched(op, before, result.doc);
  for (const [id, instance] of Object.entries(before.panels)) {
    if (ids.has(id)) continue;
    if (JSON.stringify(result.doc.panels[id]) !== JSON.stringify(instance)) problems.push(`untouched ${id}`);
  }
  if (op.op in DIFF_KIND) {
    const kind = DIFF_KIND[op.op as keyof typeof DIFF_KIND];
    const named = diffLayouts(before, result.doc).filter((change) => change.kind === kind);
    if (named.length !== 1 || !ids.has(named[0]?.panel ?? '')) problems.push(`diff ${op.op}`);
  }
  return problems;
}

const applied = new Set<string>();
const refused = new Set<string>();
let fixes = 0;
let atLimit = 0;

describe('layout fuzz', () => {
  it('LAY-L1b has a generator that replays a seed', () => {
    const first = mulberry32(42);
    const second = mulberry32(42);
    expect([first(), first()]).toEqual([second(), second()]);
    expect(mulberry32(0)()).toBeCloseTo(0.26642920868471265, 12);
    expect(() => createFuzzRng(1).int(0)).toThrow(RangeError);
    expect(() => createFuzzRng(1).pick([])).toThrow(RangeError);
    const run = (seed: number): string => JSON.stringify([...fuzzLayout(seed, 30)].map((step) => step.ops));
    expect(run(7)).toBe(run(7));
    expect(run(7)).not.toBe(run(8));
    expect(randomLayout(3)).toEqual(randomLayout(3));
    expect(parseLayoutText(formatLayout(randomLayout(3))).ok).toBe(true);
    expect(checkStructure(FUZZ_BASE_LAYOUT)).toEqual([]);
  });

  for (let first = 0; first < SEEDS; first += BLOCK) {
    it(`LAY-L1b keeps the invariants for seeds ${String(first)} to ${String(first + BLOCK - 1)}`, () => {
      const failures: string[] = [];
      for (let seed = first; seed < first + BLOCK; seed += 1) {
        const next = mulberry32(seed);
        let count = 0;
        for (const step of fuzzLayout(seed, OPS_PER_SEED)) {
          count += step.ops.length;
          for (const problem of checkStep(step, next)) {
            failures.push(`seed ${String(seed)} step ${String(step.index)}: ${problem} ${JSON.stringify(step.ops)}`);
          }
          if (step.result.ok) {
            for (const op of step.ops) applied.add(op.op);
            continue;
          }
          for (const finding of step.result.findings) {
            refused.add(finding.code);
            if (finding.fix !== undefined) fixes += 1;
            if (finding.code === 'panel_limit' || finding.code === 'layout_depth') atLimit += 1;
          }
        }
        expect(count).toBe(OPS_PER_SEED);
      }
      expect(failures.slice(0, 5)).toEqual([]);
    }, 60_000);
  }

  it('LAY-L1b reaches every op and every failure it is meant to try', () => {
    expect([...applied].sort()).toEqual(['add', 'hide', 'move', 'remove', 'resize', 'set', 'show']);
    expect([...refused]).toEqual(
      expect.arrayContaining([
        'config_too_large',
        'instances_single',
        'layout_depth',
        'op_id_taken',
        'op_last_panel',
        'op_position_invalid',
        'op_size_no_slot',
        'op_target_missing',
        'op_target_parked',
        'panel_limit',
        'size_invalid',
      ]),
    );
    expect(fixes).toBeGreaterThan(0);
    expect(atLimit).toBeGreaterThan(0);
  });
});
