import { describe, expect, it } from 'vitest';

import { readPath } from './read-path.ts';

describe('readPath', () => {
  const row = { label: 'a', state: { state: 'working' }, cost: null, list: [{ x: 1 }], zero: 0, no: false };

  it('DP-07 reads a dotted path of own properties and keeps falsy values', () => {
    expect(readPath(row, 'label')).toBe('a');
    expect(readPath(row, 'state.state')).toBe('working');
    expect(readPath(row, 'zero')).toBe(0);
    expect(readPath(row, 'no')).toBe(false);
    expect(readPath(row, 'cost')).toBeNull();
  });

  it('DP-07 gives undefined for a missing step, a step through null, a scalar or an array', () => {
    expect(readPath(row, 'missing')).toBeUndefined();
    expect(readPath(row, 'cost.amount')).toBeUndefined();
    expect(readPath(row, 'label.length')).toBeUndefined();
    expect(readPath(row, 'list.length')).toBeUndefined();
    expect(readPath(row, 'list.0')).toBeUndefined();
    expect(readPath(null, 'label')).toBeUndefined();
    expect(readPath('text', 'length')).toBeUndefined();
  });

  it('DP-07 reads no inherited property and never walks to a prototype', () => {
    const inherited: unknown = Object.create({ label: 'from the prototype' });
    expect(readPath(inherited, 'label')).toBeUndefined();
    for (const path of ['__proto__', 'constructor', 'prototype', 'state.constructor', 'toString', 'hasOwnProperty']) {
      expect(readPath(row, path), path).toBeUndefined();
    }
    // a key of that name that JSON really holds is refused as well
    const parsed: unknown = JSON.parse('{"constructor":"x","__proto__":{"a":1},"prototype":2}');
    for (const path of ['constructor', '__proto__.a', 'prototype']) {
      expect(readPath(parsed, path), path).toBeUndefined();
    }
  });
});
