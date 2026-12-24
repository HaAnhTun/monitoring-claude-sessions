import { describe, expect, it } from 'vitest';

import { jsonShapeFindings } from './json-shape.ts';
import { JsonValueSchema, cloneJson, utf8ByteLength, type JsonValue } from './json.ts';
import { JSON_MAX_DEPTH, JSON_MAX_NODES, MAX_DEPTH, PATH_SEGMENT_MAX } from './limits.ts';

const nestedArrays = (depth: number): unknown => JSON.parse('['.repeat(depth) + ']'.repeat(depth));
const codes = (value: unknown): string[] => jsonShapeFindings(value).map((f) => f.code);

describe('JSON shape guard', () => {
  it('LAY-L1a allows the container depth a layout of the maximum tree depth needs', () => {
    // one level for the document, then node, children array and child object per tree level, then the tab items
    expect(JSON_MAX_DEPTH).toBeGreaterThanOrEqual(3 * MAX_DEPTH);
    expect(codes(nestedArrays(JSON_MAX_DEPTH))).toEqual([]);
    expect(codes(nestedArrays(JSON_MAX_DEPTH + 1))).toEqual(['json_too_deep']);
  });

  it('LAY-L1a walks a 100,000-deep value without recursion', () => {
    expect(codes(nestedArrays(100_000))).toEqual(['json_too_deep']);
  });

  it('LAY-L1a counts every value as a node', () => {
    const filled = (length: number): number[] => Array.from({ length }, () => 1);
    expect(codes(filled(JSON_MAX_NODES - 1))).toEqual([]);
    const over = jsonShapeFindings(filled(JSON_MAX_NODES));
    expect(over.map((f) => f.code)).toEqual(['json_too_deep']);
    expect(over[0]?.hint).toEqual({ maxNodes: JSON_MAX_NODES });
  });

  it('LAY-L1a stops on a cyclic value', () => {
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    expect(codes(cyclic)).toEqual(['json_too_deep']);
  });

  it('LAY-L1a reports a __proto__ key, which the schemas would drop silently', () => {
    const found = jsonShapeFindings(JSON.parse('{"a":[{"__proto__":{"x":1}}]}'));
    expect(found.map((f) => [f.code, f.path])).toEqual([['field_unknown', '/a/0/__proto__']]);
  });

  it('LAY-L1a cuts the path of a __proto__ key before an ancestor key that is unsafe or long', () => {
    const paths = (key: string): string[] => {
      const text = `{"ok":{${JSON.stringify(key)}:{"__proto__":1}}}`;
      return jsonShapeFindings(JSON.parse(text)).map((f) => f.path);
    };
    expect(paths(`a${String.fromCodePoint(0x202e)}b`)).toEqual(['/ok']);
    expect(paths('k'.repeat(5_000))).toEqual(['/ok']);
    expect(paths('k'.repeat(PATH_SEGMENT_MAX))).toEqual([`/ok/${'k'.repeat(PATH_SEGMENT_MAX)}/__proto__`]);
  });

  it('LAY-L1a accepts primitives', () => {
    for (const value of [null, 1, 'a', true]) expect(codes(value)).toEqual([]);
  });

  it('LAY-L1a JsonValue takes JSON only, clones deeply and counts UTF-8 bytes', () => {
    const value: JsonValue = { a: [1, 'b', true, null, { c: 2 }] };
    expect(JsonValueSchema.parse(value)).toEqual(value);
    for (const bad of [undefined, Number.NaN, Number.POSITIVE_INFINITY, () => 1, { a: undefined }]) {
      expect(JsonValueSchema.safeParse(bad).success).toBe(false);
    }
    const copy = cloneJson(value);
    expect(copy).toEqual(value);
    expect(copy).not.toBe(value);
    const cps = [0x61, 0xe9, 0x20ac, 0x1f642];
    expect(utf8ByteLength(String.fromCodePoint(...cps))).toBe(1 + 2 + 3 + 4);
  });
});
