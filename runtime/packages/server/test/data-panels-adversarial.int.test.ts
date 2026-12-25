// The security probes of the data panels against a running user instance (CAW-141): the built CLI and server, a synthetic Claude
// home with canary strings at known places, and real HTTP. It classifies every open GET route by the data class of what it can
// answer and proves the classes against the canaries. Each `AUD-nn` is a row of docs/design/data-panels-security-audit.md.
// Every string here is invented test data.
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { PANEL_KEYS, layoutRoutes, queryString, routes, toQuery, type RouteId } from '@mcs/shared';
import {
  DATA_SOURCES,
  DATA_SOURCE_IDS,
  DEFAULT_LAYOUT,
  dataQuerySchema,
  formatLayout,
  type DataSourceId,
  type LayoutDocument,
  type LayoutGetResponse,
  type LayoutOp,
  type PanelInstance,
  type QueryRule,
} from '@mcs/shared/layout';
import {
  CANARY,
  TranscriptBuilder,
  buildClaudeHome,
  createUserSandbox,
  readSse,
  waitFor,
  type UserInstance,
  type UserSandbox,
} from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// ---- what is planted -------------------------------------------------------------------------------------------------

const SESSION = '5ec0da7a-0000-4000-8000-000000000001';

/** Metadata that may carry prompt text or paths (D2): the first prompt labels the session, a tool input is summarized. */
const LABELS = {
  prompt: CANARY.prompt,
  folder: 'FIXTURE-CANARY-FOLDER-2c91',
  command: 'FIXTURE-CANARY-COMMAND-7d40',
} as const;
/** Transcript text (D3): no open route may answer it. */
const BODIES = {
  reply: 'FIXTURE-CANARY-REPLY-e15a',
  thinking: CANARY.thinking,
  toolResult: CANARY.toolResult,
} as const;

/** The folder name Claude Code gives a project: every character that is not a letter or a digit becomes a dash. */
const projectDirName = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-');

function session(b: TranscriptBuilder): void {
  b.user(LABELS.prompt);
  b.raw({
    type: 'assistant',
    sessionId: SESSION,
    timestamp: new Date(Date.now() - 500_000).toISOString(),
    uuid: '5ec0da7a-0000-4000-8000-0000000000aa',
    message: {
      id: 'msg_data_audit_thinking',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-5',
      content: [{ type: 'thinking', thinking: BODIES.thinking, signature: BODIES.thinking }],
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  const run = b.toolUse('Bash', { command: `echo ${LABELS.command}` });
  b.toolResult(run, { content: BODIES.toolResult, isError: true });
  b.assistant({ messageId: 'msg_data_audit_reply', text: BODIES.reply, stop: 'end_turn' });
  b.turnEnd();
}

/** The session with a subagent whose description is prompt text too; answers the path of the session file. */
function transcript(claudeHome: string, cwd: string): string {
  const nowMs = Date.now();
  const home = buildClaudeHome(claudeHome, {
    nowMs,
    sessions: [
      {
        id: SESSION,
        project: projectDirName(cwd),
        cwd,
        build: session,
        mtimeAgeMs: 60_000,
        subagents: [
          {
            agentId: 'agentfixture0001',
            meta: { agentType: 'general-purpose', description: LABELS.prompt },
            build: (b) => {
              b.user(LABELS.prompt);
              b.assistant({ messageId: 'msg_data_audit_sub', text: BODIES.reply, stop: 'end_turn' });
              b.turnEnd();
            },
          },
        ],
      },
    ],
  });
  return home.sessionPath(SESSION);
}

// ---- the classification ----------------------------------------------------------------------------------------------

/**
 * Every open GET route with the data class of the most sensitive thing it can answer, under any query it accepts. D1: counts,
 * states, tokens, times, health, fixed words. D2: labels, titles, summaries, folders, error texts: may carry prompt text and
 * paths. D3 transcript text, D4 terminal bytes and D5 writes may not be open. A new open GET route fails AUD-60 until it has
 * a row here and a probe in `PROBES`.
 */
const OPEN_GET_CLASSES: Readonly<Partial<Record<RouteId, 'D1' | 'D2'>>> = {
  legacyHealth: 'D2',
  health: 'D2',
  healthIngest: 'D2',
  instance: 'D2',
  config: 'D2',
  errors: 'D2',
  overview: 'D2',
  listSessions: 'D2',
  getSession: 'D2',
  sessionAgents: 'D2',
  sessionTransitions: 'D2',
  sessionUsage: 'D1',
  listAgents: 'D2',
  listEvents: 'D2',
  workItemBoard: 'D2',
  getWorkItem: 'D2',
  analyticsUsage: 'D2',
  analyticsSeries: 'D1',
  analyticsTools: 'D1',
  listAlerts: 'D1',
  alertRules: 'D1',
  panel: 'D2',
  ingestProbe: 'D1',
  stream: 'D2',
  authSession: 'D1',
  explainCompletion: 'D2',
};

/** The reviewed allow-list of the data panel sources (ADR 0131): the route of each source. */
const SOURCE_ROUTES: Readonly<Record<DataSourceId, RouteId>> = {
  sessions: 'listSessions',
  agents: 'listAgents',
  events: 'listEvents',
  'work-items': 'workItemBoard',
  usage: 'analyticsUsage',
  'usage-series': 'analyticsSeries',
  tools: 'analyticsTools',
  overview: 'overview',
  health: 'health',
  alerts: 'listAlerts',
};

/** The requests of each open GET route, the widest queries first; the stream is read on its own. */
const PROBES: Readonly<Partial<Record<RouteId, readonly string[]>>> = {
  legacyHealth: ['/api/health'],
  health: ['/api/v3/health'],
  healthIngest: ['/api/v3/health/ingest'],
  instance: ['/api/v3/instance'],
  config: ['/api/v3/config'],
  errors: ['/api/v3/errors?limit=200'],
  overview: ['/api/v3/overview?range=all'],
  listSessions: ['/api/v3/sessions?range=all&includeTotal=1'],
  getSession: [`/api/v3/sessions/${SESSION}`],
  sessionAgents: [`/api/v3/sessions/${SESSION}/agents`],
  sessionTransitions: [`/api/v3/sessions/${SESSION}/transitions`],
  sessionUsage: [`/api/v3/sessions/${SESSION}/usage`],
  listAgents: ['/api/v3/agents?range=all'],
  listEvents: ['/api/v3/events?range=all&limit=200'],
  workItemBoard: ['/api/v3/work-items'],
  getWorkItem: ['/api/v3/work-items/1'],
  analyticsUsage: [
    '/api/v3/analytics/usage?range=all&groupBy=session&includeCost=1',
    '/api/v3/analytics/usage?range=all&groupBy=project',
    '/api/v3/analytics/usage?range=all&groupBy=model',
  ],
  analyticsSeries: [
    '/api/v3/analytics/series?range=all&bucket=hour',
    '/api/v3/analytics/series?range=all&groupBy=model',
    `/api/v3/analytics/series?session=${SESSION}`,
  ],
  analyticsTools: [
    '/api/v3/analytics/tools?range=all',
    '/api/v3/analytics/tools?range=all&groupBy=mcpServer',
    `/api/v3/analytics/tools?session=${SESSION}`,
  ],
  listAlerts: ['/api/v3/alerts?status=open,resolved'],
  alertRules: ['/api/v3/alerts/rules'],
  panel: PANEL_KEYS.map((key) => `/api/v3/panels/${key}`),
  ingestProbe: ['/api/v3/ingest/probes/mcs-probe-0123456789ab'],
  authSession: ['/api/v3/auth/session'],
  explainCompletion: [`/api/v3/completion?session=${SESSION}`],
};

const found = (text: string, canaries: Readonly<Record<string, string>>): string[] =>
  Object.entries(canaries)
    .filter(([, canary]) => text.includes(canary))
    .map(([name]) => name);

// ---- the instance ----------------------------------------------------------------------------------------------------

let sandbox: UserSandbox;
let app: UserInstance;
let transcriptFile = '';

beforeAll(async () => {
  sandbox = await createUserSandbox({ purpose: 'data-audit' });
  // the folder of the session carries a canary of its own, as a real project path would
  const cwd = sandbox.project(LABELS.folder.slice('FIXTURE-'.length));
  transcriptFile = transcript(sandbox.paths.claudeHome, cwd);
  app = await sandbox.start();
  await waitFor(
    async () => {
      const reply = await app.api().get('/api/v3/events?range=all&limit=200');
      return reply.body.includes(LABELS.command);
    },
    { what: 'the planted session in the events', timeoutMs: 120_000, intervalMs: 500 },
  );
}, 300_000);

afterAll(async () => {
  await sandbox.destroy();
}, 180_000);

const get = async (url: string): Promise<{ status: number; body: string; json: unknown }> => app.api().get(url);

// ---- the classification ----------------------------------------------------------------------------------------------

describe('AUD: every open GET route has a data class', () => {
  it('AUD-60 classifies each open GET route, and each data source is one of them', () => {
    const open = Object.values(routes)
      .filter((route) => route.method === 'GET' && route.access === 'open')
      .map((route) => route.id);
    expect(Object.keys(OPEN_GET_CLASSES).sort()).toEqual([...open].sort());
    expect([...Object.keys(PROBES), 'stream'].sort()).toEqual([...open].sort());
    // no layout route is open: the reader ones need the cookie or the control token
    expect(Object.values(layoutRoutes).filter((route) => route.access === 'open')).toEqual([]);
    for (const id of DATA_SOURCE_IDS) {
      const source = DATA_SOURCES[id];
      expect(source.routeId, id).toBe(SOURCE_ROUTES[id]);
      expect(open, id).toContain(source.routeId);
      expect(['D1', 'D2'], id).toContain(source.dataClass);
      // a source may be narrower than its route, never the other way round
      if (OPEN_GET_CLASSES[source.routeId] === 'D1') expect(source.dataClass, id).toBe('D1');
    }
  });

  it('AUD-61 answers no transcript text on an open route, and no prompt text or path on a D1 one', async () => {
    const carried = new Set<string>();
    for (const [id, urls] of Object.entries(PROBES)) {
      for (const url of urls) {
        const reply = await get(url);
        expect(reply.status, url).toBeLessThan(500);
        expect(found(reply.body, BODIES), `${url} answers transcript text`).toEqual([]);
        const labels = found(reply.body, LABELS);
        if (OPEN_GET_CLASSES[id as RouteId] === 'D1') expect(labels, `${url} is classified D1`).toEqual([]);
        for (const name of labels) carried.add(`${id} ${name}`);
      }
    }
    const [frames] = await Promise.all([
      readSse(app.port, '/api/v3/stream?since=0', { maxEvents: 200, timeoutMs: 8000 }),
      // a turn added while the stream is open, so that there is a change to send
      Promise.resolve().then(() => {
        const more = new TranscriptBuilder({
          sessionId: SESSION,
          cwd: sandbox.paths.projects,
          startMs: Date.now(),
          uuidSeed: 'more',
        });
        const run = more.toolUse('Bash', { command: `echo ${LABELS.command}` });
        more.toolResult(run, { content: BODIES.toolResult });
        more.assistant({ messageId: 'msg_data_audit_more', text: BODIES.reply, stop: 'end_turn' });
        more.appendTo(transcriptFile, 0);
      }),
    ]);
    expect(frames.length).toBeGreaterThan(0);
    expect(found(JSON.stringify(frames), BODIES), 'the stream answers transcript text').toEqual([]);
    // the probe is not blind: the labels are there where metadata may carry them
    expect([...carried]).toContain('listSessions prompt');
    expect([...carried]).toContain('listEvents command');
    expect([...carried]).toContain('analyticsUsage prompt');
  }, 60_000);
});

// ---- the sources ------------------------------------------------------------------------------------------------------

/** One value of every kind a rule takes: every name of a closed list, both ends of a number. */
function samplesOf(rule: QueryRule): unknown[] {
  switch (rule.type) {
    case 'enum':
      return [...rule.values];
    case 'list':
      return [...rule.values, rule.values.slice(0, rule.max)];
    case 'int':
      return [rule.min, rule.max];
    case 'flag':
      return [true];
    case 'text':
      return [LABELS.prompt.slice(0, rule.max)];
    case 'ids':
      return [['claude-sonnet-5-5']];
  }
}

const member = (value: unknown, dotted: string): unknown =>
  dotted.split('.').reduce<unknown>((at, part) => {
    if (typeof at !== 'object' || at === null || !Object.hasOwn(at, part)) return undefined;
    return Reflect.get(at, part);
  }, value);

/** Everything a panel of the source could draw of an answer: the readable fields of its rows and of the response. */
function drawable(id: DataSourceId, body: unknown): string {
  const { collection, rootFields } = DATA_SOURCES[id];
  const rows = collection === null ? [] : member(body, collection.path);
  const cells = (Array.isArray(rows) ? rows : []).flatMap((row: unknown) =>
    (collection?.fields ?? []).map((field) => member(row, field.path)),
  );
  return JSON.stringify([...cells, ...rootFields.map((field) => member(body, field.path))]);
}

describe('AUD: what a source lets a panel draw', () => {
  it('AUD-62 answers every query a config can send, and a D1 source draws no prompt text or path', async () => {
    const carried = new Set<DataSourceId>();
    for (const id of DATA_SOURCE_IDS) {
      const { routeId, dataClass, query } = DATA_SOURCES[id];
      const queries = [
        {},
        ...Object.entries(query).flatMap(([key, rule]) => samplesOf(rule).map((v) => ({ [key]: v }))),
      ];
      for (const asked of queries) {
        // exactly what the page sends: through the strict schema of the source
        const parsed = dataQuerySchema(id).parse(asked);
        const text = queryString(toQuery(parsed));
        const url = `${routes[routeId].path}${text === '' ? '' : `?${text}`}`;
        const reply = await get(url);
        expect(reply.status, url).toBe(200);
        const cells = drawable(id, reply.json);
        expect(found(cells, BODIES), url).toEqual([]);
        if (dataClass === 'D1') expect(found(cells, LABELS), url).toEqual([]);
        else if (found(cells, LABELS).length > 0) carried.add(id);
      }
    }
    // the label of an agent is its type here, so the probe does not ask for one from `agents`
    expect([...carried]).toEqual(expect.arrayContaining(['sessions', 'events']));
    // why `usage` pins its grouping: the same route answers labels when a session is the row
    const grouped = await get('/api/v3/analytics/usage?range=all&groupBy=session');
    expect(found(drawable('usage', grouped.json), LABELS)).toContain('prompt');
  }, 120_000);
});

// ---- what a config may not do -------------------------------------------------------------------------------------------

const columns = (extra: Record<string, unknown>): Record<string, unknown> => ({
  source: 'sessions',
  view: { kind: 'table', columns: [{ field: 'label', render: 'text', title: 'Session' }] },
  ...extra,
});

const OFF_LIST: readonly (readonly [string, Record<string, unknown>])[] = [
  ['transcript-source', columns({ source: 'transcript' })],
  ['reader-route-source', columns({ source: 'getEvent' })],
  ['session-key', columns({ query: { session: SESSION } })],
  ['cursor-key', columns({ query: { cursor: 'FIXTURE' } })],
  ['from-key', columns({ query: { from: '2026-01-01T00:00:00.000Z' } })],
  ['group-by-session', columns({ source: 'usage', query: { groupBy: 'session' } })],
  ['excluded-field', columns({ view: { kind: 'list', primary: { field: 'projectId', render: 'text' } } })],
];

/** The default layout with one data panel under the project list. */
function layoutWith(config: Record<string, unknown>, id = 'default'): LayoutDocument {
  const doc = structuredClone(DEFAULT_LAYOUT);
  doc.panels['figures'] = { use: 'caw.data', config: config as PanelInstance['config'] };
  const [list] = doc.root.type === 'split' ? doc.root.children : [];
  if (list !== undefined) {
    list.node = {
      type: 'split',
      dir: 'column',
      children: [
        { size: { weight: 1 }, node: list.node },
        { size: { weight: 1 }, node: { type: 'panel', id: 'figures' } },
      ],
    };
  }
  return { ...doc, id };
}

const signed = async () => app.api(await app.cookie());

const layout = async (): Promise<LayoutGetResponse> =>
  (await (await signed()).get('/api/v3/layout')).json as LayoutGetResponse;

const codeOf = (json: unknown): unknown => member(json, 'error.code');

describe('AUD: a config that reaches past the allow-list', () => {
  it('AUD-63 is refused by validate and by propose, and stages nothing', async () => {
    for (const [name, config] of OFF_LIST) {
      const file = path.join(app.root, `${name}.json`);
      writeFileSync(file, formatLayout(layoutWith(config)));
      const validated = await app.runCli(['layout', 'validate', file, '--json']);
      expect(validated.code, `validate ${name}`).toBe(1);
      expect(validated.stdout, `validate ${name}`).toContain('"valid": false');
      const proposed = await app.runCli(['layout', 'propose', '--doc', file, '--request', 'FIXTURE', '--json']);
      expect(proposed.code, `propose ${name}`).not.toBe(0);
    }
    const reply = await (await signed()).get('/api/v3/layout/proposals');
    expect(member(reply.json, 'proposals')).toEqual([]);
  }, 180_000);

  it('AUD-64 is refused from a browser, and a hand edit of the layout file only becomes a proposal', async () => {
    const api = await signed();
    expect((await api.post('/api/v3/layout/settings', { enabled: true })).status).toBe(200);
    const usage = {
      source: 'usage',
      query: { groupBy: 'model' },
      view: { kind: 'table', columns: [{ field: 'key', render: 'text', title: 'Model' }] },
    };
    const add = (config: Record<string, unknown>): LayoutOp => ({
      op: 'add',
      use: 'caw.data',
      id: 'figures',
      side: 'bottom',
      config: config as PanelInstance['config'],
    });
    for (const [name, config] of OFF_LIST) {
      const { hash } = await layout();
      const reply = await api.post('/api/v3/layout/ops', { baseHash: hash, ops: [add(config)] });
      expect(codeOf(reply.json), name).toBe('layout_invalid');
    }
    const { hash } = await layout();
    expect((await api.post('/api/v3/layout/ops', { baseHash: hash, ops: [add(usage)] })).status).toBe(200);
    const applied = await layout();

    const store = path.join(app.paths.instanceDir, 'customize', 'layouts');
    const edit = (config: Record<string, unknown>): void => {
      const doc = structuredClone(applied.document);
      doc.panels['figures'] = { use: 'caw.data', config: config as PanelInstance['config'] };
      writeFileSync(path.join(store, 'default.json'), formatLayout(doc));
    };
    const pending = async (withCandidate: boolean): Promise<string> => {
      let pid = '';
      await waitFor(
        async () => {
          const { pending: waiting } = await layout();
          pid = waiting?.id ?? '';
          return waiting?.source === 'disk' && (waiting.candidateHash !== null) === withCandidate;
        },
        { what: 'the disk proposal', timeoutMs: 60_000, intervalMs: 250 },
      );
      return pid;
    };

    edit(columns({ query: { session: SESSION } }));
    await pending(false);
    expect((await layout()).hash).toBe(applied.hash);

    edit(columns({ source: 'events', view: { kind: 'list', primary: { field: 'summary', render: 'text' } } }));
    const pid = await pending(true);
    const served = await layout();
    expect(served.hash).toBe(applied.hash);
    expect(served.document.panels['figures']?.config['source']).toBe('usage');
    const proposal = (await (await signed()).get(`/api/v3/layout/proposals/${pid}`)).json;
    expect(member(proposal, 'proposal.changes')).toContainEqual({ kind: 'configured', panel: 'figures' });

    // a layout file that widens past the list cannot be switched to either
    writeFileSync(
      path.join(store, 'widened.json'),
      formatLayout(layoutWith(columns({ query: { to: 'x' } }), 'widened')),
    );
    const switched = await api.post('/api/v3/layout/switch', { id: 'widened' });
    expect(codeOf(switched.json)).toBe('layout_invalid');
    expect((await layout()).hash).toBe(applied.hash);
  }, 180_000);
});
