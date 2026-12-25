// The config of a `caw.data` panel (ADR 0131): the whole spec of the panel, kept in the layout document. Five top-level
// keys, so the `set` operation (a top-level merge) can change one. The views have no sort, group, filter or arithmetic:
// sorting and filtering are the query, which the route does on the server.
import { z } from 'zod';

import { safeFromQuery, toQuery } from '../../api/filters.ts';
import { routes } from '../../api/routes.ts';
import { LocalTextSchema } from '../local-text.ts';
import { safeText } from '../safe-text.ts';
import { DATA_RENDERS } from './field-kinds.ts';
import { DATA_LIMITS } from './limits.ts';
import { DATA_SOURCE_IDS, DataSourceIdSchema, type DataSourceId, type QueryRule } from './source-types.ts';
import { DATA_SOURCES } from './sources/index.ts';

/** What a config writes for a query key. A list is sent comma separated, `true` as `1`. */
export type DataQueryValue = string | number | boolean | string[];

function oneOrMore(item: z.ZodType<string>, max: number): z.ZodType {
  return z.union([item, z.array(item).min(1).max(max)]);
}

function ruleSchema(rule: QueryRule): z.ZodType {
  switch (rule.type) {
    case 'enum':
      return z.enum(rule.values);
    case 'list':
      return oneOrMore(z.enum(rule.values), rule.max);
    case 'int':
      return z.int().min(rule.min).max(rule.max);
    case 'flag':
      return z.boolean();
    case 'text':
      return safeText(z.string().min(rule.min).max(rule.max));
    case 'ids':
      return oneOrMore(safeText(z.string().max(rule.maxLength)).regex(rule.pattern), rule.max);
  }
}

function querySchema(source: DataSourceId): z.ZodType<Record<string, unknown>> {
  const { routeId, query: rules } = DATA_SOURCES[source];
  const entries = Object.entries(rules).map(([key, rule]) => [key, ruleSchema(rule).optional()] as const);
  const route: z.ZodType | null = routes[routeId].query;
  // A rule sees one key; the route also trims a text before its minimum and compares keys with each other. So its own
  // schema reads the query too, as it will be sent. Piped: `toQuery` takes only values that passed their rules.
  const asSent = z.custom<Record<string, unknown>>().superRefine((query, ctx) => {
    if (route === null) return;
    const sent = safeFromQuery(route, toQuery(query));
    if (!sent.success) for (const issue of sent.error.issues) ctx.addIssue({ ...issue });
  });
  return z.strictObject(Object.fromEntries(entries)).pipe(asSent);
}

const QUERY_SCHEMAS = new Map(DATA_SOURCE_IDS.map((id) => [id, querySchema(id)]));

/** The strict query of one source: only its allowed keys, each held to its rule, and together one the route accepts. */
export function dataQuerySchema(source: DataSourceId): z.ZodType<Record<string, unknown>> {
  const schema = QUERY_SCHEMAS.get(source);
  if (schema === undefined) throw new Error(`unknown data source ${source}`);
  return schema;
}

/** A dotted path of a response field. */
export const FieldPathSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*){0,3}$/);

const cell = {
  field: FieldPathSchema,
  render: z.enum(DATA_RENDERS),
  maxChars: z.int().min(8).max(DATA_LIMITS.cellCharsMax).optional(),
  /** Opens a session of this monitor; the field names the session id, never a URL. */
  link: z.strictObject({ session: FieldPathSchema }).optional(),
};
export const DataCellSchema = z.strictObject(cell);
export type DataCell = z.infer<typeof DataCellSchema>;

const TableViewSchema = z.strictObject({
  kind: z.literal('table'),
  rowKey: FieldPathSchema.optional(),
  columns: z
    .array(z.strictObject({ ...cell, title: LocalTextSchema }))
    .min(1)
    .max(DATA_LIMITS.columnsMax),
});

const ListViewSchema = z.strictObject({
  kind: z.literal('list'),
  rowKey: FieldPathSchema.optional(),
  primary: DataCellSchema,
  secondary: DataCellSchema.optional(),
  meta: DataCellSchema.optional(),
  badge: DataCellSchema.optional(),
});

const StatValueSchema = z.discriminatedUnion('agg', [
  z.strictObject({ agg: z.literal('count') }),
  /** Over the rows the panel fetched. */
  z.strictObject({ agg: z.enum(['sum', 'max', 'min', 'avg', 'first']), field: FieldPathSchema }),
  /** A scalar of the response itself. */
  z.strictObject({ agg: z.literal('value'), field: FieldPathSchema }),
]);

const StatTileSchema = z.strictObject({
  label: LocalTextSchema,
  value: StatValueSchema,
  render: z.enum(DATA_RENDERS).optional(),
  /** Only the rows whose field equals the value. */
  where: z
    .strictObject({ field: FieldPathSchema, equals: z.union([safeText(z.string().max(60)), z.number(), z.boolean()]) })
    .optional(),
});

const StatsViewSchema = z.strictObject({
  kind: z.literal('stats'),
  tiles: z.array(StatTileSchema).min(1).max(DATA_LIMITS.tilesMax),
});

export const DataViewSchema = z.discriminatedUnion('kind', [TableViewSchema, ListViewSchema, StatsViewSchema]);
export type DataView = z.infer<typeof DataViewSchema>;
export type DataViewKind = DataView['kind'];

const QueryValueSchema = z.union([z.string().max(200), z.number(), z.boolean(), z.array(z.string().max(200)).max(10)]);

/**
 * The shape and the query values. That the view names readable fields of the source, with a fitting render, is the check of
 * the validator.
 */
export const DataPanelConfigSchema = z
  .strictObject({
    source: DataSourceIdSchema,
    query: z.record(z.string(), QueryValueSchema).default({}),
    refreshSeconds: z
      .int()
      .min(DATA_LIMITS.refreshMinSeconds)
      .max(DATA_LIMITS.refreshMaxSeconds)
      .default(DATA_LIMITS.refreshDefaultSeconds),
    view: DataViewSchema,
    empty: LocalTextSchema.optional(),
  })
  .superRefine((config, ctx) => {
    const query = dataQuerySchema(config.source).safeParse(config.query);
    for (const issue of query.error?.issues ?? []) ctx.addIssue({ ...issue, path: ['query', ...issue.path] });
  });
export type DataPanelConfig = z.infer<typeof DataPanelConfigSchema>;
