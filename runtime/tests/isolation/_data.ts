// What the data isolation and privacy rows share (WP-73): transcripts written from the builder before an instance starts, the
// token totals they must produce (computed from the builder inputs, never from the system under test), the wait for a finished
// ingestion, and one request list that names every route of the API, so that a new route cannot be left out unnoticed.
import { join } from 'node:path';

import { routes, type RouteId } from '@mcs/shared';
import { TranscriptBuilder, allocatePort, httpRequest, waitFor, type UsageFixture } from '@mcs/testkit';
import { expect } from 'vitest';

import { forward, transcriptsFolder, watchTranscriptsIn, type TokenFour } from './_hooks.ts';
import type { IsolatedWorkspace, RunningInstance } from './_setup.ts';

/** The rule both instances of a pair use: the labels of A and B collide on purpose (two instances with overlapping labels). */
export const SHARED_RULES = [{ match: 'JOB=([a-z]+)', label: 'job {1}' }] as const;

async function configure(ws: Pick<IsolatedWorkspace, 'slug' | 'mcs'>, set: string): Promise<void> {
  const run = await ws.mcs(['configure', '--task', ws.slug, '--set', set, '--reason', 'data isolation row']);
  expect(run.code, run.stderr).toBe(0);
}

/**
 * A server takes the port it is given or fails: with a port scan it would bind the next free one when another test run of the
 * machine holds the port, and the requests of the test would reach that other run.
 */
export function takeOnlyThePortGiven(ws: Pick<IsolatedWorkspace, 'slug' | 'mcs'>): Promise<void> {
  return configure(ws, 'server.portScan=0');
}

/** Ports are shared with every other test run of the machine: one can be taken between its allocation and the start. */
const START_ATTEMPTS = 5;

/** `start` of a workspace on a port allocated right before it, on another one when that port was taken meanwhile. */
export async function startOnFreePort(ws: IsolatedWorkspace): Promise<RunningInstance> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await ws.start(await allocatePort());
    } catch (error) {
      if (attempt >= START_ATTEMPTS || !String(error).includes('PORT_EXHAUSTED')) throw error;
    }
  }
}

/** Points the instance at its own transcripts folder below the shared Claude home, with the shared session rule. */
export async function watchOwnFolder(ws: IsolatedWorkspace): Promise<string> {
  const dir = transcriptsFolder(ws.env, ws.slug);
  await watchTranscriptsIn(ws, dir);
  await configure(ws, `session_rules=${JSON.stringify(SHARED_RULES)}`);
  await takeOnlyThePortGiven(ws);
  return dir;
}

const START_AGO_MS = 10 * 60_000;

function builderFor(dir: string, sessionId: string, agentId?: string): TranscriptBuilder {
  return new TranscriptBuilder({
    sessionId,
    cwd: forward(join(dir, 'FIXTURE-cwd')),
    startMs: Date.now() - START_AGO_MS,
    ...(agentId === undefined ? {} : { agentId }),
  });
}

/** Writes `<dir>/<sessionId>.jsonl` and returns the builder, whose usage is what an instance must report for the file. */
export function writeSession(dir: string, sessionId: string, fill: (b: TranscriptBuilder) => void): TranscriptBuilder {
  const builder = builderFor(dir, sessionId);
  fill(builder);
  builder.write(join(dir, `${sessionId}.jsonl`));
  return builder;
}

/** Writes the transcript and the `.meta.json` of one subagent of `sessionId`. */
export function writeSubagent(
  dir: string,
  sessionId: string,
  agentId: string,
  fill: (b: TranscriptBuilder) => void,
): TranscriptBuilder {
  const builder = builderFor(dir, sessionId, agentId);
  fill(builder);
  builder.write(join(dir, sessionId, 'subagents', `agent-${agentId}.jsonl`));
  return builder;
}

/** One assistant answer with its own usage, so that the totals of two sessions can never be mistaken for each other. */
export function answer(
  b: TranscriptBuilder,
  messageId: string,
  text: string,
  usage: UsageFixture = { input_tokens: 10, output_tokens: 20 },
): void {
  b.assistant({ messageId, text, usage, stop: 'end_turn' });
}

/** The totals of the messages of all `builders`, every message id counted once (a resumed copy repeats ids). */
export function expectedUsage(...builders: readonly TranscriptBuilder[]): TokenFour {
  const messages = new Map(builders.flatMap((b) => [...b.usageByMessage()]));
  const total = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
  for (const u of messages.values()) {
    total.input += u.input_tokens;
    total.output += u.output_tokens;
    total.cacheRead += u.cache_read_input_tokens;
    total.cacheCreation += u.cache_creation_input_tokens;
  }
  return total;
}

export async function getJson(port: number, path: string): Promise<{ status: number; body: unknown; text: string }> {
  const reply = await httpRequest(port, path);
  let body: unknown = null;
  try {
    body = JSON.parse(reply.body);
  } catch {
    // the export is JSON lines, not one document
  }
  return { status: reply.status, body, text: reply.body };
}

/** How long the change sequence must stand still before the ingestion counts as finished. */
const QUIET_MS = 2_000;

/**
 * Waits until every session of `sessionIds` is known with each of its files read to the end, and until no further change is
 * recorded for a while: the discovery pass that would have picked up a foreign file is then over.
 */
export async function settled(port: number, sessionIds: readonly string[]): Promise<void> {
  await waitFor(
    async () => {
      for (const id of sessionIds) {
        const reply = await getJson(port, `/api/v3/sessions/${id}`);
        const parsed = routes.getSession.response.safeParse(reply.body);
        if (reply.status !== 200 || !parsed.success || parsed.data.files.length === 0) return false;
        if (!parsed.data.files.every((f) => f.behindBytes === 0 && f.state === 'active')) return false;
      }
      return true;
    },
    { what: `every transcript of ${String(sessionIds.length)} sessions imported`, timeoutMs: 90_000, intervalMs: 250 },
  );
  let head = -1;
  let quietSince = Date.now();
  await waitFor(
    async () => {
      const now = await headSeq(port);
      if (now !== head) {
        head = now;
        quietSince = Date.now();
      }
      return Date.now() - quietSince >= QUIET_MS;
    },
    { what: 'the change log to be quiet', timeoutMs: 60_000, intervalMs: 200 },
  );
}

/** The sequence number of the newest change of the instance. */
export async function headSeq(port: number): Promise<number> {
  const reply = await getJson(port, '/api/v3/sessions?limit=1');
  return routes.listSessions.response.parse(reply.body).asOfSeq;
}

/** The needles of `needles` that `text` contains. */
export function found(text: string, needles: readonly string[]): string[] {
  return needles.filter((needle) => text.includes(needle));
}

export interface RouteIds {
  readonly sessionId: string;
  readonly agentId: string;
  readonly eventId: number;
  readonly workItemId: number;
}

/**
 * How a test reaches a route. `metadata`: a GET that answers without transcript text. `text`: a GET that returns transcript
 * text. `user`: mounted on the app instance only. `write`: not a read. `stream`: the event stream.
 */
export type RoutePlan =
  | { readonly kind: 'metadata' | 'text' | 'user'; readonly paths: readonly string[] }
  | { readonly kind: 'write' | 'stream' };

/** The routes whose answer on a plain task may be a refusal: a disabled panel, a probe that was never sent, an empty board. */
export const MAY_REFUSE: ReadonlySet<string> = new Set(['panel', 'ingestProbe', 'getWorkItem']);

/** Every route of the registry: the record type makes a route without a plan a compile error. */
export function routePlan(ids: RouteIds, searchFor = 'FIXTURE'): Record<RouteId, RoutePlan> {
  const session = `/api/v3/sessions/${ids.sessionId}`;
  const q = encodeURIComponent(searchFor);
  const metadata = (...paths: string[]): RoutePlan => ({ kind: 'metadata', paths });
  const text = (...paths: string[]): RoutePlan => ({ kind: 'text', paths });
  const user = (...paths: string[]): RoutePlan => ({ kind: 'user', paths });
  const write: RoutePlan = { kind: 'write' };
  return {
    legacyHealth: metadata('/api/health'),
    health: metadata('/api/v3/health'),
    healthIngest: metadata('/api/v3/health/ingest'),
    instance: metadata('/api/v3/instance'),
    config: metadata('/api/v3/config'),
    errors: metadata('/api/v3/errors?limit=200'),
    overview: metadata('/api/v3/overview?range=all&includeUnmatched=1'),
    listSessions: metadata('/api/v3/sessions?limit=200&range=all&includeUnmatched=1&includeTotal=1'),
    getSession: metadata(session),
    sessionAgents: metadata(`${session}/agents`),
    sessionTimeline: metadata(`${session}/timeline?limit=200`),
    sessionToolCalls: metadata(`${session}/tool-calls?limit=200`),
    sessionTransitions: metadata(`${session}/transitions`),
    sessionUsage: metadata(`${session}/usage?groupBy=agent`, `${session}/usage?groupBy=model`),
    transcriptWindow: text(`${session}/transcript`, `${session}/transcript?agent=${ids.agentId}`),
    transcriptLocate: text(`${session}/transcript/locate?i=0`),
    searchTranscript: text(`/api/v3/search/transcript?session=${ids.sessionId}&q=${q}`),
    searchTranscripts: text(`/api/v3/search/transcripts?q=${q}&range=all`),
    listAgents: metadata('/api/v3/agents?range=all&includeUnmatched=1&includeInternal=1&limit=200'),
    listEvents: metadata('/api/v3/events?limit=200'),
    getEvent: metadata(`/api/v3/events/${String(ids.eventId)}`),
    listToolCalls: metadata(`/api/v3/tool-calls?session=${ids.sessionId}&limit=200`),
    workItemBoard: metadata('/api/v3/work-items'),
    getWorkItem: metadata(`/api/v3/work-items/${String(ids.workItemId)}`),
    analyticsUsage: metadata(
      ...['model', 'session', 'project', 'workItem', 'agent', 'none'].map(
        (by) => `/api/v3/analytics/usage?groupBy=${by}&range=all`,
      ),
    ),
    analyticsSeries: metadata('/api/v3/analytics/series?range=all'),
    analyticsTools: metadata('/api/v3/analytics/tools?range=all'),
    listAlerts: metadata('/api/v3/alerts?status=open,resolved&limit=200'),
    alertRules: metadata('/api/v3/alerts/rules'),
    panel: metadata(
      ...['git', 'machine', 'attempts', 'ledger', 'chainLog', 'logs'].map((key) => `/api/v3/panels/${key}`),
    ),
    export: metadata('/api/v3/export', '/api/v3/export?redaction=strict'),
    ingestNudge: write,
    ingestProbe: metadata('/api/v3/ingest/probes/probe-fixture'),
    stream: { kind: 'stream' },
    listFolders: user('/api/v3/folders'),
    addFolder: write,
    removeFolder: write,
    sessionResume: user(`${session}/resume`),
    authSession: user('/api/v3/auth/session'),
    authExchange: write,
    authLogout: write,
    terminalState: user('/api/v3/terminal/state'),
    terminalEvents: user('/api/v3/terminal/events'),
    terminalCreateSession: write,
    terminalKillSession: write,
    terminalSocket: user('/api/v3/terminal/sessions/fixture/socket'),
    terminalPickFolder: write,
    terminalResume: write,
    terminalRestorable: user('/api/v3/terminal/restorable'),
    terminalRestorableForget: write,
    terminalOpenNative: write,
    // agent control (ADR 0116): the routes of a person and of a grant, none of them on a task
    controlState: user('/api/v3/terminal/control/state'),
    controlSetMode: write,
    controlCreateGrant: write,
    controlRevokeGrant: write,
    controlPause: write,
    controlResume: write,
    controlTakeOver: write,
    controlAudit: user('/api/v3/terminal/control/audit'),
    controlWhoami: user('/api/v3/control/grant'),
    controlSessions: user('/api/v3/control/sessions'),
    controlSpawn: write,
    controlPrompt: write,
    controlWait: user('/api/v3/control/sessions/fixture/wait'),
    controlResult: user('/api/v3/control/sessions/fixture/result'),
    controlInterrupt: write,
    controlKill: write,
    controlNote: write,
    explainCompletion: metadata(`/api/v3/completion?session=${ids.sessionId}`),
  };
}

/** The paths of one kind, each with the route it belongs to. */
export function pathsOfKind(
  plan: Record<RouteId, RoutePlan>,
  kind: 'metadata' | 'text' | 'user',
): { route: string; path: string }[] {
  return Object.entries(plan).flatMap(([route, entry]) =>
    entry.kind === kind && 'paths' in entry ? entry.paths.map((path) => ({ route, path })) : [],
  );
}
