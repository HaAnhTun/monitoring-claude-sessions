// The web data model against the real server (CAW-173, 04 11.3): every GET route of the shared registry is asked once
// through the web `createApiClient`, which validates each answer with the registry's own schema. The walk is driven by the
// registry, not by a list written here: a route without a case fails with its name, so a new route cannot be added without a
// cross-stack case. A task instance holds the demo data; the routes behind the session cookie are mounted on the user
// instance only, so a second, hermetic user instance answers those.
// the DOM of the rendered hook: this import stays first
import './helpers/dom.ts';

import { join } from 'node:path';

import {
  ExportLineSchemas,
  PANEL_KEYS,
  StreamHelloSchema,
  routes,
  toQuery,
  type PanelKey,
  type RouteDefinition,
  type RouteId,
} from '@mcs/shared';
import { PROBE_NOTIFICATION_TYPE, PROBE_SESSION_PREFIX } from '@mcs/shared/protocol';
import {
  TranscriptBuilder,
  buildClaudeHome,
  hookPayload,
  killAllTracked,
  runHookHandler,
  startUserInstance,
  waitFor,
  type DemoLetter,
  type UserInstance,
} from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApiClient, type ApiClient, type ResponseSchema } from '../src/data/api-client.ts';
import {
  ENDPOINT_NAMES,
  ENDPOINT_ROUTE,
  panelEndpoint,
  pathFor,
  toAnalyticsSeriesFilter,
  toAnalyticsToolsFilter,
  toAnalyticsUsageFilter,
  toEventFilter,
  toSessionFilter,
  type EndpointName,
} from '../src/data/endpoints.ts';
import { pageQuery } from '../src/data/hooks/useInstance.ts';
import { useSessions } from '../src/data/hooks/useSessions.ts';
import { activitySpec, analyticsSpec, parseUrlState, sessionsSpec } from '../src/lib/url-state.ts';
import { createEventsClient } from '../src/terminal/events-client.ts';
import { startDemoInstance, type DemoInstance } from './helpers/instance.ts';
import { createNodeEventSource } from './helpers/node-event-source.ts';
import { renderHook } from './helpers/render-hook.ts';

const WAIT_MS = 30_000;
const USER_SESSION_ID = 'f1f1f1f1-0000-4000-8000-0000000000e1';
const PROBE_ID = `${PROBE_SESSION_PREFIX}0123456789ab`;

interface UserWorld {
  readonly app: UserInstance;
  /** The web API client, with the session cookie and the page's Origin that a browser would send. */
  readonly api: ApiClient;
  readonly headers: Readonly<Record<string, string>>;
}

let task: DemoInstance;
let user: UserWorld;
/** Filled as the instances start, so that a failed start still removes what did start. */
const started: DemoInstance[] = [];

async function startUserWorld(): Promise<UserWorld> {
  const app = await startUserInstance({
    purpose: 'web-int-user',
    prepare: (sandbox) => {
      buildClaudeHome(sandbox.paths.claudeHome, {
        nowMs: Date.now(),
        sessions: [
          {
            id: USER_SESSION_ID,
            project: '-FIXTURE-web-user',
            cwd: sandbox.project('web'),
            build: (b) => {
              b.user('FIXTURE user instance session');
              b.assistant({ messageId: 'msg_fixture_web_user', text: 'FIXTURE done' });
              b.turnEnd();
            },
          },
        ],
      });
    },
  });
  const headers = { Cookie: await app.cookie(), Origin: app.baseUrl };
  const api = createApiClient({
    baseUrl: app.baseUrl,
    timeoutMs: WAIT_MS,
    fetchImpl: (input, init) => {
      const sent = new Headers(init?.headers);
      for (const [name, value] of Object.entries(headers)) sent.set(name, value);
      return fetch(input, { ...init, headers: sent });
    },
  });
  await waitFor(
    async () => {
      const page = await api.get('sessions', routes.listSessions.path, routes.listSessions.response);
      return page.items.some((item) => item.id === USER_SESSION_ID);
    },
    { what: 'the session of the user instance', timeoutMs: WAIT_MS, intervalMs: 200 },
  );
  return { app, api, headers };
}

beforeAll(async () => {
  task = await startDemoInstance({ withHooks: true });
  started.push(task);
  user = await startUserWorld();
}, 240_000);

afterAll(async () => {
  try {
    for (const instance of started.splice(0)) await instance.stop();
  } finally {
    await killAllTracked();
  }
}, 120_000);

// ---- asking ---------------------------------------------------------------------------------------------------------------

/** The name the web gives a route; a route the web never calls is tracked under its route id. */
function endpointOf(id: string): EndpointName {
  return ENDPOINT_NAMES.find((name) => ENDPOINT_ROUTE[name] === id) ?? (id as EndpointName);
}

type JsonRoute<T> = Pick<RouteDefinition, 'id' | 'path' | 'params'> & { readonly response: ResponseSchema<T> };

interface Ask {
  readonly params?: Readonly<Record<string, string | number>>;
  readonly query?: Readonly<Record<string, string>>;
  readonly api?: ApiClient;
}

function ask<T>(route: JsonRoute<T>, { params = {}, query, api = task.api }: Ask = {}): Promise<T> {
  const name = endpointOf(route.id);
  return api.get(name, pathFor(name, route, params), route.response, query === undefined ? {} : { query });
}

const demoSession = (letter: DemoLetter): string => task.demo.sessions[letter].sessionId;
const demoSessionIds = (): string[] => Object.values(task.demo.sessions).map((session) => session.sessionId);

function urlOf<S>(spec: Parameters<typeof parseUrlState<S>>[0], text: string): S {
  const parsed = parseUrlState(spec, new URLSearchParams(text));
  expect(parsed.ignored).toEqual([]);
  return parsed.value;
}

async function firstEventId(): Promise<number> {
  const page = await ask(routes.listEvents);
  const id = page.items[0]?.id;
  if (id === undefined) throw new Error('the demo has no event');
  return id;
}

/** The first line of the export, read from the stream; the rest is abandoned (the UI never calls this route). */
async function exportHead(): Promise<{ contentType: string; line: string }> {
  const abort = new AbortController();
  try {
    const response = await fetch(`${task.baseUrl}${routes.export.path}`, { signal: abort.signal });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error('the export has no body');
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('\n')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    return { contentType: response.headers.get('content-type') ?? '', line: text.slice(0, text.indexOf('\n')) };
  } finally {
    abort.abort();
  }
}

/** A route of an agent, asked as the page would ask it (the cookie and the page's Origin): the grant guard refuses it. */
async function refusedToTheBrowser<T>(route: JsonRoute<T>, params: Ask['params'] = {}): Promise<void> {
  await expect(ask(route, { api: user.api, params })).rejects.toMatchObject({
    info: { status: 403, code: 'origin_not_allowed' },
  });
}

// ---- one case per GET route ------------------------------------------------------------------------------------------------

const CASES: Partial<Record<RouteId, () => Promise<void>>> = {
  legacyHealth: async () => {
    await ask(routes.legacyHealth);
  },
  health: async () => {
    await ask(routes.health);
  },
  healthIngest: async () => {
    await ask(routes.healthIngest);
  },
  instance: async () => {
    const info = await ask(routes.instance);
    expect(info.kind).toBe('task');
    expect(Object.values(info.panels)).toEqual(PANEL_KEYS.map(() => true));
  },
  config: async () => {
    await ask(routes.config);
  },
  errors: async () => {
    await ask(routes.errors);
  },
  overview: async () => {
    await ask(routes.overview);
  },
  listSessions: async () => {
    // the filter as the explorer builds it from its address
    const state = urlOf(sessionsSpec(8), 'range=all&sort=tokens&dir=asc&unmatched=1');
    const page = await ask(routes.listSessions, { query: toQuery(toSessionFilter(state)) });
    expect(page.items.map((item) => item.id).sort()).toEqual(demoSessionIds().sort());
  },
  getSession: async () => {
    const detail = await ask(routes.getSession, { params: { sessionId: demoSession('A') } });
    expect(detail.id).toBe(demoSession('A'));
  },
  sessionAgents: async () => {
    const page = await ask(routes.sessionAgents, {
      params: { sessionId: demoSession('F') },
      query: pageQuery({}, null, 200),
    });
    expect(page.items.length).toBeGreaterThan(1);
  },
  sessionTimeline: async () => {
    const page = await ask(routes.sessionTimeline, {
      params: { sessionId: demoSession('F') },
      query: pageQuery({}, null, 100),
    });
    expect(page.items.length).toBeGreaterThan(0);
  },
  sessionToolCalls: async () => {
    const page = await ask(routes.sessionToolCalls, {
      params: { sessionId: demoSession('B') },
      query: pageQuery({}, null, 100),
    });
    expect(page.items).toHaveLength(task.demo.expected.B.toolCalls);
  },
  sessionTransitions: async () => {
    await ask(routes.sessionTransitions, { params: { sessionId: demoSession('C') } });
  },
  sessionUsage: async () => {
    await ask(routes.sessionUsage, { params: { sessionId: demoSession('F') } });
  },
  transcriptWindow: async () => {
    const window = await ask(routes.transcriptWindow, {
      params: { sessionId: demoSession('A') },
      query: { agent: 'main' },
    });
    expect(window.events.length).toBeGreaterThan(0);
  },
  transcriptLocate: async () => {
    await ask(routes.transcriptLocate, { params: { sessionId: demoSession('A') }, query: { agent: 'main', i: '0' } });
  },
  searchTranscript: async () => {
    const found = await ask(routes.searchTranscript, { query: { session: demoSession('A'), q: 'compile' } });
    expect(found.matches.length).toBeGreaterThan(0);
  },
  searchTranscripts: async () => {
    const found = await ask(routes.searchTranscripts, { query: { q: 'compile', range: 'all' } });
    expect(found.matches.length).toBeGreaterThan(0);
  },
  listAgents: async () => {
    await ask(routes.listAgents);
  },
  listEvents: async () => {
    const state = urlOf(activitySpec, 'severity=error&range=all');
    const page = await ask(routes.listEvents, { query: toQuery(toEventFilter(state)) });
    expect(page.items.length).toBeGreaterThan(0);
  },
  getEvent: async () => {
    const eventId = await firstEventId();
    const event = await ask(routes.getEvent, { params: { eventId } });
    expect(event.id).toBe(eventId);
  },
  listToolCalls: async () => {
    await ask(routes.listToolCalls, { query: { session: demoSession('F') } });
  },
  workItemBoard: async () => {
    await ask(routes.workItemBoard);
  },
  getWorkItem: async () => {
    // nothing in the product derives work items into the database yet, so the demo board can be empty: then the route's
    // typed refusal is the answer the web gets
    const workItemId = (await ask(routes.workItemBoard)).items[0]?.id;
    if (workItemId === undefined) {
      await expect(ask(routes.getWorkItem, { params: { workItemId: 1 } })).rejects.toMatchObject({
        info: { status: 404, code: 'work_item_not_found' },
      });
      return;
    }
    expect((await ask(routes.getWorkItem, { params: { workItemId } })).id).toBe(workItemId);
  },
  analyticsUsage: async () => {
    const state = urlOf(analyticsSpec, 'by=task&range=all');
    await ask(routes.analyticsUsage, { query: toQuery(toAnalyticsUsageFilter(state)) });
  },
  analyticsSeries: async () => {
    const state = urlOf(analyticsSpec, 'bucket=hour&range=24h');
    await ask(routes.analyticsSeries, { query: toQuery(toAnalyticsSeriesFilter(state)) });
  },
  analyticsTools: async () => {
    const state = urlOf(analyticsSpec, 'range=all');
    const report = await ask(routes.analyticsTools, { query: toQuery(toAnalyticsToolsFilter(state)) });
    expect(report.items.length).toBeGreaterThan(0);
  },
  listAlerts: async () => {
    await ask(routes.listAlerts);
  },
  alertRules: async () => {
    await ask(routes.alertRules);
  },
  panel: async () => {
    for (const key of PANEL_KEYS) {
      const name = panelEndpoint(key);
      const answer = await task.api.get(name, pathFor(name, routes.panel, { key }), routes.panel.response);
      expect(answer.key).toBe<PanelKey>(key);
    }
  },
  export: async () => {
    const head = await exportHead();
    expect(head.contentType).toContain('application/x-ndjson');
    ExportLineSchemas.header.parse(JSON.parse(head.line));
  },
  ingestProbe: async () => {
    // the real hook handler commits a synthetic probe, as `hooks verify` does
    const { repo, projectDir } = task.demo;
    const base = { sessionId: PROBE_ID, cwd: repo, transcriptPath: join(projectDir, `${PROBE_ID}.jsonl`) };
    const payload = hookPayload('Notification', base, { notification_type: PROBE_NOTIFICATION_TYPE });
    const run = await runHookHandler(payload, {
      mcsHome: join(task.env['MCS_HOME'] ?? ''),
      direct: true,
      env: {
        CLAUDE_CONFIG_DIR: task.demo.claudeHome,
        HOME: task.env['HOME'] ?? '',
        USERPROFILE: task.env['USERPROFILE'] ?? '',
      },
    });
    expect(run.code).toBe(0);
    const probe = await waitFor(
      () => ask(routes.ingestProbe, { params: { probeSessionId: PROBE_ID } }).catch(() => null),
      { what: 'the committed probe', timeoutMs: WAIT_MS, intervalMs: 200 },
    );
    expect(Date.parse(probe.committedAt)).toBeGreaterThanOrEqual(Date.parse(probe.receivedAt));
  },
  stream: async () => {
    const source = createNodeEventSource(`${task.baseUrl}${routes.stream.path}`);
    try {
      const hello = await waitFor(() => source.frames.find((frame) => frame.event === 'hello'), {
        what: 'the hello frame',
        timeoutMs: WAIT_MS,
      });
      StreamHelloSchema.parse(JSON.parse(hello.data));
    } finally {
      source.close();
    }
  },
  explainCompletion: async () => {
    await ask(routes.explainCompletion, { query: { session: demoSession('A') } });
  },

  // ---- the user instance: routes behind the session cookie
  authSession: async () => {
    const session = await ask(routes.authSession, { api: user.api });
    expect(session.authenticated).toBe(true);
  },
  listFolders: async () => {
    const listed = await ask(routes.listFolders, { api: user.api });
    expect(listed.folders.length).toBeGreaterThan(0);
  },
  sessionResume: async () => {
    await ask(routes.sessionResume, { api: user.api, params: { sessionId: USER_SESSION_ID } });
  },
  terminalState: async () => {
    await ask(routes.terminalState, { api: user.api });
  },
  terminalRestorable: async () => {
    await ask(routes.terminalRestorable, { api: user.api });
  },
  terminalEvents: async () => {
    const hellos: string[] = [];
    const client = createEventsClient({
      url: `${user.app.baseUrl}${routes.terminalEvents.path}`,
      locks: null,
      visibility: null,
      windowTarget: null,
      esFactory: (url) => createNodeEventSource(url, user.headers),
      onHello: (hello) => hellos.push(hello.instanceId),
      onSessions: () => undefined,
    });
    try {
      client.start();
      await waitFor(() => hellos.length > 0 && client.snapshot().version !== null, {
        what: 'the hello and the first session list',
        timeoutMs: WAIT_MS,
      });
      expect(client.snapshot().counters.invalid).toBe(0);
    } finally {
      client.stop();
    }
  },
  controlState: async () => {
    const view = await ask(routes.controlState, { api: user.api });
    expect(view.mode).toBe('off');
  },
  controlAudit: async () => {
    await ask(routes.controlAudit, { api: user.api });
  },
  // the routes of an agent: a browser holds no bearer and its request is refused; their answers are the control suites' job
  controlWhoami: () => refusedToTheBrowser(routes.controlWhoami),
  controlSessions: () => refusedToTheBrowser(routes.controlSessions),
  controlWait: () => refusedToTheBrowser(routes.controlWait, { name: 'caw-fixture' }),
  controlResult: () => refusedToTheBrowser(routes.controlResult, { name: 'caw-fixture' }),
  terminalSocket: async () => {
    // a plain GET of the WebSocket route: the refusal the registry declares; the socket itself is the terminal suites' job
    const name = endpointOf(routes.terminalSocket.id);
    const path = pathFor(name, routes.terminalSocket, { name: 'caw-fixture' });
    await expect(user.api.get(name, path, { safeParse: () => ({ success: true, data: null }) })).rejects.toMatchObject({
      info: { status: 426, code: 'upgrade_required' },
    });
  },
};

const GET_ROUTE_IDS: readonly RouteId[] = Object.values(routes)
  .filter((route) => route.method === 'GET')
  .map((route) => route.id);

describe('every GET route of the registry, through the web API client', { timeout: 90_000 }, () => {
  it('has a cross-stack case for every GET route, and none for anything else', () => {
    expect(Object.keys(CASES).sort()).toEqual([...GET_ROUTE_IDS].sort());
  });

  it.each(GET_ROUTE_IDS)('%s', async (id) => {
    const run = CASES[id];
    if (run === undefined) throw new Error(`no cross-stack case for the route ${id}`);
    await run();
  });
});

// ---- pages, cursors and ids ---------------------------------------------------------------------------------------------

interface Page {
  readonly items: readonly { readonly id: string | number }[];
  readonly nextCursor: string | null;
  readonly asOfSeq: number;
}

async function walk(
  read: (cursor: string | null) => Promise<Page>,
  afterFirst: () => Promise<void> = () => Promise.resolve(),
): Promise<{ ids: (string | number)[]; asOf: number[] }> {
  const ids: (string | number)[] = [];
  const asOf: number[] = [];
  let cursor: string | null = null;
  do {
    const page = await read(cursor);
    ids.push(...page.items.map((item) => item.id));
    asOf.push(page.asOfSeq);
    cursor = page.nextCursor;
    if (asOf.length === 1) await afterFirst();
    expect(asOf.length).toBeLessThan(200);
  } while (cursor !== null);
  return { ids, asOf };
}

const ascending = (values: readonly number[]): number[] => [...values].sort((a, b) => a - b);

describe('pages, cursors and ids', { timeout: 90_000 }, () => {
  it('walks the session list to the end with no duplicate id', async () => {
    const query = toQuery(toSessionFilter(urlOf(sessionsSpec(8), 'range=all')));
    const { ids, asOf } = await walk((cursor) => ask(routes.listSessions, { query: pageQuery(query, cursor, 3) }));
    expect(asOf.length).toBeGreaterThan(2);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(demoSessionIds().length);
    expect(asOf).toEqual(ascending(asOf));
  });

  it('walks the events while the instance writes: no duplicate, asOfSeq never goes back', async () => {
    const before = await firstEventId();
    const append = async (): Promise<void> => {
      const builder = new TranscriptBuilder({
        sessionId: demoSession('D'),
        cwd: task.demo.repo,
        startMs: Date.now() - 5_000,
        uuidSeed: 'fixture-web-walk',
      });
      builder.user('FIXTURE one more question while the list is read');
      builder.assistant({ messageId: 'msg_fixture_web_walk', text: 'FIXTURE answer' });
      builder.turnEnd();
      builder.appendTo(task.demo.sessions.D.transcriptPath, 0);
      await waitFor(async () => (await firstEventId()) > before, {
        what: 'the appended turn in the event list',
        timeoutMs: WAIT_MS,
        intervalMs: 100,
      });
    };
    const { ids, asOf } = await walk((cursor) => ask(routes.listEvents, { query: pageQuery({}, cursor, 200) }), append);
    expect(asOf.length).toBeGreaterThan(2);
    expect(new Set(ids).size).toBe(ids.length);
    expect(asOf).toEqual(ascending(asOf));
    expect(asOf.at(-1)).toBeGreaterThan(asOf[0] ?? Number.POSITIVE_INFINITY);
  });

  it('answers 400 cursor_invalid to an altered cursor', async () => {
    const page = await ask(routes.listSessions, { query: { limit: '1' } });
    const altered = (page.nextCursor ?? '').slice(0, -4);
    expect(altered).not.toBe('');
    await expect(ask(routes.listSessions, { query: { limit: '1', cursor: altered } })).rejects.toMatchObject({
      info: { status: 400, code: 'cursor_invalid' },
    });
  });

  it('restarts the infinite list of the explorer at its first page when its cursor is refused', async () => {
    const { instanceId } = await ask(routes.instance);
    const first = await ask(routes.listSessions, { query: { limit: '1' } });
    const altered = (first.nextCursor ?? '').slice(0, -4);
    let resets = 0;
    const hook = await renderHook(() => useSessions({}, { onCursorReset: () => (resets += 1) }), {
      api: task.api,
      iid: instanceId,
    });
    try {
      const loaded = await waitFor(() => (hook.current()?.query.isSuccess === true ? hook.current() : undefined), {
        what: 'the first page of the explorer',
        timeoutMs: WAIT_MS,
      });
      // the list changed under the cursor of the loaded page
      hook.client.setQueriesData({ queryKey: ['mcs', instanceId, 'sessions'] }, (data: unknown) => {
        const cached = data as { pages: { nextCursor: string | null }[]; pageParams: unknown[] };
        return { ...cached, pages: cached.pages.map((page) => ({ ...page, nextCursor: altered })) };
      });
      await waitFor(() => hook.current()?.query.hasNextPage === true, { what: 'a next page to ask for' });
      await loaded.query.fetchNextPage();
      await waitFor(() => resets === 1 && hook.current()?.query.data?.pages.length === 1, {
        what: 'the restart at the first page',
        timeoutMs: WAIT_MS,
      });
      expect(hook.current()?.query.data?.pageParams).toEqual([null]);
      expect(hook.current()?.query.error).toBeNull();
      expect(hook.current()?.items.length).toBe(demoSessionIds().length);
    } finally {
      hook.unmount();
    }
  });

  it('answers 404 session_not_found to the session id of another instance', async () => {
    await expect(ask(routes.getSession, { params: { sessionId: USER_SESSION_ID } })).rejects.toMatchObject({
      info: { status: 404, code: 'session_not_found' },
    });
  });
});
