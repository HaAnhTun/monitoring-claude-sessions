import { describe, expect, it } from 'vitest';

import { aggregate, type DataTile } from './stats.ts';

const ROWS = [
  { kind: 'subagent', tokens: 10, label: 'a' },
  { kind: 'main', tokens: null, label: 'b' },
  { kind: 'subagent', tokens: 30, label: 'c' },
];
const tile = (value: DataTile['value'], where?: DataTile['where']) => ({ value, where });
const WHERE_SUB = { field: 'kind', equals: 'subagent' };

describe('aggregate', () => {
  it('DP-07 counts, adds and compares the numbers of the rows, and leaves an empty value out', () => {
    const of = (value: DataTile['value']) => aggregate(tile(value), ROWS, {}, false).value;
    expect(of({ agg: 'count' })).toBe(3);
    expect(of({ agg: 'sum', field: 'tokens' })).toBe(40);
    expect(of({ agg: 'max', field: 'tokens' })).toBe(30);
    expect(of({ agg: 'min', field: 'tokens' })).toBe(10);
    expect(of({ agg: 'avg', field: 'tokens' })).toBe(20);
    expect(of({ agg: 'first', field: 'label' })).toBe('a');
  });

  it('DP-07 applies where before the aggregate', () => {
    expect(aggregate(tile({ agg: 'count' }, WHERE_SUB), ROWS, {}, false).value).toBe(2);
    expect(aggregate(tile({ agg: 'sum', field: 'tokens' }, WHERE_SUB), ROWS, {}, false).value).toBe(40);
    expect(
      aggregate(tile({ agg: 'first', field: 'label' }, { field: 'kind', equals: 'main' }), ROWS, {}, false),
    ).toEqual({ value: 'b', atLeast: false });
    expect(aggregate(tile({ agg: 'count' }, { field: 'tokens', equals: 30 }), ROWS, {}, false).value).toBe(1);
    // the comparison is of type and value
    expect(aggregate(tile({ agg: 'count' }, { field: 'tokens', equals: '30' }), ROWS, {}, false).value).toBe(0);
  });

  it('DP-07 a sum of no row is zero, a sum or an extreme of empty values is nothing', () => {
    const none = { field: 'kind', equals: 'workflow' };
    expect(aggregate(tile({ agg: 'sum', field: 'tokens' }, none), ROWS, {}, false).value).toBe(0);
    for (const agg of ['max', 'min', 'avg', 'first'] as const) {
      expect(aggregate(tile({ agg, field: 'tokens' }, none), ROWS, {}, false).value, agg).toBeNull();
    }
    const empty = [{ tokens: null }, {}];
    expect(aggregate(tile({ agg: 'sum', field: 'tokens' }), empty, {}, true)).toEqual({ value: null, atLeast: false });
  });

  it('DP-07 more rows on the server make a count, a sum and a maximum a lower bound, and nothing else', () => {
    const bound = (value: DataTile['value']) => aggregate(tile(value), ROWS, { total: 1 }, true).atLeast;
    expect(bound({ agg: 'count' })).toBe(true);
    expect(bound({ agg: 'sum', field: 'tokens' })).toBe(true);
    expect(bound({ agg: 'max', field: 'tokens' })).toBe(true);
    expect(bound({ agg: 'min', field: 'tokens' })).toBe(false);
    expect(bound({ agg: 'avg', field: 'tokens' })).toBe(false);
    expect(bound({ agg: 'first', field: 'label' })).toBe(false);
    expect(bound({ agg: 'value', field: 'total' })).toBe(false);
    expect(aggregate(tile({ agg: 'count' }), ROWS, {}, false).atLeast).toBe(false);
  });

  it('DP-07 value reads the response itself', () => {
    const response = { totals: { sessions: 4 } };
    expect(aggregate(tile({ agg: 'value', field: 'totals.sessions' }), [], response, false).value).toBe(4);
    expect(aggregate(tile({ agg: 'value', field: 'totals.cost' }), [], response, false).value).toBeUndefined();
  });
});
