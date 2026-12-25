// The aggregates of a stats tile, over the rows the panel fetched. Pure.
import type { DataView } from '@mcs/shared/layout';

import { readPath } from './read-path.ts';

export type DataTile = Extract<DataView, { kind: 'stats' }>['tiles'][number];

export interface Aggregate {
  /** `null` or `undefined`: there is nothing to show. */
  readonly value: unknown;
  /** The server has more rows, and they can only make the figure larger. */
  readonly atLeast: boolean;
}

function numbersOf(rows: readonly unknown[], field: string): number[] {
  const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
  return rows.map((row) => readPath(row, field)).filter(isNumber);
}

/**
 * The figure of one tile: `rows` are the rows of the page, `response` the whole answer (for `value`), `more` says that the
 * server has further rows. No amount of a source is below zero, so more rows never lower a sum.
 */
export function aggregate(
  tile: Pick<DataTile, 'value' | 'where'>,
  rows: readonly unknown[],
  response: unknown,
  more: boolean,
): Aggregate {
  const { value, where } = tile;
  if (value.agg === 'value') return { value: readPath(response, value.field), atLeast: false };
  const matching = where === undefined ? rows : rows.filter((row) => readPath(row, where.field) === where.equals);
  if (value.agg === 'count') return { value: matching.length, atLeast: more };
  if (value.agg === 'first') return { value: readPath(matching[0], value.field) ?? null, atLeast: false };
  if (matching.length === 0) return { value: value.agg === 'sum' ? 0 : null, atLeast: more && value.agg === 'sum' };
  const numbers = numbersOf(matching, value.field);
  if (numbers.length === 0) return { value: null, atLeast: false };
  const sum = (): number => numbers.reduce((total, next) => total + next, 0);
  switch (value.agg) {
    case 'sum':
      return { value: sum(), atLeast: more };
    case 'max':
      return { value: numbers.reduce((a, b) => Math.max(a, b)), atLeast: more };
    case 'min':
      return { value: numbers.reduce((a, b) => Math.min(a, b)), atLeast: false };
    case 'avg':
      return { value: sum() / numbers.length, atLeast: false };
  }
}
