// What a data panel draws (ADR 0132): the answer of its source read through its view, as plain data. Pure. It reads only the
// fields the source table lists (default deny holds here too, whatever the config says), every string is cleaned and cut, and
// an answer or a value of another shape is drawn as nothing instead of thrown.
import { LIFECYCLE_STATES, SessionIdSchema, type LifecycleState } from '@mcs/shared';
import {
  DATA_LIMITS,
  DATA_SOURCES,
  LOCAL_TEXT_MAX,
  localize,
  renderAccepts,
  sanitizeCellText,
  type DataCell,
  type DataFieldDefinition,
  type DataPanelConfig,
  type DataRender,
  type DataSourceDefinition,
  type FieldKind,
  type LocalText,
} from '@mcs/shared/layout';

import { readPath } from './read-path.ts';
import { aggregate, type DataTile } from './stats.ts';

type CellValue =
  | { readonly kind: 'none' }
  | { readonly kind: 'text' | 'badge'; readonly text: string }
  /** Numbers, tokens, milliseconds, bytes and a percentage of 0 to 100. */
  | { readonly kind: 'num' | 'tok' | 'dur' | 'bytes' | 'pct'; readonly value: number }
  /** A time shown as an age or as a date. */
  | { readonly kind: 'rel' | 'time'; readonly iso: string }
  | { readonly kind: 'state'; readonly state: LifecycleState }
  | { readonly kind: 'flag'; readonly value: boolean };

/** `session`: the id of a session the cell opens; it has passed the schema of a session id. */
export type Cell = CellValue & { readonly session?: string };

export interface TableRow {
  /** Unique among the rows of the model. */
  readonly key: string;
  readonly cells: readonly Cell[];
}

export interface ListRow {
  readonly key: string;
  readonly primary: Cell;
  /** `null`: the view has no such slot. */
  readonly secondary: Cell | null;
  readonly meta: Cell | null;
  readonly badge: Cell | null;
}

export interface Tile {
  readonly label: string;
  readonly cell: Cell;
  /** The figure is a lower bound: the server has more rows. */
  readonly atLeast: boolean;
}

interface ViewFacts {
  /** A table or a list without a row. */
  readonly empty: boolean;
  /** The `empty` text of the config; `null`: the view says its own. */
  readonly emptyText: string | null;
  /** There is more than what is shown or counted. */
  readonly truncated: boolean;
}

export type ViewModel = ViewFacts &
  (
    | { readonly kind: 'table'; readonly columns: readonly string[]; readonly rows: readonly TableRow[] }
    | { readonly kind: 'list'; readonly rows: readonly ListRow[] }
    | { readonly kind: 'stats'; readonly tiles: readonly Tile[] }
  );

const NONE: Cell = { kind: 'none' };

/** The render of a field kind when the config names none. A switch: a new kind without a case does not compile. */
function defaultRender(kind: FieldKind): DataRender {
  switch (kind) {
    case 'text':
    case 'string':
    case 'id':
      return 'text';
    case 'int':
    case 'number':
      return 'number';
    case 'ms':
      return 'duration';
    case 'bytes':
      return 'bytes';
    case 'tokens':
      return 'tokens';
    case 'pct':
      return 'percent';
    case 'iso':
      return 'relative-time';
    case 'bool':
    case 'enum':
      return 'badge';
    case 'state':
      return 'state';
  }
}

const NUMBER_CELLS = { number: 'num', tokens: 'tok', duration: 'dur', bytes: 'bytes', percent: 'pct' } as const;

/** Flags of an answer that was cut although it has no cursor: the board, the usage report and a capped scan. */
const CUT_FLAGS = ['truncated', 'rowsTruncated', 'scanCapped'];

function hasMore(data: unknown): boolean {
  return typeof readPath(data, 'nextCursor') === 'string' || CUT_FLAGS.some((flag) => readPath(data, flag) === true);
}

/** A string or a number as clean text; `null` when nothing is left of it. */
function cleanText(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) return null;
  const text = sanitizeCellText(String(value), maxChars);
  return text === '' ? null : text;
}

function valueCell(value: unknown, render: DataRender, maxChars: number): Cell {
  switch (render) {
    case 'text':
    case 'badge': {
      if (render === 'badge' && typeof value === 'boolean') return { kind: 'flag', value };
      const text = cleanText(value, maxChars);
      return text === null ? NONE : { kind: render, text };
    }
    case 'number':
    case 'tokens':
    case 'duration':
    case 'bytes':
    case 'percent':
      return typeof value === 'number' && Number.isFinite(value) ? { kind: NUMBER_CELLS[render], value } : NONE;
    case 'relative-time':
    case 'time': {
      // the length of a cell is for its text: a cut time does not parse, or parses to another time
      const iso = typeof value === 'string' ? cleanText(value, DATA_LIMITS.cellCharsMax) : null;
      if (iso === null || Number.isNaN(Date.parse(iso))) return NONE;
      return { kind: render === 'time' ? 'time' : 'rel', iso };
    }
    case 'state': {
      const state = LIFECYCLE_STATES.find((candidate) => candidate === value);
      return state === undefined ? NONE : { kind: 'state', state };
    }
  }
}

const fieldOf = (fields: readonly DataFieldDefinition[], path: string): DataFieldDefinition | undefined =>
  fields.find((field) => field.path === path);

const rowFields = (source: DataSourceDefinition): readonly DataFieldDefinition[] => source.collection?.fields ?? [];

/** The session the cell opens: the field must be a session id of the table, and its value must be one. */
function sessionOf(source: DataSourceDefinition, row: unknown, path: string): string | undefined {
  if (fieldOf(rowFields(source), path)?.linkSession !== true) return undefined;
  const id = SessionIdSchema.safeParse(readPath(row, path));
  return id.success ? id.data : undefined;
}

function cellOf(source: DataSourceDefinition, row: unknown, spec: DataCell): Cell {
  const field = fieldOf(rowFields(source), spec.field);
  if (field === undefined || !renderAccepts(spec.render, field.kind)) return NONE;
  const cell = valueCell(readPath(row, spec.field), spec.render, spec.maxChars ?? DATA_LIMITS.cellCharsDefault);
  const session = spec.link === undefined ? undefined : sessionOf(source, row, spec.link.session);
  return cell.kind === 'none' || session === undefined ? cell : { ...cell, session };
}

/** One key per row: the row key of the view or the source, or the position where that is missing or repeated. */
function keyRows(source: DataSourceDefinition, rows: readonly unknown[], rowKey: string | undefined) {
  const path = rowKey ?? source.collection?.rowKey ?? '';
  const listed = fieldOf(rowFields(source), path) !== undefined;
  const seen = new Set<string>();
  return rows.map((row, index) => {
    const value = listed ? cleanText(readPath(row, path), DATA_LIMITS.cellCharsMax) : null;
    const own = value === null ? null : `k:${value}`;
    if (own === null || seen.has(own)) return { row, key: `i:${String(index)}` };
    seen.add(own);
    return { row, key: own };
  });
}

/** Whether the tile names only listed fields: of the response for `value`, of a row for the rest. */
function tileKind(source: DataSourceDefinition, tile: DataTile): FieldKind | undefined {
  const { value, where } = tile;
  if (value.agg === 'value') return fieldOf(source.rootFields, value.field)?.kind;
  if (where !== undefined && fieldOf(rowFields(source), where.field) === undefined) return undefined;
  if (value.agg !== 'count') return fieldOf(rowFields(source), value.field)?.kind;
  return source.collection === null ? undefined : 'int';
}

function tileOf(
  source: DataSourceDefinition,
  tile: DataTile,
  rows: readonly unknown[],
  data: unknown,
  locale: string,
): Tile {
  const label = words(tile.label, locale);
  const kind = tileKind(source, tile);
  if (kind === undefined) return { label, cell: NONE, atLeast: false };
  const render = tile.render ?? defaultRender(kind);
  const { value, atLeast } = aggregate(tile, rows, data, hasMore(data));
  const cell = renderAccepts(render, kind) ? valueCell(value, render, DATA_LIMITS.cellCharsDefault) : NONE;
  return { label, cell, atLeast: atLeast && cell.kind !== 'none' };
}

/** A title, a label or the empty text of the config in the language of the page. */
function words(text: LocalText, locale: string): string {
  return sanitizeCellText(localize(text, locale), LOCAL_TEXT_MAX);
}

export function buildViewModel(config: DataPanelConfig, data: unknown, locale: string): ViewModel {
  const source = DATA_SOURCES[config.source];
  const { view } = config;
  const emptyText = config.empty === undefined ? null : words(config.empty, locale);
  const found = source.collection === null ? undefined : readPath(data, source.collection.path);
  const rows: readonly unknown[] = Array.isArray(found) ? found : [];
  if (view.kind === 'stats') {
    // a figure counts every row that was fetched, not only those a table would show
    const tiles = view.tiles.map((tile) => tileOf(source, tile, rows, data, locale));
    // a value of the response is whole, whatever was left out of the rows
    const truncated = hasMore(data) && view.tiles.some((tile) => tile.value.agg !== 'value');
    return { kind: 'stats', tiles, empty: false, emptyText, truncated };
  }
  const shown = rows.slice(0, source.collection?.maxRows ?? 0);
  const facts: ViewFacts = {
    empty: shown.length === 0,
    emptyText,
    truncated: hasMore(data) || rows.length > shown.length,
  };
  const keyed = keyRows(source, shown, view.rowKey);
  if (view.kind === 'table') {
    return {
      ...facts,
      kind: 'table',
      columns: view.columns.map((column) => words(column.title, locale)),
      rows: keyed.map(({ row, key }) => ({ key, cells: view.columns.map((column) => cellOf(source, row, column)) })),
    };
  }
  const slot = (row: unknown, spec: DataCell | undefined): Cell | null =>
    spec === undefined ? null : cellOf(source, row, spec);
  return {
    ...facts,
    kind: 'list',
    rows: keyed.map(({ row, key }) => ({
      key,
      primary: cellOf(source, row, view.primary),
      secondary: slot(row, view.secondary),
      meta: slot(row, view.meta),
      badge: slot(row, view.badge),
    })),
  };
}
