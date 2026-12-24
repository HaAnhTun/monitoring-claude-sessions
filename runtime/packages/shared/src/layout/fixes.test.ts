import { describe, expect, it } from 'vitest';

import { applyOps } from './apply-ops.ts';
import { DEFAULT_LAYOUT } from './builtin.ts';
import type { JsonPatchOp } from './findings.ts';
import { applyFix } from './fixes.ts';
import { cloneJson } from './json.ts';

const value = { a: { b: [1, 2, 3] }, 'c/d': { '~e': true } };

function applied(fix: JsonPatchOp[], input: unknown = value): unknown {
  const result = applyFix(input, fix);
  if (!result.ok) throw new Error(`refused at ${String(result.failedAt)}`);
  return result.value;
}

describe('layout fixes', () => {
  it('LAY-L1c applies add, replace and remove to objects and arrays', () => {
    expect(applied([{ op: 'add', path: '/a/x', value: 1 }])).toMatchObject({ a: { b: [1, 2, 3], x: 1 } });
    expect(applied([{ op: 'add', path: '/a/b/1', value: 9 }])).toMatchObject({ a: { b: [1, 9, 2, 3] } });
    expect(applied([{ op: 'add', path: '/a/b/-', value: 4 }])).toMatchObject({ a: { b: [1, 2, 3, 4] } });
    expect(applied([{ op: 'add', path: '/a/b/3', value: 4 }])).toMatchObject({ a: { b: [1, 2, 3, 4] } });
    expect(applied([{ op: 'replace', path: '/a/b/0', value: 0 }])).toMatchObject({ a: { b: [0, 2, 3] } });
    expect(applied([{ op: 'remove', path: '/a/b/1' }])).toMatchObject({ a: { b: [1, 3] } });
    expect(applied([{ op: 'remove', path: '/a' }])).toEqual({ 'c/d': { '~e': true } });
    expect(applied([{ op: 'replace', path: '/c~1d/~0e', value: false }])).toMatchObject({ 'c/d': { '~e': false } });
    expect(applied([{ op: 'replace', path: '', value: 7 }])).toBe(7);
  });

  it('LAY-L1c writes neither into the input nor into the values of the fix', () => {
    const input = cloneJson(value);
    const added = { list: [1] };
    const out = applied(
      [
        { op: 'add', path: '/new', value: added },
        { op: 'add', path: '/new/list/-', value: 2 },
      ],
      input,
    );
    expect(out).toMatchObject({ new: { list: [1, 2] } });
    expect(input).toEqual(value);
    expect(added).toEqual({ list: [1] });
  });

  it('LAY-L1c applies all or nothing and says which entry failed', () => {
    const refused: JsonPatchOp[] = [
      { op: 'replace', path: '/a/none', value: 1 },
      { op: 'remove', path: '/a/none' },
      { op: 'remove', path: '/a/b/3' },
      { op: 'replace', path: '/a/b/-', value: 1 },
      { op: 'add', path: '/a/b/5', value: 1 },
      { op: 'add', path: '/a/b/01', value: 1 },
      { op: 'add', path: '/none/deeper', value: 1 },
      { op: 'add', path: '/a/b/0/deeper', value: 1 },
      { op: 'add', path: 'a', value: 1 },
      { op: 'add', path: '/a/x' },
      { op: 'remove', path: '' },
    ];
    for (const entry of refused) {
      expect(applyFix(value, [{ op: 'add', path: '/ok', value: 1 }, entry]), entry.path).toEqual({
        ok: false,
        failedAt: 1,
      });
    }
  });

  it('LAY-L1c never touches a prototype', () => {
    const out = applied([{ op: 'add', path: '/__proto__', value: { polluted: true } }], {});
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.keys(out as object)).toEqual(['__proto__']);
    expect(applyFix({}, [{ op: 'add', path: '/__proto__/polluted', value: true }]).ok).toBe(false);
    expect(applyFix({}, [{ op: 'add', path: '/constructor/prototype/polluted', value: true }]).ok).toBe(false);
    expect(Reflect.get({}, 'polluted')).toBeUndefined();
  });

  it('LAY-L1c answers a refusal, not a throw, for a value too deep to copy', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 100_000; i += 1) deep = [deep];
    expect(applyFix(deep, [{ op: 'add', path: '/-', value: 1 }]).ok).toBe(false);
  });

  it('LAY-L1c repairs a request of operations with the fix of applyOps', () => {
    const request = { ops: [{ op: 'remove', panel: 'terminl' }] } as const;
    const refused = applyOps(DEFAULT_LAYOUT, request.ops);
    const fix = refused.ok ? undefined : refused.findings[0]?.fix;
    expect(applied(fix ?? [], request)).toEqual({ ops: [{ op: 'remove', panel: 'terminal' }] });
  });
});
