import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { applyOps, type ApplyOpsResult } from './apply-ops.ts';
import { BOOTSTRAP_PANEL_FACTS } from './builtin-facts.ts';
import { createStaticCatalogue } from './catalogue.ts';
import { cloneJson } from './json.ts';
import { CONFIG_MAX_BYTES, MAX_DEPTH, MAX_PANELS, MAX_TAB_ITEMS } from './limits.ts';
import type { LayoutOp } from './ops.ts';
import { OP_CATALOGUE } from './ops-catalogue.ts';
import { parseLayoutValue } from './parse.ts';
import type { LayoutDocument, LayoutNode } from './document.ts';

const FIXTURES = new URL('../../test/fixtures/layout/ops/', import.meta.url);
const read = (name: string): unknown => JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8'));
const catalogue = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS);

function document(value: unknown): LayoutDocument {
  const parsed = parseLayoutValue(value);
  if (!parsed.ok) throw new Error(`the fixture does not parse: ${JSON.stringify(parsed.findings)}`);
  return parsed.doc;
}

const before = document(read('before.json'));

/** Freezes the whole value, so an operation that writes into its input throws. */
function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

const run = (ops: readonly LayoutOp[], doc: LayoutDocument = before): ApplyOpsResult =>
  applyOps(freeze(cloneJson(doc)), ops, catalogue);

function applied(ops: readonly LayoutOp[], doc: LayoutDocument = before): LayoutDocument {
  const result = run(ops, doc);
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result.findings)}`);
  return result.doc;
}

const codes = (result: ApplyOpsResult): string[] => (result.ok ? [] : result.findings.map((f) => f.code));

interface Failure {
  readonly name: string;
  readonly ops: LayoutOp[];
  readonly code: string;
  readonly path: string;
  readonly failedAt: number;
}
const failures = read('failures.json') as Failure[];

const leaf = (id: string): LayoutDocument['root'] => ({ type: 'panel', id });
const health = { use: 'caw.health', config: {} };

function flat(count: number): LayoutDocument {
  const ids = Array.from({ length: count }, (_, i) => `p${String(i)}`);
  const [first = 'p0', ...others] = ids;
  return document({
    schema: 'caw.layout/1',
    id: 'flat',
    title: 'Flat',
    root: leaf(first),
    panels: Object.fromEntries([first, ...others].map((id) => [id, health])),
  });
}

/** The width a node needs: a row adds its children up, a column and a tab group take the widest. */
function neededPx(node: LayoutNode, doc: LayoutDocument): number {
  if (node.type === 'panel') return catalogue.get(doc.panels[node.id]?.use ?? '')?.minWidthPx ?? 0;
  if (node.type === 'tabs') return Math.max(...node.items.map((id) => neededPx(leaf(id), doc)));
  if (node.dir === 'column') return Math.max(...node.children.map((child) => neededPx(child.node, doc)));
  return node.children.reduce((sum, child) => sum + Math.max(child.min?.px ?? 0, neededPx(child.node, doc)), 0);
}

describe('applyOps', () => {
  describe('one golden per op', () => {
    for (const entry of OP_CATALOGUE) {
      it(`LAY-L1b ${entry.op}: the catalogue example gives the golden document and changes`, () => {
        const golden = read(`${entry.op}.json`) as { after: unknown; changes: unknown };
        const result = run([entry.example]);
        expect(result.ok ? [] : result.findings).toEqual([]);
        if (!result.ok) return;
        expect(result.doc).toEqual(document(golden.after));
        expect(result.changes).toEqual(golden.changes);
      });
    }
  });

  it('LAY-L1b no catalogue example needs more than the 1024 px reference width', () => {
    for (const entry of OP_CATALOGUE) {
      const doc = applied([entry.example]);
      expect(neededPx(doc.root, doc), entry.op).toBeLessThanOrEqual(1_024);
    }
  });

  describe('one failing case per code', () => {
    for (const failure of failures) {
      it(`LAY-L1b ${failure.code}: ${failure.name}`, () => {
        const result = run(failure.ops);
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.failedAt).toBe(failure.failedAt);
        expect(result.findings.map((f) => [f.code, f.path])).toEqual([[failure.code, failure.path]]);
        expect(result.findings[0]?.severity).toBe('error');
      });
    }

    it('LAY-L1b covers every op_* code', () => {
      const seen = new Set(failures.map((failure) => failure.code));
      for (const code of [
        'op_invalid',
        'op_target_missing',
        'op_target_parked',
        'op_id_taken',
        'op_last_panel',
        'op_position_invalid',
        'op_size_no_slot',
      ]) {
        expect(seen).toContain(code);
      }
    });
  });

  it('LAY-L1b is atomic: a failed batch gives no document and leaves the input as it was', () => {
    const input = cloneJson(before);
    const result = applyOps(
      input,
      [
        { op: 'move', panel: 'tokens', beside: 'terminal', side: 'right' },
        { op: 'set', panel: 'terminal', title: 'Shell' },
        { op: 'remove', panel: 'ghost' },
      ],
      catalogue,
    );
    expect(result.ok).toBe(false);
    expect(result.ok ? -1 : result.failedAt).toBe(2);
    expect(Object.keys(result)).not.toContain('doc');
    expect(input).toEqual(before);
  });

  it('LAY-L1b returns a copy for an empty batch', () => {
    const result = applyOps(before, []);
    expect(result.ok && result.doc).toEqual(before);
    expect(result.ok && result.doc).not.toBe(before);
  });

  it('LAY-L1b refuses a document that is already broken, with paths into the document', () => {
    const broken: LayoutDocument = { ...before, root: leaf('ghost') };
    const result = applyOps(broken, [{ op: 'hide', panel: 'tokens' }]);
    expect(codes(result)).toEqual(['panel_ref_missing']);
    expect(result.ok ? [] : result.findings[0]?.path).toBe('/root/id');
  });

  it('LAY-L1b names the ids of the layout, and fixes an id that is one edit away from exactly one', () => {
    const result = run([{ op: 'move', panel: 'token', beside: 'terminal', side: 'right' }]);
    expect(result.ok ? [] : result.findings).toMatchObject([
      {
        code: 'op_target_missing',
        hint: { ids: ['health', 'projects', 'terminal', 'tokens'] },
        fix: [{ op: 'replace', path: '/ops/0/panel', value: 'tokens' }],
      },
    ]);

    const far = run([{ op: 'remove', panel: 'ghost' }]);
    expect(far.ok ? [] : far.findings[0]?.fix).toBeUndefined();

    const two = applied([{ op: 'add', use: 'caw.health', id: 'tokenz', side: 'right' }]);
    const ambiguous = run([{ op: 'remove', panel: 'token' }], two);
    expect(ambiguous.ok ? [] : ambiguous.findings[0]?.fix).toBeUndefined();
  });

  it('LAY-L1b gives no fix that would only trade one finding for another', () => {
    // `terminal` is one edit away, but it is not parked, so a `show` of it is refused too
    const result = run([{ op: 'show', panel: 'termina' }]);
    expect(codes(result)).toEqual(['op_target_missing']);
    expect(result.ok ? [] : result.findings[0]?.fix).toBeUndefined();
  });

  it('LAY-L1b fixes a used id with the next free one', () => {
    const result = run([{ op: 'add', use: 'caw.health', id: 'health', side: 'right' }]);
    expect(result.ok ? [] : result.findings[0]?.fix).toEqual([{ op: 'replace', path: '/ops/0/id', value: 'health-2' }]);
  });

  describe('add', () => {
    it('LAY-L1b names a panel after its type and overlays the default config', () => {
      const doc = applied([{ op: 'add', use: 'caw.terminal', side: 'right' }]);
      expect(doc.panels['terminal-2']).toEqual({ use: 'caw.terminal', config: { bind: 'selected' } });
      const plain = applied([{ op: 'add', use: 'caw.tokens.usage', side: 'right', config: { range: '7d' } }]);
      expect(plain.panels['tokens-2']).toEqual({ use: 'caw.tokens.usage', config: { range: '7d' } });
    });

    it('LAY-L1b works without a catalogue', () => {
      const result = applyOps(before, [{ op: 'add', use: 'caw.projects', side: 'right' }]);
      expect(result.ok && result.doc.panels['projects-2']).toEqual({ use: 'caw.projects', config: {} });
    });

    it('LAY-L1b turns a lone panel into a tab group with the new panel active, and appends to a group', () => {
      const one = applied([{ op: 'add', use: 'caw.health', id: 'b', into: 'tokens' }]);
      const two = applied([{ op: 'add', use: 'caw.health', id: 'c', into: 'b' }], one);
      expect(two.root.type === 'split' && two.root.children[1]).toEqual({
        size: { px: 220 },
        min: { px: 120 },
        node: { type: 'tabs', active: 'c', items: ['tokens', 'b', 'c'] },
      });
    });

    it('LAY-L1b refuses a tab group past its limit', () => {
      let doc = flat(1);
      for (let i = 1; i < MAX_TAB_ITEMS; i += 1) doc = applied([{ op: 'add', use: 'caw.health', into: 'p0' }], doc);
      const full = run([{ op: 'add', use: 'caw.health', into: 'p0' }], doc);
      expect(codes(full)).toEqual(['op_position_invalid']);
    });

    it('LAY-L1b splits the whole tab group when the target is a tab', () => {
      const tabs = applied([{ op: 'add', use: 'caw.health', id: 'b', into: 'tokens' }]);
      const doc = applied([{ op: 'add', use: 'caw.health', id: 'c', beside: 'tokens', side: 'right' }], tabs);
      expect(doc.root.type === 'split' && doc.root.children[1]?.node).toEqual({
        type: 'split',
        dir: 'row',
        children: [
          { size: { weight: 1 }, node: { type: 'tabs', active: 'b', items: ['tokens', 'b'] } },
          { size: { weight: 1 }, node: leaf('c') },
        ],
      });
    });

    it('LAY-L1b gives a new sibling the mean weight of its siblings, or the size of the op', () => {
      const weighted = applied([{ op: 'resize', panel: 'terminal', size: { weight: 3 } }]);
      const sizes = (doc: LayoutDocument): unknown[] => {
        const row = doc.root.type === 'split' ? doc.root.children[0]?.node : undefined;
        return row?.type === 'split' ? row.children.map((c) => c.size) : [];
      };
      const added = applied([{ op: 'add', use: 'caw.health', id: 'b', beside: 'terminal', side: 'left' }], weighted);
      expect(sizes(added)).toEqual([{ px: 320 }, { weight: 3 }, { weight: 3 }]);
      const sized = applied([
        { op: 'add', use: 'caw.health', id: 'b', beside: 'projects', side: 'left', size: { px: 80 } },
      ]);
      expect(sizes(sized)).toEqual([{ px: 80 }, { px: 320 }, { weight: 1 }]);
    });

    it('LAY-L1b puts a panel at a window edge with a side alone', () => {
      const bottom = applied([{ op: 'add', use: 'caw.health', id: 'b', side: 'bottom' }]);
      expect(bottom.root.type === 'split' && bottom.root.children.map((c) => c.node.type)).toEqual([
        'split',
        'panel',
        'panel',
      ]);
      const left = applied([{ op: 'add', use: 'caw.health', id: 'b', side: 'left' }]);
      expect(left.root.type === 'split' && [left.root.dir, left.root.children[0]?.node]).toEqual(['row', leaf('b')]);
    });

    it('LAY-L1b holds the panel limit, parked panels included', () => {
      const full = flat(MAX_PANELS);
      const result = run([{ op: 'add', use: 'caw.health', into: 'p0' }], full);
      expect(codes(result)).toEqual(['panel_limit']);
    });

    it('LAY-L1b holds the depth limit', () => {
      let doc = flat(1);
      let target = 'p0';
      const sides = ['right', 'bottom'] as const;
      for (let level = 1; level < MAX_DEPTH; level += 1) {
        const id = `d${String(level)}`;
        doc = applied([{ op: 'add', use: 'caw.health', id, beside: target, side: sides[level % 2] ?? 'right' }], doc);
        target = id;
      }
      const result = run(
        [{ op: 'add', use: 'caw.health', beside: target, side: sides[MAX_DEPTH % 2] ?? 'right' }],
        doc,
      );
      expect(codes(result)).toEqual(['layout_depth']);
      expect(result.ok ? '' : result.findings[0]?.path).toBe('/ops/0');
    });
  });

  describe('remove, move, hide and show', () => {
    it('LAY-L1b collapses a tab group of one into a panel and keeps the size of its entry', () => {
      const tabs = applied([{ op: 'add', use: 'caw.health', id: 'b', into: 'tokens' }]);
      const doc = applied([{ op: 'remove', panel: 'b' }], tabs);
      expect(doc).toEqual(before);
    });

    it('LAY-L1b removes a parked panel without touching the tree', () => {
      const doc = applied([{ op: 'remove', panel: 'health' }]);
      expect(doc.root).toEqual(before.root);
      expect(Object.keys(doc.panels).sort()).toEqual(['projects', 'terminal', 'tokens']);
    });

    it('LAY-L1b keeps the id and the config of a moved panel', () => {
      const doc = applied([{ op: 'move', panel: 'terminal', into: 'tokens' }]);
      expect(doc.panels['terminal']).toEqual(before.panels['terminal']);
    });

    it('LAY-L1b leaves a lone panel where it is when it moves to a window edge', () => {
      const lone = flat(1);
      expect(applied([{ op: 'move', panel: 'p0', side: 'left' }], lone)).toEqual(lone);
    });

    it('LAY-L1b shows a parked panel at the place of the op', () => {
      const doc = applied([{ op: 'show', panel: 'health', into: 'tokens' }]);
      expect(doc.root.type === 'split' && doc.root.children[1]?.node).toEqual({
        type: 'tabs',
        active: 'health',
        items: ['tokens', 'health'],
      });
    });
  });

  describe('resize', () => {
    it('LAY-L1b with up reaches a nested split child and sets that child only', () => {
      const doc = applied([{ op: 'resize', panel: 'terminal', size: { weight: 7 }, up: 1 }]);
      expect(before.root.type).toBe('split');
      if (before.root.type !== 'split' || doc.root.type !== 'split') return;
      expect(doc.root.children[0]).toEqual({ ...before.root.children[0], size: { weight: 7 } });
      expect(doc.root.children[1]).toEqual(before.root.children[1]);
      expect(doc.panels).toEqual(before.panels);
    });

    it('LAY-L1b sets the entry of the tab group for a tab, and leaves the sibling weights alone', () => {
      const tabs = applied([{ op: 'add', use: 'caw.health', id: 'b', into: 'terminal' }]);
      const doc = applied([{ op: 'resize', panel: 'b', size: { weight: 2.00049 }, min: { px: 100 } }], tabs);
      const row = doc.root.type === 'split' ? doc.root.children[0]?.node : undefined;
      expect(row?.type === 'split' && row.children.map((c) => [c.size, c.min])).toEqual([
        [{ px: 320 }, { px: 240 }],
        [{ weight: 2 }, { px: 100 }],
      ]);
    });

    it('LAY-L1b has no slot for the root', () => {
      const result = run([{ op: 'resize', panel: 'p0', size: { weight: 2 } }], flat(1));
      expect(codes(result)).toEqual(['op_size_no_slot']);
      expect(result.ok ? '' : result.findings[0]?.path).toBe('/ops/0/panel');
    });
  });

  describe('set', () => {
    it('LAY-L1b merges the config at the top level; null removes a key and a title', () => {
      const first = applied([{ op: 'set', panel: 'tokens', config: { nested: { a: 1, b: 2 }, limit: 5 }, title: 'T' }]);
      const second = applied(
        [{ op: 'set', panel: 'tokens', config: { nested: { c: 3 }, range: null, absent: null }, title: null }],
        first,
      );
      expect(second.panels['tokens']).toEqual({ use: 'caw.tokens.usage', config: { nested: { c: 3 }, limit: 5 } });
    });

    it('LAY-L1b keeps the x- notes of the panel and works on a parked one', () => {
      const noted = document({ ...before, panels: { ...before.panels, health: { use: 'caw.health', 'x-why': 'y' } } });
      const doc = applied([{ op: 'set', panel: 'health', config: { limit: 3 } }], noted);
      expect(doc.panels['health']).toEqual({ use: 'caw.health', config: { limit: 3 }, 'x-why': 'y' });
    });

    it('LAY-L1b refuses a merged config over the byte limit', () => {
      const half = 'a'.repeat(CONFIG_MAX_BYTES / 2);
      const first = applied([{ op: 'set', panel: 'tokens', config: { one: half } }]);
      const result = run([{ op: 'set', panel: 'tokens', config: { two: half } }], first);
      expect(codes(result)).toEqual(['config_too_large']);
    });
  });

  it('LAY-L1b answers with findings, never a throw, for values that are no ops', () => {
    const cyclic: Record<string, unknown> = { op: 'set', panel: 'tokens' };
    cyclic['config'] = cyclic;
    for (const raw of [null, 5, 'add', [], {}, cyclic]) {
      const result = applyOps(before, [raw as LayoutOp]);
      expect(result.ok).toBe(false);
      expect(result.ok ? 0 : result.findings.length).toBeGreaterThan(0);
    }
  });
});
