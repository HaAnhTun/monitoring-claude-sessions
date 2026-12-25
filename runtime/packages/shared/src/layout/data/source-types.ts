// The shape of one source table and the helpers that write the rows of the types several routes share (ADR 0131). The
// tables are DEFAULT-DENY: a leaf of a response that is not a readable field must be excluded with a reason.
import { z } from 'zod';

import { LIFECYCLE_STATES } from '../../api/entities.ts';
import type { RouteId } from '../../api/routes.ts';
import type { FieldKind } from './field-kinds.ts';

/** In the order the catalogue prints them. Adding one is a security review of its route. */
export const DATA_SOURCE_IDS = [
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
] as const;
export const DataSourceIdSchema = z.enum(DATA_SOURCE_IDS);
export type DataSourceId = z.infer<typeof DataSourceIdSchema>;

/** D1: counts, states, tokens, durations, health. D2: labels, titles and summaries, which may carry prompt text. */
export type DataClass = 'D1' | 'D2';

/**
 * Query keys that no source takes: identity (a layout names no session or project), paging and walks (the panel shows one
 * page), and absolute times (wrong the next day).
 */
export const EXCLUDED_QUERY_KEYS = [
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
] as const;

/** What a config may set for one query key. The route's own schema checks the value a second time. */
export type QueryRule =
  | { readonly type: 'enum'; readonly values: readonly string[]; readonly default?: string }
  /** One value or a list of them, sent comma separated. */
  | { readonly type: 'list'; readonly values: readonly string[]; readonly max: number }
  | { readonly type: 'int'; readonly min: number; readonly max: number; readonly default?: number }
  /** `true` sends `1`. */
  | { readonly type: 'flag' }
  | { readonly type: 'text'; readonly min: number; readonly max: number }
  /** One open identifier (a model) or a list of them. */
  | { readonly type: 'ids'; readonly max: number; readonly maxLength: number; readonly pattern: RegExp };

export interface DataFieldDefinition {
  /** Relative to a row of the collection, or to the response for a root field. */
  readonly path: string;
  readonly kind: FieldKind;
  readonly nullable: boolean;
  /** Set on every `text` field. */
  readonly userText?: boolean;
  /** The values of an `enum` or `state` field. */
  readonly values?: readonly string[];
  /** The id of a session, so a cell can open it. */
  readonly linkSession?: boolean;
}

export interface DataCollection {
  /** The array of rows in the response. */
  readonly path: string;
  readonly rowKey: string;
  /** The most rows a panel shows. */
  readonly maxRows: number;
  readonly fields: readonly DataFieldDefinition[];
}

export interface ExcludedPath {
  /** From the response root; it covers every leaf below it. */
  readonly path: string;
  readonly reason: string;
}

export interface DataSourceDefinition {
  readonly id: DataSourceId;
  readonly routeId: RouteId;
  readonly dataClass: DataClass;
  /** Completes "Reads ...". */
  readonly title: string;
  /** One line about the rows. */
  readonly about: string;
  readonly collection: DataCollection | null;
  /** Scalars of the response itself. */
  readonly rootFields: readonly DataFieldDefinition[];
  readonly query: Readonly<Record<string, QueryRule>>;
  readonly excluded: readonly ExcludedPath[];
}

// ---- row helpers -----------------------------------------------------------------------------------------------------

type FieldOptions = Omit<DataFieldDefinition, 'path' | 'kind' | 'nullable' | 'userText'> & { nullable?: boolean };

function field(path: string, kind: FieldKind, options: FieldOptions = {}): DataFieldDefinition {
  const { nullable = false, ...rest } = options;
  return { path, kind, nullable, ...(kind === 'text' ? { userText: true } : {}), ...rest };
}

/** Fields of one kind: `fields('int', 'calls', 'failed')`. */
export function fields(kind: FieldKind, ...paths: readonly string[]): DataFieldDefinition[] {
  return paths.map((path) => field(path, kind));
}

export function nullableFields(kind: FieldKind, ...paths: readonly string[]): DataFieldDefinition[] {
  return paths.map((path) => field(path, kind, { nullable: true }));
}

export function enumField(path: string, values: readonly string[], nullable = false): DataFieldDefinition {
  return field(path, 'enum', { values, nullable });
}

export function sessionIdField(path: string): DataFieldDefinition {
  return field(path, 'id', { linkSession: true });
}

/** `<prefix>state`, `presence`, `waitReason` and `since` of a `StateAssessment`. */
export function stateFields(prefix: string): DataFieldDefinition[] {
  return [
    field(`${prefix}state`, 'state', { values: LIFECYCLE_STATES }),
    enumField(`${prefix}presence`, ['open', 'ended', 'unknown']),
    enumField(`${prefix}waitReason`, ['user', 'permission', 'elicitation', 'agent_input', 'idle_prompt'], true),
    ...nullableFields('iso', `${prefix}since`),
  ];
}

export function excluded(reason: string, ...paths: readonly string[]): ExcludedPath[] {
  return paths.map((path) => ({ path, reason }));
}

/** The keys of a `StateAssessment` that `stateFields` does not read. */
export function stateExcluded(prefix: string): ExcludedPath[] {
  return excluded(
    'internal detail of how the state was derived, some of it free text',
    ...[
      'staleKind',
      'endReason',
      'turnOutcome',
      'basis',
      'confidence',
      'rule',
      'evidence',
      'evaluatedAt',
      'legacyState',
    ].map((key) => `${prefix}${key}`),
  );
}

const TOKEN_KEYS = ['input', 'output', 'cacheCreation', 'cacheRead', 'total'] as const;

/** The token counts of a `TokenUsage`; `null` when no counted message has the field. */
export function tokenFields(prefix: string, keys: readonly string[] = TOKEN_KEYS): DataFieldDefinition[] {
  return nullableFields('tokens', ...keys.map((key) => `${prefix}${key}`));
}

/** The accounting keys of a `TokenUsage`. */
export function usageExcluded(prefix: string): ExcludedPath[] {
  return excluded(
    'accounting detail of the counts',
    ...['missing', 'turns', 'synthetic', 'unfinalized', 'completeness', 'scannedPct', 'lowerBound'].map(
      (key) => `${prefix}${key}`,
    ),
  );
}

/** The page envelope of a list route. */
export const PAGE_EXCLUDED: readonly ExcludedPath[] = excluded(
  'paging data, read by the panel itself',
  'nextCursor',
  'asOfSeq',
  'total',
  'totalIsLowerBound',
  'limit',
);
