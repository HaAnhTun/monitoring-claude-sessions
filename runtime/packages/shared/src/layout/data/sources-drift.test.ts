// DP-01: the hand-written source tables (ADR 0131) against the routes they read. The walker here is test-only: it turns a
// response schema into its leaves (through the JSON Schema form of zod) and a query schema into the values its enums accept.
// A new field of a response, a new query value or a new route of a table must be decided in the table before this passes.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { LIFECYCLE_STATES } from '../../api/entities.ts';
import { safeFromQuery, toQuery } from '../../api/filters.ts';
import { SessionIdSchema } from '../../api/ids.ts';
import { ACCESS_POLICY, routes } from '../../api/routes.ts';
import { IsoTimeSchema } from '../../api/time.ts';
import { DATA_RENDERS, FIELD_KINDS, renderAccepts, type FieldKind } from './field-kinds.ts';
import { DATA_LIMITS } from './limits.ts';
import {
  DATA_SOURCE_IDS,
  EXCLUDED_QUERY_KEYS,
  type DataFieldDefinition,
  type DataSourceDefinition,
  type QueryRule,
} from './source-types.ts';
import { DATA_SOURCES } from './sources/index.ts';

/** The review of a new source is an edit of this list. */
const REVIEWED_SOURCE_IDS = [
  'sessions',
  'agents',
  'events',
  'work-items',
  'usage',
  'usage-series',
  'tools',
  'overview',
  'health',
  'alerts',
];

const sources: readonly DataSourceDefinition[] = DATA_SOURCE_IDS.map((id) => DATA_SOURCES[id]);

// ---- the response walker -------------------------------------------------------------------------------------------

interface Leaf {
  readonly path: string;
  readonly type: string;
  readonly nullable: boolean;
  readonly values?: readonly string[];
  readonly pattern?: string;
  /** How many arrays enclose the leaf (the collection itself is one). */
  readonly arrays: number;
}

interface Node {
  readonly type?: string | readonly string[];
  readonly enum?: readonly unknown[];
  readonly pattern?: string;
  readonly properties?: Readonly<Record<string, Node>>;
  readonly required?: readonly string[];
  readonly items?: Node;
  readonly anyOf?: readonly Node[];
  readonly $ref?: string;
  readonly $defs?: Readonly<Record<string, Node>>;
}

function walk(root: Node, node: Node, path: string, nullable: boolean, arrays: number, out: Leaf[]): void {
  if (node.$ref !== undefined) {
    const target = root.$defs?.[node.$ref.replace('#/$defs/', '')];
    if (target === undefined) throw new Error(`unresolved ${node.$ref}`);
    walk(root, target, path, nullable, arrays, out);
    return;
  }
  if (node.anyOf !== undefined) {
    const rest = node.anyOf.filter((branch) => branch.type !== 'null');
    const [only] = rest;
    if (rest.length === 1 && only !== undefined && node.anyOf.length === 2) {
      walk(root, only, path, true, arrays, out);
      return;
    }
    out.push({ path, type: 'union', nullable, arrays });
    return;
  }
  if (node.properties !== undefined) {
    for (const [key, child] of Object.entries(node.properties)) {
      const absent = !(node.required ?? []).includes(key);
      walk(root, child, path === '' ? key : `${path}.${key}`, nullable || absent, arrays, out);
    }
    return;
  }
  if (node.type === 'array' && node.items?.properties !== undefined) {
    walk(root, node.items, path, nullable, arrays + 1, out);
    return;
  }
  // zod writes a nullable primitive as a list of types
  const types = node.type === undefined ? [] : [node.type].flat();
  const rest = types.filter((type) => type !== 'null');
  out.push({
    path,
    type: rest.length === 1 ? (rest[0] ?? 'unknown') : 'unknown',
    nullable: nullable || rest.length < types.length,
    arrays,
    ...(node.enum === undefined ? {} : { values: node.enum.filter((value) => value !== null).map(String) }),
    ...(node.pattern === undefined ? {} : { pattern: node.pattern }),
  });
}

function leavesOf(schema: z.ZodType): Leaf[] {
  const json = z.toJSONSchema(schema) as Node;
  const out: Leaf[] = [];
  walk(json, json, '', false, 0, out);
  return out;
}

const patternOf = (schema: z.ZodType): string | undefined => (z.toJSONSchema(schema) as Node).pattern;
const ISO_PATTERN = patternOf(IsoTimeSchema);
const SESSION_ID_PATTERN = patternOf(SessionIdSchema);

function responseOf(source: DataSourceDefinition): z.ZodType {
  const response = routes[source.routeId].response;
  if (response === null) throw new Error(`${source.id}: the route has no response`);
  return response;
}

interface Readable {
  readonly field: DataFieldDefinition;
  readonly full: string;
  readonly arrays: number;
}

function readableOf(source: DataSourceDefinition): Readable[] {
  const { collection } = source;
  const rows =
    collection === null
      ? []
      : collection.fields.map((field) => ({ field, full: `${collection.path}.${field.path}`, arrays: 1 }));
  return [...rows, ...source.rootFields.map((field) => ({ field, full: field.path, arrays: 0 }))];
}

const covers = (prefix: string, path: string): boolean => path === prefix || path.startsWith(`${prefix}.`);

function kindProblem(kind: FieldKind, leaf: Leaf): string | null {
  const isEnum = leaf.values !== undefined;
  const isIso = leaf.pattern === ISO_PATTERN;
  switch (kind) {
    case 'enum':
    case 'state':
      return leaf.type === 'string' && isEnum ? null : 'not an enum';
    case 'iso':
      return leaf.type === 'string' && isIso ? null : 'not a time';
    case 'text':
    case 'string':
      return leaf.type === 'string' && !isEnum && !isIso ? null : 'not a plain string';
    case 'id':
      return (leaf.type === 'string' || leaf.type === 'integer') && !isEnum ? null : 'not an id';
    case 'int':
    case 'tokens':
    case 'bytes':
      return leaf.type === 'integer' ? null : 'not an integer';
    case 'ms':
    case 'pct':
    case 'number':
      return leaf.type === 'integer' || leaf.type === 'number' ? null : 'not a number';
    case 'bool':
      return leaf.type === 'boolean' ? null : 'not a boolean';
  }
}

const sorted = (values: readonly string[]): string[] => [...values].sort();

describe('DP-01 the source catalogue matches the API', () => {
  it('DP-01a has exactly the reviewed ten sources, in the printed order', () => {
    expect([...DATA_SOURCE_IDS]).toEqual(REVIEWED_SOURCE_IDS);
    expect(Object.keys(DATA_SOURCES)).toEqual(REVIEWED_SOURCE_IDS);
    for (const id of DATA_SOURCE_IDS) expect(DATA_SOURCES[id].id).toBe(id);
  });

  it('DP-01b reads only open GET routes', () => {
    for (const source of sources) {
      const route = routes[source.routeId];
      expect(route.method, source.id).toBe('GET');
      expect(route.access, source.id).toBe('open');
      expect(ACCESS_POLICY[source.routeId], source.id).toBe('open');
      expect(['D1', 'D2'], source.id).toContain(source.dataClass);
    }
  });

  it.each(sources)(
    'DP-01c $id: every readable field is in the response with its kind, nullability and values',
    (source) => {
      const leaves = new Map(leavesOf(responseOf(source)).map((leaf) => [leaf.path, leaf]));
      const readable = readableOf(source);
      expect(new Set(readable.map((entry) => entry.full)).size).toBe(readable.length);
      for (const { field, full, arrays } of readable) {
        const at = `${source.id} ${full}`;
        expect(FIELD_KINDS, at).toContain(field.kind);
        const leaf = leaves.get(full);
        expect(leaf, at).toBeDefined();
        if (leaf === undefined) continue;
        expect(leaf.arrays, at).toBe(arrays);
        expect(kindProblem(field.kind, leaf), at).toBeNull();
        expect(field.nullable, `${at} nullability`).toBe(leaf.nullable);
        if (leaf.values === undefined) expect(field.values, at).toBeUndefined();
        else expect(sorted(field.values ?? []), at).toEqual(sorted(leaf.values));
        if (field.kind === 'state') expect(field.values, at).toEqual(LIFECYCLE_STATES);
      }
    },
  );

  it.each(sources)('DP-01d $id: default deny, every response leaf is readable or excluded with a reason', (source) => {
    const leaves = leavesOf(responseOf(source));
    const readable = new Set(readableOf(source).map((entry) => entry.full));
    for (const leaf of leaves) {
      const excluded = source.excluded.filter((entry) => covers(entry.path, leaf.path));
      expect(readable.has(leaf.path) || excluded.length === 1, `${source.id} ${leaf.path} is not decided`).toBe(true);
      expect(readable.has(leaf.path) && excluded.length > 0, `${source.id} ${leaf.path} is both`).toBe(false);
    }
    for (const entry of source.excluded) {
      expect(entry.reason.trim().length, `${source.id} ${entry.path}`).toBeGreaterThan(0);
      expect(
        leaves.some((leaf) => covers(entry.path, leaf.path)),
        `${source.id} ${entry.path} excludes nothing`,
      ).toBe(true);
    }
  });

  it('DP-01e marks every free text as user text and links only session ids', () => {
    const links: string[] = [];
    for (const source of sources) {
      for (const { field, full } of readableOf(source)) {
        const at = `${source.id} ${full}`;
        expect(field.userText === true, at).toBe(field.kind === 'text');
        if (source.dataClass === 'D1') expect(field.kind, `${at}: D1 holds no free text`).not.toBe('text');
        if (field.linkSession !== true) continue;
        links.push(at);
        expect(field.kind, at).toBe('id');
        const leaf = leavesOf(responseOf(source)).find((entry) => entry.path === full);
        expect(leaf?.pattern, at).toBe(SESSION_ID_PATTERN);
      }
    }
    expect(links).toEqual(['sessions items.id', 'agents items.sessionId', 'events items.sessionId']);
  });

  it('DP-01f names a collection that is an array of rows with a readable row key', () => {
    for (const source of sources) {
      const { collection } = source;
      if (collection === null) {
        expect(source.id).toBe('health');
        continue;
      }
      const leaves = leavesOf(responseOf(source)).filter((leaf) => leaf.path.startsWith(`${collection.path}.`));
      expect(leaves.length, source.id).toBeGreaterThan(0);
      for (const leaf of leaves) expect(leaf.arrays, `${source.id} ${leaf.path}`).toBeGreaterThanOrEqual(1);
      expect(
        collection.fields.map((field) => field.path),
        source.id,
      ).toContain(collection.rowKey);
      expect(collection.maxRows, source.id).toBeGreaterThan(0);
      expect(collection.maxRows, source.id).toBeLessThanOrEqual(DATA_LIMITS.rowsMax);
    }
  });

  it('DP-01g shows only fields that some render can draw', () => {
    for (const kind of FIELD_KINDS) {
      expect(DATA_RENDERS.filter((render) => renderAccepts(render, kind)).length, kind).toBeGreaterThan(0);
    }
  });
});

// ---- the query allow-list ------------------------------------------------------------------------------------------

/** The enum options a query key accepts, read through the wrappers of zod (optional, default, pipe, list). */
function optionsOf(schema: unknown): readonly string[] | null {
  const { def, options } = schema as {
    def: { type: string; innerType?: unknown; in?: unknown; out?: unknown; element?: unknown };
    options?: readonly unknown[];
  };
  if (def.type === 'enum' && options !== undefined) return options.map(String);
  if (def.innerType !== undefined) return optionsOf(def.innerType);
  if (def.type === 'array') return optionsOf(def.element);
  if (def.type === 'pipe') return optionsOf(def.out) ?? optionsOf(def.in);
  return null;
}

/** Keys whose values a table narrows on purpose; every other enum or list rule equals what the route accepts. */
const NARROWED = ['usage.groupBy', 'events.range'];

function shapeOf(source: DataSourceDefinition): Readonly<Record<string, unknown>> {
  const { query } = routes[source.routeId];
  return query === null ? {} : (query as z.ZodObject).shape;
}

function accepts(source: DataSourceDefinition, values: Record<string, unknown>): boolean {
  const { query } = routes[source.routeId];
  return query !== null && safeFromQuery(query, toQuery(values)).success;
}

/** Values of a rule that the route itself has to accept. */
function samplesOf(rule: QueryRule): unknown[] {
  switch (rule.type) {
    case 'enum':
      return [...rule.values];
    case 'list':
      return [...rule.values.map((value) => [value]), rule.values.slice(0, rule.max)];
    case 'int':
      return [rule.min, rule.max];
    case 'flag':
      return [true];
    case 'text':
      return ['x'.repeat(rule.min), 'x'.repeat(rule.max)];
    case 'ids':
      return [['model-a'], Array.from({ length: rule.max }, (_, index) => `model-${String(index)}`)];
  }
}

describe('DP-01 the query allow-lists match the route query schemas', () => {
  it.each(sources)('DP-01h $id: every key, value and default matches the route', (source) => {
    const shape = shapeOf(source);
    for (const [key, rule] of Object.entries(source.query)) {
      const at = `${source.id}.${key}`;
      expect(Object.keys(shape), at).toContain(key);
      for (const sample of samplesOf(rule)) expect(accepts(source, { [key]: sample }), at).toBe(true);
      // the printed default is what a config without the key gets: the route applies it, not the table
      if ('default' in rule) {
        const applied = routes[source.routeId].query?.parse({}) as Record<string, unknown> | undefined;
        expect(rule.default, `${at} default`).toBe(applied?.[key]);
      }
      if (rule.type !== 'enum' && rule.type !== 'list') continue;
      const options = optionsOf(shape[key]);
      expect(options, at).not.toBeNull();
      if (NARROWED.includes(at)) {
        for (const value of rule.values) expect(options, at).toContain(value);
        expect(rule.values.length, at).toBeLessThan(options?.length ?? 0);
      } else {
        expect(sorted(rule.values), at).toEqual(sorted(options ?? []));
      }
    }
    if (routes[source.routeId].query !== null) expect(accepts(source, {})).toBe(true);
    else expect(source.query).toEqual({});
  });

  it('DP-01i allows no identity, paging or absolute time key, and no scoped event search', () => {
    expect([...EXCLUDED_QUERY_KEYS]).toEqual([
      'session',
      'project',
      'workItem',
      'agent',
      'cursor',
      'afterId',
      'around',
      'window',
      'from',
      'to',
      'includeTotal',
      'includeUnmatched',
    ]);
    for (const source of sources) {
      for (const key of EXCLUDED_QUERY_KEYS) expect(Object.keys(source.query), source.id).not.toContain(key);
    }
    expect(Object.keys(DATA_SOURCES.events.query)).not.toContain('q');
    expect(Object.keys(DATA_SOURCES.events.query)).not.toContain('tool');
  });

  it('DP-01j lets usage group by model or none, and keeps the series ungrouped', () => {
    const groupBy = DATA_SOURCES.usage.query['groupBy'];
    expect(groupBy?.type === 'enum' ? groupBy.values : null).toEqual(['model', 'none']);
    expect(Object.keys(DATA_SOURCES['usage-series'].query)).not.toContain('groupBy');
    const series = routes.analyticsSeries.query;
    expect(series.parse({}).groupBy).toBe('none');
  });
});

describe('DP-01 the limits of the data panels', () => {
  it('DP-01k are fixed; a change needs an ADR', () => {
    expect(DATA_LIMITS).toEqual({
      refreshMinSeconds: 5,
      refreshDefaultSeconds: 10,
      refreshMaxSeconds: 300,
      columnsMax: 8,
      tilesMax: 8,
      rowsMax: 200,
      cellCharsDefault: 80,
      cellCharsMax: 200,
      sourcesPrintMaxBytes: 3_600,
      sourcePrintMaxBytes: 4_000,
      sourceConcurrency: 2,
    });
  });
});
