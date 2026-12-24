// The route registry (03 6.1, 13): one `defineRoute` per route of API v3, shared by the server (`registerRoute`), the web
// client (`data/endpoints.ts`), the CLI `ApiReader` and the JSON Schema generator. A handler, a client or a document never
// restates a path, a query or a response shape: they import it from here.
import { z } from 'zod';

// eslint-disable-next-line no-restricted-imports -- WP-03 CR-WP-03-3: the rule reads `../cli/` inside @mcs/shared as the workspace package `cli`; this is shared's own folder src/cli/
import { ConfigInspectionSchema } from '../cli/results.ts';
import { IngestHealthSchema, NudgeBodySchema } from '../schemas/ingest.ts';
import { CompletionQuerySchema, CompletionResponseSchema } from './completion.ts';
import {
  CONTROL_LIMITS,
  CONTROL_ROUTE_PREFIX,
  ControlAuditQuerySchema,
  ControlAuditResponseSchema,
  ControlCreateGrantBodySchema,
  ControlCreateGrantResponseSchema,
  ControlGrantParamsSchema,
  ControlInterruptResponseSchema,
  ControlKillResponseSchema,
  ControlNoteBodySchema,
  ControlNoteResponseSchema,
  ControlPromptBodySchema,
  ControlPromptResponseSchema,
  ControlResultQuerySchema,
  ControlResultResponseSchema,
  ControlRevokeGrantResponseSchema,
  ControlSessionsResponseSchema,
  ControlSetModeBodySchema,
  ControlSpawnBodySchema,
  ControlSpawnResponseSchema,
  ControlTakeOverResponseSchema,
  ControlViewSchema,
  ControlWaitQuerySchema,
  ControlWaitResponseSchema,
  ControlWhoamiResponseSchema,
} from './control.ts';
import {
  ActivityEventSchema,
  AlertItemSchema,
  AlertRulesViewSchema,
  AgentNodeSchema,
  EventPageSchema,
  InstanceSearchResponseSchema,
  OverviewSchema,
  SessionDetailSchema,
  SessionSummarySchema,
  ToolCallItemSchema,
  ToolFrequencyReportSchema,
  TranscriptLocateResponseSchema,
  TranscriptSearchResponseSchema,
  TranscriptWindowResponseSchema,
  TransitionItemSchema,
  UsageReportSchema,
  UsageSeriesSchema,
  WorkItemSchema,
  pageSchema,
} from './entities.ts';
import type { ErrorCode } from './errors.ts';
import { ExportQuerySchema } from './export.ts';
import {
  AgentListQuerySchema,
  AlertListQuerySchema,
  AnalyticsToolsQuerySchema,
  ErrorsQuerySchema,
  EventListQuerySchema,
  InstanceSearchQuerySchema,
  OverviewQuerySchema,
  PanelQuerySchema,
  SeriesQuerySchema,
  SessionAgentsQuerySchema,
  SessionListQuerySchema,
  SessionTimelineQuerySchema,
  SessionToolCallsQuerySchema,
  SessionUsageQuerySchema,
  StreamQuerySchema,
  ToolCallListQuerySchema,
  TranscriptLocateQuerySchema,
  TranscriptSearchQuerySchema,
  TranscriptWindowQuerySchema,
  TransitionListQuerySchema,
  UsageQuerySchema,
  WorkItemBoardQuerySchema,
  queryString,
  toQuery,
} from './filters.ts';
import { AddFolderBodySchema, FolderListResponseSchema, FolderSchema, ResumeEligibilitySchema } from './folders.ts';
import { ErrorItemSchema, HealthReportSchema, HookProbeResultSchema, InstanceInfoSchema } from './health.ts';
import { CountSchema, ProbeSessionIdSchema, ProjectIdSchema, SessionIdSchema, intString } from './ids.ts';
import { LegacyHealthSchema } from './legacy-health.ts';
import { PanelKeySchema, PanelResponseSchema } from './panels.ts';
import { RestoreForgetBodySchema, RestoreForgetResponseSchema, TerminalRestorableResponseSchema } from './restore.ts';
import {
  AuthSessionResponseSchema,
  CreateSessionBodySchema,
  CreateSessionResponseSchema,
  EmptyBodySchema,
  ExchangeBodySchema,
  ExchangeResponseSchema,
  KillSessionResponseSchema,
  LogoutResponseSchema,
  OpenNativeResponseSchema,
  PickFolderResponseSchema,
  ResumeBodySchema,
  ResumeResponseSchema,
  TerminalNameParamsSchema,
  TerminalStateSchema,
} from './terminal.ts';

// ---- definition ----------------------------------------------------------------------------------------------------

export type RouteMethod = 'GET' | 'POST';
export type RouteContentType = 'application/json' | 'application/x-ndjson' | 'text/event-stream' | 'websocket';

/**
 * Who may call a route (02 2.1, A1). `open`: any local client that passes the guards. `reader`: a session cookie, or on a
 * GET the control token as a Bearer header; served open when no access service is wired (a task instance). `session`: a
 * valid session cookie. `ticket`: the one route that redeems an access code (it needs a body). `grant` (ADR 0116): the
 * bearer of a control grant and nothing else; exactly the routes below `/api/v3/control/`.
 */
export type RouteAccess = 'open' | 'reader' | 'session' | 'ticket' | 'grant';

/** The body limit of a route with a body that names none (02 2.1). */
export const DEFAULT_MAX_BODY_BYTES = 4096;

/** The one write route that stays `open`: the hook nudge of the spool (03 5.1). */
const OPEN_WRITE_ROUTE_ID = 'ingestNudge';

export interface RouteDefinition<
  Id extends string = string,
  P extends z.ZodObject | null = z.ZodObject | null,
  Q extends z.ZodType | null = z.ZodType | null,
  B extends z.ZodType | null = z.ZodType | null,
  R extends z.ZodType | null = z.ZodType | null,
> {
  readonly id: Id;
  readonly method: RouteMethod;
  /** `/api/v3/...` with `:name` segments; the legacy health route is `/api/health`. */
  readonly path: string;
  /** Path parameters (raw text in, typed out). */
  readonly params: P;
  /** Query parameters (raw text in, typed out). */
  readonly query: Q;
  readonly body: B;
  /** `null` for the streams, for `204` and for a WebSocket upgrade. */
  readonly response: R;
  /** `101` only with the content type `websocket` (the status after the upgrade). */
  readonly successStatus: 101 | 200 | 204;
  /** The specific error codes of the route (the registry column "Specific errors"); see `routeErrors` for the full list. */
  readonly errors: readonly ErrorCode[];
  readonly summary: string;
  readonly contentType: RouteContentType | null;
  /** Who may call the route; `open` unless the definition says otherwise. */
  readonly access: RouteAccess;
  /** The largest request body in bytes: `DEFAULT_MAX_BODY_BYTES` for a route with a body that names none, `0` without a body. */
  readonly maxBodyBytes: number;
}

/** What a route definition spells out: `access` and `maxBodyBytes` are optional, so a route written before them stays valid. */
export type RouteSpec<
  Id extends string = string,
  P extends z.ZodObject | null = z.ZodObject | null,
  Q extends z.ZodType | null = z.ZodType | null,
  B extends z.ZodType | null = z.ZodType | null,
  R extends z.ZodType | null = z.ZodType | null,
> = Omit<RouteDefinition<Id, P, Q, B, R>, 'access' | 'maxBodyBytes'> & {
  readonly access?: RouteAccess;
  readonly maxBodyBytes?: number;
};

/** Declares a route and checks the invariants that a typo would break silently. Throws an `Error` on a broken definition. */
export function defineRoute<
  const Id extends string,
  P extends z.ZodObject | null,
  Q extends z.ZodType | null,
  B extends z.ZodType | null,
  R extends z.ZodType | null,
>(spec: RouteSpec<Id, P, Q, B, R>): RouteDefinition<Id, P, Q, B, R> {
  const names = [...spec.path.matchAll(/:(\w+)/g)].map((m) => m[1] ?? '').sort();
  const declared = spec.params === null ? [] : Object.keys(spec.params.shape).sort();
  if (names.join() !== declared.join()) {
    throw new Error(
      `route ${spec.id}: path parameter names [${names.join()}] differ from the params schema [${declared.join()}]`,
    );
  }
  if (!spec.path.startsWith('/api/')) throw new Error(`route ${spec.id}: path must start with /api/`);
  if (spec.method === 'GET' && spec.body !== null) throw new Error(`route ${spec.id}: a GET route has no body`);
  if (spec.successStatus === 204 && (spec.response !== null || spec.contentType !== null)) {
    throw new Error(`route ${spec.id}: a 204 route has neither a response schema nor a content type`);
  }
  if (spec.successStatus === 200 && spec.contentType === 'application/json' && spec.response === null) {
    throw new Error(`route ${spec.id}: a JSON route needs a response schema`);
  }
  const access = spec.access ?? 'open';
  // the path decides the credential class: a grant opens nothing else, and nothing else opens a route of an agent
  if ((access === 'grant') !== spec.path.startsWith(CONTROL_ROUTE_PREFIX)) {
    throw new Error(`route ${spec.id}: the access 'grant' and the path ${CONTROL_ROUTE_PREFIX} belong together`);
  }
  if (spec.contentType === 'websocket') {
    if (spec.method !== 'GET' || spec.response !== null || spec.successStatus !== 101) {
      throw new Error(`route ${spec.id}: a websocket route is a GET with no response schema and the status 101`);
    }
  } else if (spec.successStatus === 101) {
    throw new Error(`route ${spec.id}: the status 101 belongs to a websocket route`);
  }
  if (access === 'ticket' && spec.body === null) throw new Error(`route ${spec.id}: a ticket route needs a body`);
  if (spec.method !== 'GET' && access === 'open' && spec.id !== OPEN_WRITE_ROUTE_ID) {
    throw new Error(`route ${spec.id}: a write route must not be open`);
  }
  // 0 is what a definition without a body reads back as, so that `defineRoute({ ...route })` stays valid
  if (spec.body === null && spec.maxBodyBytes !== undefined && spec.maxBodyBytes !== 0) {
    throw new Error(`route ${spec.id}: maxBodyBytes needs a body`);
  }
  if (
    spec.body !== null &&
    spec.maxBodyBytes !== undefined &&
    !(Number.isInteger(spec.maxBodyBytes) && spec.maxBodyBytes > 0)
  ) {
    throw new Error(`route ${spec.id}: maxBodyBytes must be a positive integer`);
  }
  return {
    ...spec,
    access,
    maxBodyBytes: spec.body === null ? 0 : (spec.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES),
  };
}

/**
 * Codes any route can answer (03 5.2 and the header of registry section 3): guards, the query parser, the router and the
 * error mapper. A route lists only its specific codes in `errors`.
 */
export const COMMON_ERROR_CODES: readonly ErrorCode[] = [
  'validation_failed',
  'param_repeated',
  'host_not_allowed',
  'origin_not_allowed',
  'cross_site_request',
  'route_not_found',
  'method_not_allowed',
  'uri_too_long',
  'internal_error',
  'db_busy',
  'disk_full',
  'shutting_down',
];

/**
 * Every code the route can answer: the common ones, then the ones its metadata implies (a route behind a credential can
 * answer `access_required`; a route behind a grant answers the codes of the grant guard instead; a route with a body can
 * answer `csrf_rejected`, `payload_too_large` and `body_invalid_json`), then its own. A route that omits `access` and `body` (as the partial route of a test may) implies nothing.
 */
export function routeErrors(
  route: Pick<RouteDefinition, 'errors'> & Partial<Pick<RouteDefinition, 'access' | 'body'>>,
): ErrorCode[] {
  const derived: ErrorCode[] = [];
  if (route.access === 'session' || route.access === 'reader') derived.push('access_required');
  if (route.access === 'grant') {
    derived.push('grant_required', 'control_disabled', 'control_budget', 'access_rate_limited');
  }
  if (route.body !== undefined && route.body !== null) {
    derived.push('csrf_rejected', 'payload_too_large', 'body_invalid_json');
  }
  return [...new Set<ErrorCode>([...COMMON_ERROR_CODES, ...derived, ...route.errors])];
}

// ---- parameter and response schemas that belong to no entity -------------------------------------------------------

const SessionPath = z.strictObject({ sessionId: SessionIdSchema });

/** `GET /work-items`: every item (cap 500) and the text that explains how the board is derived (02 7.11). */
export const WorkItemBoardSchema = z.strictObject({
  asOfSeq: CountSchema,
  derivation: z.string(),
  items: z.array(WorkItemSchema).max(500),
  truncated: z.boolean(),
});
export type WorkItemBoard = z.infer<typeof WorkItemBoardSchema>;

/** `GET /errors`. */
export const ErrorsResponseSchema = z.strictObject({ asOfSeq: CountSchema, items: z.array(ErrorItemSchema) });
export type ErrorsResponse = z.infer<typeof ErrorsResponseSchema>;

const WorkItemDetailSchema = WorkItemSchema.extend({
  sessions: z.array(SessionSummarySchema).max(100),
  asOfSeq: CountSchema,
});

// ---- the registry --------------------------------------------------------------------------------------------------

/** Each key is the route id (03 6.1). `explainCompletion` is added by WP-29 inside its block. */
export const routes = {
  legacyHealth: defineRoute({
    id: 'legacyHealth',
    method: 'GET',
    path: '/api/health',
    params: null,
    query: null,
    body: null,
    response: LegacyHealthSchema,
    successStatus: 200,
    errors: [],
    summary: 'Legacy health body (13 keys) that the legacy CLI readers understand.',
    contentType: 'application/json',
  }),
  health: defineRoute({
    id: 'health',
    method: 'GET',
    path: '/api/v3/health',
    params: null,
    query: null,
    body: null,
    response: HealthReportSchema,
    successStatus: 200,
    errors: [],
    summary: 'Runtime, database, ingestion, child process and panel health of the instance.',
    contentType: 'application/json',
  }),
  healthIngest: defineRoute({
    id: 'healthIngest',
    method: 'GET',
    path: '/api/v3/health/ingest',
    params: null,
    query: null,
    body: null,
    // strict at the top level (03 5.1); the nested objects are WP-04's (see CR-WP-03-7)
    response: z.strictObject({ ...IngestHealthSchema.shape, asOfSeq: CountSchema }),
    successStatus: 200,
    errors: [],
    summary: 'The last ingestion health report of the ingest service.',
    contentType: 'application/json',
  }),
  instance: defineRoute({
    id: 'instance',
    method: 'GET',
    path: '/api/v3/instance',
    params: null,
    query: null,
    body: null,
    response: InstanceInfoSchema,
    successStatus: 200,
    errors: [],
    summary: 'Identity, configuration summary, poll intervals, features and limits of the instance.',
    contentType: 'application/json',
  }),
  config: defineRoute({
    id: 'config',
    method: 'GET',
    path: '/api/v3/config',
    params: null,
    query: null,
    body: null,
    response: ConfigInspectionSchema,
    successStatus: 200,
    errors: [],
    summary: 'Effective configuration with the source of every value.',
    contentType: 'application/json',
  }),
  errors: defineRoute({
    id: 'errors',
    method: 'GET',
    path: '/api/v3/errors',
    params: null,
    query: ErrorsQuerySchema,
    body: null,
    response: ErrorsResponseSchema,
    successStatus: 200,
    errors: [],
    summary: 'Recent server and ingestion errors, newest first.',
    contentType: 'application/json',
  }),
  overview: defineRoute({
    id: 'overview',
    method: 'GET',
    path: '/api/v3/overview',
    params: null,
    query: OverviewQuerySchema,
    body: null,
    response: OverviewSchema,
    successStatus: 200,
    errors: ['range_invalid'],
    summary: 'Metrics with their source and rule, recent activity, recent errors and open alerts.',
    contentType: 'application/json',
  }),
  listSessions: defineRoute({
    id: 'listSessions',
    method: 'GET',
    path: '/api/v3/sessions',
    params: null,
    query: SessionListQuerySchema,
    body: null,
    response: pageSchema(SessionSummarySchema),
    successStatus: 200,
    errors: ['cursor_invalid', 'range_invalid', 'range_too_large', 'query_too_short'],
    summary: 'Sessions, filtered, sorted and paged with a keyset cursor.',
    contentType: 'application/json',
  }),
  getSession: defineRoute({
    id: 'getSession',
    method: 'GET',
    path: '/api/v3/sessions/:sessionId',
    params: SessionPath,
    query: null,
    body: null,
    response: SessionDetailSchema.extend({ asOfSeq: CountSchema }),
    successStatus: 200,
    errors: ['session_not_found'],
    summary: 'One session with its files, reconciliations and audit references.',
    contentType: 'application/json',
  }),
  sessionAgents: defineRoute({
    id: 'sessionAgents',
    method: 'GET',
    path: '/api/v3/sessions/:sessionId/agents',
    params: SessionPath,
    query: SessionAgentsQuerySchema,
    body: null,
    response: pageSchema(AgentNodeSchema),
    successStatus: 200,
    errors: ['session_not_found'],
    summary: 'The agents of one session in depth order.',
    contentType: 'application/json',
  }),
  sessionTimeline: defineRoute({
    id: 'sessionTimeline',
    method: 'GET',
    path: '/api/v3/sessions/:sessionId/timeline',
    params: SessionPath,
    query: SessionTimelineQuerySchema,
    body: null,
    response: EventPageSchema,
    successStatus: 200,
    errors: ['session_not_found', 'agent_not_found', 'query_too_short'],
    summary: 'The activity events of one session (the events route with the session fixed).',
    contentType: 'application/json',
    access: 'reader',
  }),
  sessionToolCalls: defineRoute({
    id: 'sessionToolCalls',
    method: 'GET',
    path: '/api/v3/sessions/:sessionId/tool-calls',
    params: SessionPath,
    query: SessionToolCallsQuerySchema,
    body: null,
    response: pageSchema(ToolCallItemSchema),
    successStatus: 200,
    errors: ['session_not_found', 'query_too_short'],
    summary: 'The tool calls of one session.',
    contentType: 'application/json',
    access: 'reader',
  }),
  sessionTransitions: defineRoute({
    id: 'sessionTransitions',
    method: 'GET',
    path: '/api/v3/sessions/:sessionId/transitions',
    params: SessionPath,
    query: TransitionListQuerySchema,
    body: null,
    response: pageSchema(TransitionItemSchema),
    successStatus: 200,
    errors: ['session_not_found'],
    summary: 'Lifecycle transitions of one session, newest first.',
    contentType: 'application/json',
  }),
  sessionUsage: defineRoute({
    id: 'sessionUsage',
    method: 'GET',
    path: '/api/v3/sessions/:sessionId/usage',
    params: SessionPath,
    query: SessionUsageQuerySchema,
    body: null,
    response: UsageReportSchema,
    successStatus: 200,
    errors: ['session_not_found'],
    summary: 'Token usage of one session by agent or model.',
    contentType: 'application/json',
  }),
  transcriptWindow: defineRoute({
    id: 'transcriptWindow',
    method: 'GET',
    path: '/api/v3/sessions/:sessionId/transcript',
    params: SessionPath,
    query: TranscriptWindowQuerySchema,
    body: null,
    response: TranscriptWindowResponseSchema,
    successStatus: 200,
    errors: ['session_not_found', 'agent_not_found', 'transcript_gone'],
    summary: 'A window of transcript entries read from the transcript file on request.',
    contentType: 'application/json',
    access: 'reader',
  }),
  transcriptLocate: defineRoute({
    id: 'transcriptLocate',
    method: 'GET',
    path: '/api/v3/sessions/:sessionId/transcript/locate',
    params: SessionPath,
    query: TranscriptLocateQuerySchema,
    body: null,
    response: TranscriptLocateResponseSchema,
    successStatus: 200,
    errors: ['session_not_found', 'agent_not_found', 'transcript_gone', 'event_not_found'],
    summary: 'The transcript entry at an index, a time or a byte offset.',
    contentType: 'application/json',
    access: 'reader',
  }),
  searchTranscript: defineRoute({
    id: 'searchTranscript',
    method: 'GET',
    path: '/api/v3/search/transcript',
    params: null,
    query: TranscriptSearchQuerySchema,
    body: null,
    response: TranscriptSearchResponseSchema,
    successStatus: 200,
    errors: ['session_not_found', 'search_busy', 'transcript_gone'],
    summary: 'Content search inside one session transcript, with honest coverage.',
    contentType: 'application/json',
    access: 'reader',
  }),
  searchTranscripts: defineRoute({
    id: 'searchTranscripts',
    method: 'GET',
    path: '/api/v3/search/transcripts',
    params: null,
    query: InstanceSearchQuerySchema,
    body: null,
    response: InstanceSearchResponseSchema,
    successStatus: 200,
    errors: ['search_busy', 'cursor_invalid', 'query_too_short'],
    summary: 'Content search across the transcripts of the instance, with honest coverage.',
    contentType: 'application/json',
    access: 'reader',
  }),
  listAgents: defineRoute({
    id: 'listAgents',
    method: 'GET',
    path: '/api/v3/agents',
    params: null,
    query: AgentListQuerySchema,
    body: null,
    response: pageSchema(AgentNodeSchema),
    successStatus: 200,
    errors: ['query_too_short'],
    summary: 'Agents across sessions, filtered, sorted and paged.',
    contentType: 'application/json',
  }),
  listEvents: defineRoute({
    id: 'listEvents',
    method: 'GET',
    path: '/api/v3/events',
    params: null,
    query: EventListQuerySchema,
    body: null,
    response: EventPageSchema,
    successStatus: 200,
    errors: ['filter_requires_scope', 'event_not_found', 'query_too_short'],
    summary: 'Activity events: history pages, a page around an event, or the live tail after an id.',
    contentType: 'application/json',
  }),
  getEvent: defineRoute({
    id: 'getEvent',
    method: 'GET',
    path: '/api/v3/events/:eventId',
    params: z.strictObject({ eventId: intString(1, Number.MAX_SAFE_INTEGER) }),
    query: null,
    body: null,
    response: ActivityEventSchema.extend({ asOfSeq: CountSchema }),
    successStatus: 200,
    errors: ['event_not_found'],
    summary: 'One activity event.',
    contentType: 'application/json',
    access: 'reader',
  }),
  listToolCalls: defineRoute({
    id: 'listToolCalls',
    method: 'GET',
    path: '/api/v3/tool-calls',
    params: null,
    query: ToolCallListQuerySchema,
    body: null,
    response: pageSchema(ToolCallItemSchema),
    successStatus: 200,
    errors: ['filter_requires_scope', 'query_too_short'],
    summary: 'Tool calls across sessions, filtered, sorted and paged.',
    contentType: 'application/json',
    access: 'reader',
  }),
  workItemBoard: defineRoute({
    id: 'workItemBoard',
    method: 'GET',
    path: '/api/v3/work-items',
    params: null,
    query: WorkItemBoardQuerySchema,
    body: null,
    response: WorkItemBoardSchema,
    successStatus: 200,
    errors: ['query_too_short'],
    summary: 'The work item board: every item (at most 500) and how it is derived.',
    contentType: 'application/json',
  }),
  getWorkItem: defineRoute({
    id: 'getWorkItem',
    method: 'GET',
    path: '/api/v3/work-items/:workItemId',
    params: z.strictObject({ workItemId: intString(1, Number.MAX_SAFE_INTEGER) }),
    query: null,
    body: null,
    response: WorkItemDetailSchema,
    successStatus: 200,
    errors: ['work_item_not_found'],
    summary: 'One work item with its member sessions.',
    contentType: 'application/json',
  }),
  analyticsUsage: defineRoute({
    id: 'analyticsUsage',
    method: 'GET',
    path: '/api/v3/analytics/usage',
    params: null,
    query: UsageQuerySchema,
    body: null,
    response: UsageReportSchema,
    successStatus: 200,
    errors: ['range_too_large'],
    summary: 'Token usage grouped by model, session, project, work item, agent or not at all.',
    contentType: 'application/json',
  }),
  analyticsSeries: defineRoute({
    id: 'analyticsSeries',
    method: 'GET',
    path: '/api/v3/analytics/series',
    params: null,
    query: SeriesQuerySchema,
    body: null,
    response: UsageSeriesSchema,
    successStatus: 200,
    errors: ['range_too_large'],
    summary: 'Token usage over time in hour or day buckets (empty buckets are omitted).',
    contentType: 'application/json',
  }),
  analyticsTools: defineRoute({
    id: 'analyticsTools',
    method: 'GET',
    path: '/api/v3/analytics/tools',
    params: null,
    query: AnalyticsToolsQuerySchema,
    body: null,
    response: ToolFrequencyReportSchema,
    successStatus: 200,
    errors: [],
    summary: 'Tool call frequency, failures and durations by tool or MCP server.',
    contentType: 'application/json',
  }),
  listAlerts: defineRoute({
    id: 'listAlerts',
    method: 'GET',
    path: '/api/v3/alerts',
    params: null,
    query: AlertListQuerySchema,
    body: null,
    response: pageSchema(AlertItemSchema),
    successStatus: 200,
    errors: [],
    summary: 'Alerts, open by default.',
    contentType: 'application/json',
  }),
  alertRules: defineRoute({
    id: 'alertRules',
    method: 'GET',
    path: '/api/v3/alerts/rules',
    params: null,
    query: null,
    body: null,
    response: AlertRulesViewSchema,
    successStatus: 200,
    errors: [],
    summary: 'The alert rules and their configured thresholds.',
    contentType: 'application/json',
  }),
  panel: defineRoute({
    id: 'panel',
    method: 'GET',
    path: '/api/v3/panels/:key',
    params: z.strictObject({ key: PanelKeySchema }),
    query: PanelQuerySchema,
    body: null,
    response: PanelResponseSchema,
    successStatus: 200,
    errors: ['panel_disabled'],
    summary:
      'One panel (git, machine, attempts, ledger, chain log, logs) with the state of each source. The query `limit` (1..200, default 30) applies to attempts only (panelQueryAllowed).',
    contentType: 'application/json',
  }),
  export: defineRoute({
    id: 'export',
    method: 'GET',
    path: '/api/v3/export',
    params: null,
    query: ExportQuerySchema,
    body: null,
    response: null,
    successStatus: 200,
    errors: ['range_invalid', 'export_busy'],
    summary: 'Streams the instance data as JSON lines in the format mcs.export/1.',
    contentType: 'application/x-ndjson',
    access: 'reader',
  }),
  ingestNudge: defineRoute({
    id: 'ingestNudge',
    method: 'POST',
    path: '/api/v3/ingest/nudge',
    params: null,
    query: null,
    body: NudgeBodySchema,
    response: null,
    successStatus: 204,
    errors: ['instance_mismatch', 'payload_too_large', 'unsupported_media_type', 'body_invalid_json'],
    summary: 'Tells the server that the spool has new data; the body carries no event data.',
    contentType: null,
    maxBodyBytes: 256, // the limit of the nudge guard (NUDGE_MAX_BODY_BYTES of the server)
  }),
  ingestProbe: defineRoute({
    id: 'ingestProbe',
    method: 'GET',
    path: '/api/v3/ingest/probes/:probeSessionId',
    params: z.strictObject({ probeSessionId: ProbeSessionIdSchema }),
    query: null,
    body: null,
    response: HookProbeResultSchema,
    successStatus: 200,
    errors: ['probe_not_found'],
    summary: 'Whether a hook probe envelope has been committed (the hook verification check V7).',
    contentType: 'application/json',
  }),
  stream: defineRoute({
    id: 'stream',
    method: 'GET',
    path: '/api/v3/stream',
    params: null,
    query: StreamQuerySchema,
    body: null,
    response: null,
    successStatus: 200,
    errors: ['stream_limit'],
    summary: 'Server-sent events: hello, change, heartbeat and reset frames.',
    contentType: 'text/event-stream',
  }),
  // the projects routes (CAW-08, design 03 7.2, Option A): every one needs the session cookie, because folder paths and
  // DA summaries are private; they are mounted on the user instance only
  listFolders: defineRoute({
    id: 'listFolders',
    method: 'GET',
    path: '/api/v3/folders',
    params: null,
    query: null,
    body: null,
    response: FolderListResponseSchema,
    successStatus: 200,
    errors: [],
    summary: 'The project folders with their DA memory and Claude home details, and what each source said.',
    contentType: 'application/json',
    access: 'session',
  }),
  addFolder: defineRoute({
    id: 'addFolder',
    method: 'POST',
    path: '/api/v3/folders',
    params: null,
    query: null,
    body: AddFolderBodySchema,
    response: FolderSchema,
    successStatus: 200,
    errors: ['folder_invalid', 'folder_limit'],
    summary: 'Adds a folder by hand to the folder list; the answer is its row.',
    contentType: 'application/json',
    access: 'session',
  }),
  removeFolder: defineRoute({
    id: 'removeFolder',
    method: 'POST',
    path: '/api/v3/folders/:key/remove',
    params: z.strictObject({ key: ProjectIdSchema }),
    query: null,
    body: EmptyBodySchema,
    response: null,
    successStatus: 204,
    errors: ['folder_not_found'],
    summary: 'Removes a folder that was added by hand from the folder list; the folder on disk is not touched.',
    contentType: null,
    access: 'session',
  }),
  sessionResume: defineRoute({
    id: 'sessionResume',
    method: 'GET',
    path: '/api/v3/sessions/:sessionId/resume',
    params: SessionPath,
    query: null,
    body: null,
    response: ResumeEligibilitySchema,
    successStatus: 200,
    errors: ['session_not_found'],
    summary: 'Whether the session can be resumed in a terminal, whether a copy can, and why not.',
    contentType: 'application/json',
    access: 'session',
  }),
  // @wp-begin CAW-09
  // the access and terminal routes (CAW-09, design 02 2.1): mounted on the user instance only; every write is a POST and
  // answers 200 (no DELETE, no 201); the socket is a registry route like the others and answers 426 to a plain GET
  authSession: defineRoute({
    id: 'authSession',
    method: 'GET',
    path: '/api/v3/auth/session',
    params: null,
    query: null,
    body: null,
    response: AuthSessionResponseSchema,
    successStatus: 200,
    errors: [],
    summary:
      'Whether the request carries a valid session cookie; the page asks this before it exchanges an access code.',
    contentType: 'application/json',
    access: 'open',
  }),
  authExchange: defineRoute({
    id: 'authExchange',
    method: 'POST',
    path: '/api/v3/auth/exchange',
    params: null,
    query: null,
    body: ExchangeBodySchema,
    response: ExchangeResponseSchema,
    successStatus: 200,
    errors: ['access_code_invalid', 'access_rate_limited'],
    summary:
      'Redeems the one-time access code of the login link once and answers with the session cookie in Set-Cookie; the code is single use and short lived.',
    contentType: 'application/json',
    access: 'ticket',
  }),
  authLogout: defineRoute({
    id: 'authLogout',
    method: 'POST',
    path: '/api/v3/auth/logout',
    params: null,
    query: null,
    body: EmptyBodySchema,
    response: LogoutResponseSchema,
    successStatus: 200,
    errors: [],
    summary: 'Ends the session: the credential is revoked, its sockets close and the cookie is cleared.',
    contentType: 'application/json',
    access: 'session',
  }),
  terminalState: defineRoute({
    id: 'terminalState',
    method: 'GET',
    path: '/api/v3/terminal/state',
    params: null,
    query: null,
    body: null,
    response: TerminalStateSchema,
    successStatus: 200,
    errors: [],
    summary:
      'What the terminal can do on this system (capabilities, with the reason when it cannot) and the live sessions; the polling fallback of the events feed.',
    contentType: 'application/json',
    access: 'session',
  }),
  terminalEvents: defineRoute({
    id: 'terminalEvents',
    method: 'GET',
    path: '/api/v3/terminal/events',
    params: null,
    query: null,
    body: null,
    response: null,
    successStatus: 200,
    errors: ['stream_limit'],
    summary:
      'Server-sent events: hello, the full list of live sessions after every change (latest wins) and heartbeat frames.',
    contentType: 'text/event-stream',
    access: 'session',
  }),
  terminalCreateSession: defineRoute({
    id: 'terminalCreateSession',
    method: 'POST',
    path: '/api/v3/terminal/sessions',
    params: null,
    query: null,
    body: CreateSessionBodySchema,
    response: CreateSessionResponseSchema,
    successStatus: 200,
    errors: ['folder_invalid', 'claude_not_found', 'terminal_unavailable', 'terminal_limit'],
    summary:
      'Starts the claude command in a folder as a new terminal session; the body carries the folder only, never a command line, arguments or an environment.',
    contentType: 'application/json',
    access: 'session',
  }),
  terminalKillSession: defineRoute({
    id: 'terminalKillSession',
    method: 'POST',
    path: '/api/v3/terminal/sessions/:name/kill',
    params: TerminalNameParamsSchema,
    query: null,
    body: EmptyBodySchema,
    response: KillSessionResponseSchema,
    successStatus: 200,
    errors: ['terminal_not_found'],
    summary: 'Kills the process of a terminal session; its viewers get the exit frame and the close code killed.',
    contentType: 'application/json',
    access: 'session',
  }),
  terminalSocket: defineRoute({
    id: 'terminalSocket',
    method: 'GET',
    path: '/api/v3/terminal/sessions/:name/socket',
    params: TerminalNameParamsSchema,
    query: null,
    body: null,
    response: null,
    successStatus: 101,
    errors: ['terminal_not_found', 'upgrade_required', 'stream_limit', 'terminal_unavailable'],
    summary:
      'WebSocket (subprotocol caw.terminal.v1) to one terminal: binary frames are the raw bytes in both directions, text frames are the protocol messages; a plain GET answers 426.',
    contentType: 'websocket',
    access: 'session',
  }),
  terminalPickFolder: defineRoute({
    id: 'terminalPickFolder',
    method: 'POST',
    path: '/api/v3/terminal/pick-folder',
    params: null,
    query: null,
    body: EmptyBodySchema,
    response: PickFolderResponseSchema,
    successStatus: 200,
    errors: ['picker_busy', 'terminal_unavailable'],
    summary:
      'Opens the folder dialog of the computer and answers the chosen folder, or null when the dialog was closed.',
    contentType: 'application/json',
    access: 'session',
  }),
  terminalResume: defineRoute({
    id: 'terminalResume',
    method: 'POST',
    path: '/api/v3/terminal/resume',
    params: null,
    query: null,
    body: ResumeBodySchema,
    response: ResumeResponseSchema,
    successStatus: 200,
    errors: [
      'session_not_found',
      'resume_unavailable',
      'folder_invalid',
      'claude_not_found',
      'terminal_unavailable',
      'terminal_limit',
    ],
    summary:
      'Resumes a monitored session in a new terminal (claude --resume), or a copy of it with fork; the engine plans the folder and the arguments.',
    contentType: 'application/json',
    access: 'session',
  }),
  // @wp-end CAW-09
  // @wp-begin CAW-145
  terminalOpenNative: defineRoute({
    id: 'terminalOpenNative',
    method: 'POST',
    path: '/api/v3/terminal/open-native',
    params: null,
    query: null,
    body: ResumeBodySchema,
    response: OpenNativeResponseSchema,
    successStatus: 200,
    errors: [
      'session_not_found',
      'resume_unavailable',
      'folder_invalid',
      'claude_not_found',
      'terminal_unavailable',
      'terminal_limit',
    ],
    summary:
      "Opens a monitored session in a new window of the person's own terminal (claude --resume); the engine plans the folder and the arguments.",
    contentType: 'application/json',
    access: 'session',
  }),
  // @wp-end CAW-145
  // @wp-begin CAW-93
  // the restore list (ADR 0113): the conversations of the last run that can be offered for resume. There is no start here: a
  // restore is the browser's call of `terminalResume`. The cookie only, no Bearer value
  terminalRestorable: defineRoute({
    id: 'terminalRestorable',
    method: 'GET',
    path: '/api/v3/terminal/restorable',
    params: null,
    query: null,
    body: null,
    response: TerminalRestorableResponseSchema,
    successStatus: 200,
    errors: [],
    summary:
      'The conversations that were open in the workspace and can be offered for resume, with why one cannot; empty where nothing is kept.',
    contentType: 'application/json',
    access: 'session',
  }),
  terminalRestorableForget: defineRoute({
    id: 'terminalRestorableForget',
    method: 'POST',
    path: '/api/v3/terminal/restorable/forget',
    params: null,
    query: null,
    body: RestoreForgetBodySchema,
    response: RestoreForgetResponseSchema,
    successStatus: 200,
    errors: ['terminal_unavailable'],
    summary:
      'Removes entries from the restore list; an unknown id is not an error and the answer counts what went. No process is touched.',
    contentType: 'application/json',
    access: 'session',
  }),
  // @wp-end CAW-93
  // @wp-begin CAW-95
  // agent control (ADR 0116): eight routes of a person behind the cookie, nine of an agent behind the bearer of a grant.
  // There is no route that sends keys, answers a dialog, runs a command or creates a grant without a person
  controlState: defineRoute({
    id: 'controlState',
    method: 'GET',
    path: '/api/v3/terminal/control/state',
    params: null,
    query: null,
    body: null,
    response: ControlViewSchema,
    successStatus: 200,
    errors: [],
    summary: 'The agent control view: the mode, the grants, the controlled sessions and the notes; no secret.',
    contentType: 'application/json',
    access: 'session',
  }),
  controlSetMode: defineRoute({
    id: 'controlSetMode',
    method: 'POST',
    path: '/api/v3/terminal/control/mode',
    params: null,
    query: null,
    body: ControlSetModeBodySchema,
    response: ControlViewSchema,
    successStatus: 200,
    errors: ['terminal_unavailable'],
    summary: 'Turns agent control on or off; it is off at every start and off revokes every grant.',
    contentType: 'application/json',
    access: 'session',
  }),
  controlCreateGrant: defineRoute({
    id: 'controlCreateGrant',
    method: 'POST',
    path: '/api/v3/terminal/control/grants',
    params: null,
    query: null,
    body: ControlCreateGrantBodySchema,
    response: ControlCreateGrantResponseSchema,
    successStatus: 200,
    errors: ['control_disabled', 'grant_not_found', 'control_budget'],
    summary: 'Creates a grant that a script or an agent can use; the answer is the only time its bearer is shown.',
    contentType: 'application/json',
    access: 'session',
  }),
  controlRevokeGrant: defineRoute({
    id: 'controlRevokeGrant',
    method: 'POST',
    path: '/api/v3/terminal/control/grants/:id/revoke',
    params: ControlGrantParamsSchema,
    query: null,
    body: EmptyBodySchema,
    response: ControlRevokeGrantResponseSchema,
    successStatus: 200,
    errors: ['grant_not_found'],
    summary: 'Revokes one grant; its bearer stops working at once and no session is ended.',
    contentType: 'application/json',
    access: 'session',
  }),
  controlPause: defineRoute({
    id: 'controlPause',
    method: 'POST',
    path: '/api/v3/terminal/control/pause',
    params: null,
    query: null,
    body: EmptyBodySchema,
    response: ControlViewSchema,
    successStatus: 200,
    errors: [],
    summary: 'Pauses agent control: every grant is revoked and every wait ends; no session is ended.',
    contentType: 'application/json',
    access: 'session',
  }),
  controlResume: defineRoute({
    id: 'controlResume',
    method: 'POST',
    path: '/api/v3/terminal/control/resume',
    params: null,
    query: null,
    body: EmptyBodySchema,
    response: ControlViewSchema,
    successStatus: 200,
    errors: ['control_disabled'],
    summary: 'Ends a pause; refused while the audit cannot be written.',
    contentType: 'application/json',
    access: 'session',
  }),
  controlTakeOver: defineRoute({
    id: 'controlTakeOver',
    method: 'POST',
    path: '/api/v3/terminal/control/sessions/:name/take-over',
    params: TerminalNameParamsSchema,
    query: null,
    body: EmptyBodySchema,
    response: ControlTakeOverResponseSchema,
    successStatus: 200,
    errors: ['terminal_not_found'],
    summary: 'Takes a session back from every grant; from then on no grant can use it.',
    contentType: 'application/json',
    access: 'session',
  }),
  controlAudit: defineRoute({
    id: 'controlAudit',
    method: 'GET',
    path: '/api/v3/terminal/control/audit',
    params: null,
    query: ControlAuditQuerySchema,
    body: null,
    response: ControlAuditResponseSchema,
    successStatus: 200,
    errors: [],
    summary: 'The newest lines of the control audit: metadata only, no prompt, result, path or secret.',
    contentType: 'application/json',
    access: 'session',
  }),
  controlWhoami: defineRoute({
    id: 'controlWhoami',
    method: 'GET',
    path: '/api/v3/control/grant',
    params: null,
    query: null,
    body: null,
    response: ControlWhoamiResponseSchema,
    successStatus: 200,
    errors: [],
    summary: 'What the grant of the caller allows, what it used and when it ends.',
    contentType: 'application/json',
    access: 'grant',
  }),
  controlSessions: defineRoute({
    id: 'controlSessions',
    method: 'GET',
    path: '/api/v3/control/sessions',
    params: null,
    query: null,
    body: null,
    response: ControlSessionsResponseSchema,
    successStatus: 200,
    errors: ['grant_scope'],
    summary: 'The sessions in the scope of the grant with their readiness; other sessions do not exist for it.',
    contentType: 'application/json',
    access: 'grant',
  }),
  controlSpawn: defineRoute({
    id: 'controlSpawn',
    method: 'POST',
    path: '/api/v3/control/sessions',
    params: null,
    query: null,
    body: ControlSpawnBodySchema,
    response: ControlSpawnResponseSchema,
    successStatus: 200,
    errors: [
      'folder_invalid',
      'control_budget',
      'spawn_launch_unsafe',
      'prompt_invalid',
      'prompt_unverified',
      'prompt_stalled',
      'session_busy',
      'human_active',
      'terminal_limit',
      'terminal_unavailable',
      'claude_not_found',
      'grant_scope',
    ],
    summary:
      'Starts a session in a folder of the grant, launched as the app launches any session, with an optional prompt.',
    contentType: 'application/json',
    access: 'grant',
    maxBodyBytes: CONTROL_LIMITS.promptBodyMaxBytes,
  }),
  controlPrompt: defineRoute({
    id: 'controlPrompt',
    method: 'POST',
    path: '/api/v3/control/sessions/:name/prompt',
    params: TerminalNameParamsSchema,
    query: null,
    body: ControlPromptBodySchema,
    response: ControlPromptResponseSchema,
    successStatus: 200,
    errors: [
      'terminal_not_found',
      'grant_scope',
      'taken_over',
      'prompt_invalid',
      'prompt_unverified',
      'session_busy',
      'session_blocked',
      'not_observable',
      'human_active',
      'control_budget',
      'prompt_stalled',
    ],
    summary: 'Types one prompt into a session that the monitor observed as ready; never into a dialog.',
    contentType: 'application/json',
    access: 'grant',
    maxBodyBytes: CONTROL_LIMITS.promptBodyMaxBytes,
  }),
  controlWait: defineRoute({
    id: 'controlWait',
    method: 'GET',
    path: '/api/v3/control/sessions/:name/wait',
    params: TerminalNameParamsSchema,
    query: ControlWaitQuerySchema,
    body: null,
    response: ControlWaitResponseSchema,
    successStatus: 200,
    errors: ['terminal_not_found', 'grant_scope', 'taken_over', 'control_budget', 'control_disabled'],
    summary: 'Waits until a session is ready, blocked or ended, or until the time runs out.',
    contentType: 'application/json',
    access: 'grant',
  }),
  controlResult: defineRoute({
    id: 'controlResult',
    method: 'GET',
    path: '/api/v3/control/sessions/:name/result',
    params: TerminalNameParamsSchema,
    query: ControlResultQuerySchema,
    body: null,
    response: ControlResultResponseSchema,
    successStatus: 200,
    errors: ['terminal_not_found', 'grant_scope', 'taken_over', 'not_observable', 'session_replaced'],
    summary: 'The answer of one turn read from the transcript, bounded and labelled untrusted; never terminal output.',
    contentType: 'application/json',
    access: 'grant',
  }),
  controlInterrupt: defineRoute({
    id: 'controlInterrupt',
    method: 'POST',
    path: '/api/v3/control/sessions/:name/interrupt',
    params: TerminalNameParamsSchema,
    query: null,
    body: EmptyBodySchema,
    response: ControlInterruptResponseSchema,
    successStatus: 200,
    errors: [
      'terminal_not_found',
      'grant_scope',
      'taken_over',
      'session_blocked',
      'not_observable',
      'human_active',
      'session_busy',
      'interrupt_stalled',
    ],
    summary: 'Interrupts a running turn; sends nothing at a dialog or to an idle session.',
    contentType: 'application/json',
    access: 'grant',
  }),
  controlKill: defineRoute({
    id: 'controlKill',
    method: 'POST',
    path: '/api/v3/control/sessions/:name/kill',
    params: TerminalNameParamsSchema,
    query: null,
    body: EmptyBodySchema,
    response: ControlKillResponseSchema,
    successStatus: 200,
    errors: ['terminal_not_found', 'grant_scope', 'taken_over'],
    summary: 'Ends a session that this grant started.',
    contentType: 'application/json',
    access: 'grant',
  }),
  controlNote: defineRoute({
    id: 'controlNote',
    method: 'POST',
    path: '/api/v3/control/sessions/:name/note',
    params: TerminalNameParamsSchema,
    query: null,
    body: ControlNoteBodySchema,
    response: ControlNoteResponseSchema,
    successStatus: 200,
    errors: ['terminal_not_found', 'grant_scope', 'taken_over', 'control_budget'],
    summary: 'Puts a short note of the agent on a session row, shown as untrusted text.',
    contentType: 'application/json',
    access: 'grant',
  }),
  // @wp-end CAW-95
  // @wp-begin WP-29
  explainCompletion: defineRoute({
    id: 'explainCompletion',
    method: 'GET',
    path: '/api/v3/completion',
    params: null,
    query: CompletionQuerySchema,
    body: null,
    response: CompletionResponseSchema,
    successStatus: 200,
    errors: ['completion_target_not_found'],
    summary:
      'Whether an unattended run really finished: the outcome (completed, failed or not terminal), the lifecycle state and the evidence. Give exactly one of session (a session id), label (an exact, case-sensitive label, 1..200 characters) and attemptPart (0..512 characters; the empty part is allowed). A terminal outcome rests on observed evidence only.',
    contentType: 'application/json',
  }),
  // @wp-end WP-29
} as const;

export type Routes = typeof routes;
export type RouteId = keyof Routes;

/** Every route id of the registry, in declaration order. */
export const ROUTE_IDS: readonly RouteId[] = Object.values(routes).map((route) => route.id);

/**
 * Who may call each route, written out a second time on purpose (02 2.1, D1): the type makes a route without an entry a
 * compile error, and the meta-test of `routes.test.ts` compares every entry with the definition and pins the groups (the nine
 * reader routes, the session routes, the one ticket route, the open rest). A route's access changes in two places, in review.
 */
export const ACCESS_POLICY: Readonly<Record<RouteId, RouteAccess>> = {
  legacyHealth: 'open',
  health: 'open',
  healthIngest: 'open',
  instance: 'open',
  config: 'open',
  errors: 'open',
  overview: 'open',
  listSessions: 'open',
  getSession: 'open',
  sessionAgents: 'open',
  sessionTimeline: 'reader',
  sessionToolCalls: 'reader',
  sessionTransitions: 'open',
  sessionUsage: 'open',
  transcriptWindow: 'reader',
  transcriptLocate: 'reader',
  searchTranscript: 'reader',
  searchTranscripts: 'reader',
  listAgents: 'open',
  listEvents: 'open',
  getEvent: 'reader',
  listToolCalls: 'reader',
  workItemBoard: 'open',
  getWorkItem: 'open',
  analyticsUsage: 'open',
  analyticsSeries: 'open',
  analyticsTools: 'open',
  listAlerts: 'open',
  alertRules: 'open',
  panel: 'open',
  export: 'reader',
  ingestNudge: 'open',
  ingestProbe: 'open',
  stream: 'open',
  listFolders: 'session',
  addFolder: 'session',
  removeFolder: 'session',
  sessionResume: 'session',
  authSession: 'open',
  authExchange: 'ticket',
  authLogout: 'session',
  terminalState: 'session',
  terminalEvents: 'session',
  terminalCreateSession: 'session',
  terminalKillSession: 'session',
  terminalSocket: 'session',
  terminalPickFolder: 'session',
  terminalResume: 'session',
  terminalOpenNative: 'session',
  terminalRestorable: 'session',
  terminalRestorableForget: 'session',
  controlState: 'session',
  controlSetMode: 'session',
  controlCreateGrant: 'session',
  controlRevokeGrant: 'session',
  controlPause: 'session',
  controlResume: 'session',
  controlTakeOver: 'session',
  controlAudit: 'session',
  controlWhoami: 'grant',
  controlSessions: 'grant',
  controlSpawn: 'grant',
  controlPrompt: 'grant',
  controlWait: 'grant',
  controlResult: 'grant',
  controlInterrupt: 'grant',
  controlKill: 'grant',
  controlNote: 'grant',
  explainCompletion: 'open',
};

/**
 * Every route that changes something: the POST routes (there is no DELETE, 02 D2). The nudge of the spool is the one that
 * stays `open`; every other one needs the session cookie, for the exchange the one-time access code, or for the writes of
 * an agent the bearer of a grant.
 */
export const WRITE_ROUTE_IDS: readonly RouteId[] = [
  'ingestNudge',
  'addFolder',
  'removeFolder',
  'authExchange',
  'authLogout',
  'terminalCreateSession',
  'terminalKillSession',
  'terminalPickFolder',
  'terminalResume',
  'terminalOpenNative',
  'terminalRestorableForget',
  'controlSetMode',
  'controlCreateGrant',
  'controlRevokeGrant',
  'controlPause',
  'controlResume',
  'controlTakeOver',
  'controlSpawn',
  'controlPrompt',
  'controlInterrupt',
  'controlKill',
  'controlNote',
];

// ---- URL building --------------------------------------------------------------------------------------------------

/**
 * Fills the `:name` segments of a route path. Each value is checked with the route's `params` schema in its text form,
 * then percent-encoded; a missing or invalid value throws.
 */
export function buildPath(
  route: Pick<RouteDefinition, 'path' | 'params' | 'id'>,
  params: Readonly<Record<string, string | number>> = {},
): string {
  const text: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) text[key] = String(value);
  if (route.params !== null) {
    const checked = route.params.safeParse(text);
    if (!checked.success) throw new TypeError(`route ${route.id}: invalid path parameters`);
  }
  return route.path.replace(/:(\w+)/g, (_match, name: string) => {
    const value = text[name];
    if (value === undefined) throw new TypeError(`route ${route.id}: missing path parameter ${name}`);
    return encodeURIComponent(value);
  });
}

/** `buildPath` plus the query string of `toQuery(query)` (sorted keys); the URL is relative to the server origin. */
export function routeUrl(
  route: Pick<RouteDefinition, 'path' | 'params' | 'id'>,
  options: { params?: Readonly<Record<string, string | number>>; query?: Readonly<Record<string, unknown>> } = {},
): string {
  const path = buildPath(route, options.params);
  const query = queryString(toQuery(options.query ?? {}));
  return query === '' ? path : `${path}?${query}`;
}
