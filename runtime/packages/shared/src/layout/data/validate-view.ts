// The fields a view names (ADR 0131): readable in its source and scope, with a fitting render, a session id behind a link and
// a kind that fits the aggregate and `where`. It reads the raw view and skips what has the wrong shape, which the schema
// reports: a finding of one column does not wait for the repair of another.
import { makeFinding, safePointer, type Finding } from '../findings.ts';
import { isPlainObject } from '../json.ts';
import { FieldPathSchema } from './config.ts';
import { DATA_RENDERS, renderAccepts, type FieldKind } from './field-kinds.ts';
import { replaceFix, shortToken, suggest, type Segments } from './fixes.ts';
import type { DataFieldDefinition, DataSourceDefinition, DataSourceId } from './source-types.ts';
import { DATA_SOURCES } from './sources/index.ts';

const NUMERIC_KINDS: readonly FieldKind[] = ['int', 'number', 'ms', 'bytes', 'tokens', 'pct'];
const NUMERIC_AGGS: readonly string[] = ['sum', 'max', 'min', 'avg'];
const ROW_AGGS: readonly string[] = ['count', 'first', ...NUMERIC_AGGS];
const LIST_SLOTS = ['primary', 'secondary', 'meta', 'badge'] as const;

/** Where a field of a view is looked up: the rows of the collection, or the response itself. */
interface Scope {
  readonly name: 'row' | 'response';
  /** In front of a field path, to compare it with the excluded paths, which start at the response. */
  readonly prefix: string;
  readonly fields: readonly DataFieldDefinition[];
}

interface Context {
  readonly source: DataSourceDefinition;
  /** `null` for a source with no rows. */
  readonly rows: Scope | null;
  readonly response: Scope;
  readonly findings: Finding[];
}

type Raw = Readonly<Record<string, unknown>>;

const memberOf = (holder: unknown, key: string): unknown =>
  isPlainObject(holder) && Object.hasOwn(holder, key) ? holder[key] : undefined;

function refuseField(context: Context, scope: Scope, name: string, at: Segments): void {
  const { source, findings } = context;
  const full = `${scope.prefix}${name}`;
  const excluded = source.excluded.find((entry) => full === entry.path || full.startsWith(`${entry.path}.`));
  if (excluded !== undefined) {
    findings.push(
      makeFinding('field_excluded', safePointer(at), {
        message: `"${shortToken(name)}" of source ${source.id} may not be read`,
        hint: { source: source.id, reason: excluded.reason },
      }),
    );
    return;
  }
  const { near, only } = suggest(
    name,
    scope.fields.map((field) => field.path),
  );
  findings.push(
    makeFinding('field_unknown', safePointer(at), {
      message: `"${shortToken(name)}" is not a readable field of source ${source.id}`,
      hint: { source: source.id, scope: scope.name, ...(near.length === 0 ? {} : { didYouMean: near }) },
      fix: only === undefined ? undefined : replaceFix(at, only),
    }),
  );
}

/** The field a path names; `undefined` when it names none, with its finding unless the shape is wrong. */
function resolve(context: Context, scope: Scope | null, name: unknown, at: Segments): DataFieldDefinition | undefined {
  const path = FieldPathSchema.safeParse(name);
  if (scope === null || !path.success) return undefined;
  const field = scope.fields.find((candidate) => candidate.path === path.data);
  if (field === undefined) refuseField(context, scope, path.data, at);
  return field;
}

function checkRender(context: Context, render: unknown, kind: FieldKind, at: Segments): void {
  const named = DATA_RENDERS.find((candidate) => candidate === render);
  if (named === undefined || renderAccepts(named, kind)) return;
  const allowed = DATA_RENDERS.filter((candidate) => renderAccepts(candidate, kind));
  const [only, more] = allowed;
  context.findings.push(
    makeFinding('render_mismatch', safePointer(at), {
      message: `the render "${named}" does not fit a field of kind ${kind}`,
      hint: { kind, allowed },
      fix: only !== undefined && more === undefined ? replaceFix(at, only) : undefined,
    }),
  );
}

function checkLink(context: Context, link: unknown, at: Segments): void {
  const session = memberOf(link, 'session');
  if (context.rows === null || !FieldPathSchema.safeParse(session).success) return;
  const links = context.rows.fields.filter((field) => field.linkSession === true).map((field) => field.path);
  if (links.some((path) => path === session)) return;
  const [only, more] = links;
  context.findings.push(
    makeFinding('link_invalid', safePointer(at), {
      message: `a link of source ${context.source.id} needs a session id field`,
      hint: { allowed: links },
      fix: only !== undefined && more === undefined ? replaceFix(at, only) : undefined,
    }),
  );
}

function checkCell(context: Context, cell: unknown, at: Segments): void {
  if (!isPlainObject(cell)) return;
  const field = resolve(context, context.rows, memberOf(cell, 'field'), [...at, 'field']);
  if (field !== undefined) checkRender(context, memberOf(cell, 'render'), field.kind, [...at, 'render']);
  checkLink(context, memberOf(cell, 'link'), [...at, 'link', 'session']);
}

/** The type of value `where` compares a field of the kind with. */
const comparedAs = (kind: FieldKind): 'number' | 'boolean' | 'string' =>
  NUMERIC_KINDS.includes(kind) ? 'number' : kind === 'bool' ? 'boolean' : 'string';

function checkWhere(context: Context, where: Raw, at: Segments): void {
  const field = resolve(context, context.rows, memberOf(where, 'field'), [...at, 'field']);
  const equals = memberOf(where, 'equals');
  const type = typeof equals;
  if (field === undefined || (type !== 'string' && type !== 'number' && type !== 'boolean')) return;
  const path = safePointer([...at, 'equals']);
  if (type !== comparedAs(field.kind)) {
    const hint = { kind: field.kind, expected: comparedAs(field.kind) };
    context.findings.push(
      makeFinding('agg_invalid', path, { message: `where needs a ${hint.expected} for this field`, hint }),
    );
    return;
  }
  const { values } = field;
  if (typeof equals !== 'string' || values === undefined || values.includes(equals)) return;
  const { near, only } = suggest(equals, values);
  context.findings.push(
    makeFinding('agg_invalid', path, {
      message: 'where compares with a value that the field never has',
      hint: { kind: field.kind, allowed: [...values], ...(near.length === 0 ? {} : { didYouMean: near }) },
      fix: only === undefined ? undefined : replaceFix([...at, 'equals'], only),
    }),
  );
}

/** The kind of what a tile shows; `undefined` when its value names nothing that can be counted. */
function checkValue(context: Context, value: unknown, at: Segments): FieldKind | undefined {
  const agg = memberOf(value, 'agg');
  const name = memberOf(value, 'field');
  if (agg === 'value') return resolve(context, context.response, name, [...at, 'field'])?.kind;
  if (typeof agg !== 'string' || !ROW_AGGS.includes(agg)) return undefined;
  if (context.rows === null) {
    context.findings.push(
      makeFinding('collection_unknown', safePointer([...at, 'agg']), {
        message: `source ${context.source.id} has no rows to count over`,
        hint: { source: context.source.id, allowed: ['value'] },
      }),
    );
    return undefined;
  }
  if (agg === 'count') return 'int';
  const field = resolve(context, context.rows, name, [...at, 'field']);
  if (field !== undefined && NUMERIC_AGGS.includes(agg) && !NUMERIC_KINDS.includes(field.kind)) {
    context.findings.push(
      makeFinding('agg_invalid', safePointer([...at, 'field']), {
        message: `${agg} needs a numeric field`,
        hint: { kind: field.kind },
      }),
    );
    return undefined;
  }
  return field?.kind;
}

function checkTile(context: Context, tile: unknown, at: Segments): void {
  if (!isPlainObject(tile)) return;
  const value = memberOf(tile, 'value');
  const kind = checkValue(context, value, [...at, 'value']);
  if (kind !== undefined) checkRender(context, memberOf(tile, 'render'), kind, [...at, 'render']);
  const where = memberOf(tile, 'where');
  if (!isPlainObject(where)) return;
  if (memberOf(value, 'agg') !== 'value') {
    checkWhere(context, where, [...at, 'where']);
    return;
  }
  context.findings.push(
    makeFinding('view_invalid', safePointer([...at, 'where']), {
      message: 'where selects rows, and a value of the response has none',
      hint: { issue: 'where_without_rows' },
    }),
  );
}

const itemsOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

export function checkView(id: DataSourceId, view: Raw): Finding[] {
  const source = DATA_SOURCES[id];
  const { collection } = source;
  const context: Context = {
    source,
    rows: collection === null ? null : { name: 'row', prefix: `${collection.path}.`, fields: collection.fields },
    response: { name: 'response', prefix: '', fields: source.rootFields },
    findings: [],
  };
  const kind = memberOf(view, 'kind');
  if (collection === null && (kind === 'table' || kind === 'list')) {
    const hint = { source: id, allowed: ['stats'] };
    return [makeFinding('collection_unknown', '/view/kind', { message: `source ${id} has no rows`, hint })];
  }
  // every part that is there is read, whatever the kind says
  resolve(context, context.rows, memberOf(view, 'rowKey'), ['view', 'rowKey']);
  itemsOf(memberOf(view, 'columns')).forEach((cell, index) => {
    checkCell(context, cell, ['view', 'columns', index]);
  });
  for (const slot of LIST_SLOTS) checkCell(context, memberOf(view, slot), ['view', slot]);
  itemsOf(memberOf(view, 'tiles')).forEach((tile, index) => {
    checkTile(context, tile, ['view', 'tiles', index]);
  });
  return context.findings;
}
