// The security probes of the layout routes (CAW-130) through `createApp`: the real access service and guards, a running
// customization store over a temp folder, a fake terminal host that counts what is done to it, and a real HTTP server on a
// port of the testkit. Each `AUD-nn` is a row of docs/design/layout-security-audit.md; the tier probes that the route tests
// already hold (payload limits, a real grant of agent control, a task instance) are named there. All data here is invented.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';

import {
  buildInstanceContext,
  createAccessService,
  defaultSkillDir,
  initWorkspace,
  type InstanceContext,
  type Logger,
} from '@mcs/engine';
import { layoutHashOf, openCustomizeStore, type CustomizeStore } from '@mcs/engine/customize';
import {
  ErrorEnvelopeSchema,
  RUNTIME_VERSION,
  buildPath,
  layoutRoutes,
  routes,
  type LayoutRouteId,
  type RouteAccess,
} from '@mcs/shared';
import {
  BUILTIN_PANELS,
  DEFAULT_LAYOUT,
  catalogueFromDefinitions,
  normalizeLayout,
  type LayoutDocument,
  type LayoutGetResponse,
  type LayoutOp,
  type Proposal,
} from '@mcs/shared/layout';
import { allocatePort, assertPortClosed, FakeClock, httpRequest, useTempDirs } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { createApp, createHttpServer } from '../src/app.ts';
import { createAccessVerifier } from '../src/http/access-guard.ts';
import { createAuthRoutes } from '../src/routes/auth.ts';
import { createLayoutRoutes, type LiveSessionNames } from '../src/routes/layout.ts';
import { createTerminalRoutes } from '../src/routes/terminal.ts';
import { mintAndExchange, pageOrigin, writeHeaders } from './terminal/helpers/auth.ts';
import { FakeTerminalPorts } from './terminal/helpers/fake-terminal.ts';

type HttpReply = Awaited<ReturnType<typeof httpRequest>>;

const makeTemp = useTempDirs();
const NOW = Date.UTC(2026, 9, 11, 14, 5, 7);
const CONTROL_TOKEN = 'cd'.repeat(32);
const SESSION_NAME = 'canary-session-name';
const REQUEST_TEXT = 'CANARY-request-text';
const catalogue = catalogueFromDefinitions(BUILTIN_PANELS);
const LAYOUT_IDS = Object.keys(layoutRoutes) as LayoutRouteId[];
const PARAMS = { pid: 'p-00000000', slot: 'a' };

/**
 * Who may call each route and the most sensitive data class it carries (design of the permission model): D1 counts and
 * states, D2 titles, request text and session names, D5 a write. A route that is added without a row here fails.
 */
const TIERS: Readonly<Record<LayoutRouteId, readonly [RouteAccess, 'D1' | 'D2' | 'D5']>> = {
  layoutGet: ['reader', 'D2'],
  layoutList: ['reader', 'D2'],
  layoutProposals: ['reader', 'D2'],
  layoutProposalGet: ['reader', 'D2'],
  layoutReportGet: ['reader', 'D1'],
  layoutSlots: ['session', 'D2'],
  layoutProposalApply: ['session', 'D5'],
  layoutProposalReject: ['session', 'D5'],
  layoutOps: ['session', 'D5'],
  layoutSwitch: ['session', 'D5'],
  layoutUndo: ['session', 'D5'],
  layoutReset: ['session', 'D5'],
  layoutSlotBind: ['session', 'D5'],
  layoutSlotClear: ['session', 'D5'],
  layoutReportPost: ['session', 'D5'],
  layoutSettings: ['session', 'D5'],
};

const running: { server: Server; ctx: InstanceContext; port: number; store: CustomizeStore }[] = [];
afterEach(async () => {
  for (const { server, ctx, port, store } of running.splice(0)) {
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => {
        resolve();
      });
    });
    await store.stop(0);
    ctx.db.close();
    await assertPortClosed(port);
  }
});

const urlOf = (id: LayoutRouteId, params: Readonly<Record<string, string>> = PARAMS): string => {
  const route = layoutRoutes[id];
  const names = route.params === null ? [] : Object.keys(route.params.shape);
  return buildPath(route, Object.fromEntries(Object.entries(params).filter(([name]) => names.includes(name))));
};

async function start() {
  const clock = new FakeClock(NOW);
  const said: unknown[] = [];
  const note = (...args: unknown[]): void => void said.push(args);
  const logger: Logger = {
    debug: note,
    info: note,
    warn: note,
    error: note,
    stats: { droppedFields: 0, rotations: 0, rotateFailures: 0, writeFailures: 0 },
    close: () => Promise.resolve(),
  };
  const root = makeTemp('layout-audit').path;
  const skill = path.join(root, 'skill');
  const runtimeDir = path.join(skill, 'runtime');
  mkdirSync(path.join(skill, 'config'), { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });
  copyFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), path.join(skill, 'config', 'defaults.json'));
  writeFileSync(path.join(runtimeDir, 'defaults.json'), '{"schema_version": 1}\n');
  const repo = path.join(root, 'repo');
  mkdirSync(repo);
  const { ws } = await initWorkspace({ repo, name: 'Audit', slug: 'audit', clock });
  const ctx = await buildInstanceContext({
    instanceDir: ws.dir,
    env: { CAW_HOME: path.join(root, 'mcs-home'), CLAUDE_CONFIG_DIR: path.join(root, 'claude-home') },
    cli: {},
    skillDir: skill,
    runtimeDir,
    build: { runtimeVersion: RUNTIME_VERSION, codeStamp: 'abcdef0123' },
    clock,
    logger,
  });
  const store = openCustomizeStore({
    ws,
    clock,
    catalogue: () => catalogue,
    logger,
    errors: ctx.errors,
    hint: false,
    pollMs: 3_600_000,
  });
  await store.start();

  const port = await allocatePort();
  const access = createAccessService({ clock, controlToken: CONTROL_TOKEN });
  const ports = new FakeTerminalPorts();
  const session = ports.addSession({ name: SESSION_NAME });
  const sessions: LiveSessionNames = {
    names: () => ports.sessions.list().map((one) => one.name),
    onChange: (listener) => ports.sessions.subscribe(listener),
  };
  const app = createApp({
    ctx,
    port: () => port,
    nudge: () => undefined,
    task: null,
    access: createAccessVerifier(access, ctx.instanceId),
    extraModules: [
      createAuthRoutes({ access, instanceId: ctx.instanceId }),
      createTerminalRoutes({ ports, epoch: ctx.db.epoch, now: () => ctx.clock.now() }),
      createLayoutRoutes({ store, sessions }),
    ],
  });
  const server = createHttpServer(app, ctx.config.runtime.server.requestTimeoutMs);
  await new Promise<void>((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve();
    });
  });
  running.push({ server, ctx, port, store });
  const cookie = await mintAndExchange(port, access);
  const origin = pageOrigin(port);

  /** A request of the page. */
  const send = (
    method: string,
    url: string,
    raw?: string,
    headers?: Record<string, string>,
    host?: string,
  ): Promise<HttpReply> => {
    const post = method !== 'GET' && method !== 'HEAD';
    return httpRequest(port, url, {
      method,
      ...(host === undefined ? {} : { host }),
      headers: headers ?? (post ? writeHeaders(cookie) : { Cookie: cookie }),
      ...(post ? { origin, body: raw ?? '{}' } : {}),
      timeoutMs: 30_000,
    });
  };
  const call = (id: LayoutRouteId, body?: unknown, params?: Record<string, string>): Promise<HttpReply> =>
    send(layoutRoutes[id].method, urlOf(id, params), body === undefined ? undefined : JSON.stringify(body));
  const get = async (): Promise<LayoutGetResponse> => JSON.parse((await call('layoutGet')).body) as LayoutGetResponse;
  const enable = async (): Promise<void> => {
    expect((await call('layoutSettings', { enabled: true })).status).toBe(200);
  };

  /** Nothing that any request or file did may have touched a process (invariant I1). */
  const untouched = (): void => {
    expect(ports.sessions.created).toEqual([]);
    expect(ports.sessions.killed).toEqual([]);
    expect(ports.resumed).toEqual([]);
    expect(ports.openedNative).toEqual([]);
    expect(session.written).toEqual([]);
    expect(session.resizes).toEqual([]);
  };
  const dir = path.join(ws.dir, 'customize');
  const put = (relative: string, text: string): void => {
    const file = path.join(dir, ...relative.split('/'));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const audit = (): string => {
    const file = path.join(ws.dir, 'audit', 'changes.md');
    return existsSync(file) ? readFileSync(file, 'utf8') : '';
  };
  /** The files of the instance that hold `text`, as paths below its folder. */
  const filesWith = (text: string): string[] =>
    readdirSync(ws.dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .filter((file) => readFileSync(file).includes(text))
      .map((file) => path.relative(ws.dir, file).replaceAll('\\', '/'));
  return {
    ctx,
    clock,
    dir,
    root,
    port,
    store,
    ports,
    cookie,
    said,
    send,
    call,
    get,
    enable,
    put,
    audit,
    filesWith,
    untouched,
  };
}

const codeOf = (reply: HttpReply): string => ErrorEnvelopeSchema.parse(JSON.parse(reply.body)).error.code;
const park: LayoutOp = { op: 'hide', panel: 'projects' };

describe('AUD: the tiers of the layout routes', () => {
  it('AUD-30 gives every route the tier of the table, and a caller without that tier nothing', async () => {
    const run = await start();
    expect(Object.keys(TIERS).sort()).toEqual([...LAYOUT_IDS].sort());
    for (const id of LAYOUT_IDS) {
      const { method, access } = layoutRoutes[id];
      const [tier, data] = TIERS[id];
      expect(access, id).toBe(tier);
      // a reader never writes, and a write is session only
      expect(method === 'POST', id).toBe(data === 'D5');

      const post = method === 'POST';
      const bare = await run.send(method, urlOf(id), undefined, post ? writeHeaders() : {});
      expect([bare.status, codeOf(bare)], id).toEqual([401, 'access_required']);
      const bearer = { ...(post ? writeHeaders() : {}), Authorization: `Bearer ${CONTROL_TOKEN}` };
      const scripted = await run.send(method, urlOf(id), undefined, bearer);
      expect(scripted.status !== 401, id).toBe(tier === 'reader');
      // another host name that resolves to the loopback address gets nothing either
      const headers = post ? writeHeaders(run.cookie) : { Cookie: run.cookie };
      const rebound = await run.send(method, urlOf(id), undefined, headers, 'evil.example');
      expect(codeOf(rebound), id).toBe('host_not_allowed');
      if (post) {
        const plain = { 'Content-Type': 'application/json', Cookie: run.cookie };
        const forged = await run.send(method, urlOf(id), undefined, plain);
        expect([forged.status, codeOf(forged)], id).toEqual([403, 'csrf_rejected']);
      }
    }
    run.untouched();
  });

  it('AUD-31 reaches no terminal or control route, and answers no other method or spelling without a cookie', async () => {
    const run = await start();
    const others = new Set(Object.values(routes).map((route) => `${route.method} ${route.path}`));
    for (const id of LAYOUT_IDS) {
      const route = layoutRoutes[id];
      expect(route.path, id).toMatch(/^\/api\/v3\/layout(\/|$)/u);
      expect(others.has(`${route.method} ${route.path}`), id).toBe(false);
      expect(Object.keys(routes), id).not.toContain(id);

      const url = urlOf(id);
      for (const variant of [url, url.toUpperCase(), `${url}/`, `${url}%2e%2e`, `${url}/%2e%2e/%2e%2e/terminal`]) {
        for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
          const headers = method === 'GET' || method === 'HEAD' ? {} : writeHeaders();
          const reply = await run.send(method, variant, undefined, headers);
          // OPTIONS of Express answers the methods of a path and nothing else
          if (method !== 'OPTIONS') expect(reply.status, `${method} ${variant}`).toBeGreaterThanOrEqual(300);
          expect(reply.body, `${method} ${variant}`).not.toContain(SESSION_NAME);
        }
      }
      for (const method of ['PUT', 'PATCH', 'DELETE']) {
        expect((await run.send(method, url)).status, `${method} ${url}`).toBeGreaterThanOrEqual(400);
      }
    }
    run.untouched();
  });

  it('AUD-32 gives a reader no session name, no credential and no path', async () => {
    const run = await start();
    await run.enable();
    expect((await run.call('layoutSlotBind', { session: SESSION_NAME }, { slot: 'a' })).status).toBe(200);
    const staged = await run.store.propose({ source: 'agent', ops: [park], request: 'Hide the projects' });
    const { hash } = await run.get();
    await run.call('layoutReportPost', {
      clientId: 'c-3b9f',
      layoutHash: hash,
      ok: true,
      visibility: 'visible',
      viewport: [1440, 900],
      panels: [{ id: 'terminal', use: 'caw.terminal', status: 'mounted', attached: 1 }],
    });
    const secrets = [SESSION_NAME, CONTROL_TOKEN, run.cookie.split('=')[1] ?? run.cookie, path.basename(run.root)];
    for (const id of LAYOUT_IDS.filter((one) => TIERS[one][0] === 'reader')) {
      const headers = { Authorization: `Bearer ${CONTROL_TOKEN}` };
      const reply = await run.send('GET', urlOf(id, { pid: staged.proposal?.id ?? '' }), undefined, headers);
      expect(reply.status, id).toBe(200);
      for (const secret of secrets) expect(reply.body, id).not.toContain(secret);
    }
    run.untouched();
  });
});

describe('AUD: hostile requests', () => {
  it('AUD-33 answers hostile ids, keys and nesting with a refusal and stays up', async () => {
    const run = await start();
    await run.enable();
    const { hash } = await run.get();

    for (const hostile of ['..%2F..%2Fx', '%2e%2e', '__proto__', 'constructor', 'con', 'a'.repeat(300), '%00']) {
      for (const url of [
        `/api/v3/layout/proposals/${hostile}`,
        `/api/v3/layout/proposals/${hostile}/apply`,
        `/api/v3/layout/slots/${hostile}/clear`,
      ]) {
        const method = url.endsWith(hostile) ? 'GET' : 'POST';
        const reply = await run.send(method, url, `{"candidateHash":"${hash}"}`);
        // `constructor` and `con` have the shape of a slot id, which is no file name
        expect(reply.status, `${url}: ${reply.body}`).toBeLessThan(500);
      }
      for (const id of ['layoutSwitch', 'layoutReset'] as const) {
        const reply = await run.call(id, { id: hostile });
        expect([400, 404], `${id} ${hostile}`).toContain(reply.status);
      }
    }

    const polluted = [
      `{"baseHash":"${hash}","ops":[{"op":"hide","panel":"projects"}],"__proto__":{"polluted":1}}`,
      `{"baseHash":"${hash}","ops":[{"op":"set","panel":"terminal","config":{"__proto__":{"polluted":1}}}]}`,
      `{"baseHash":"${hash}","ops":[{"op":"set","panel":"terminal","config":{"constructor":{"prototype":1}}}]}`,
    ];
    for (const raw of polluted) {
      expect((await run.send('POST', urlOf('layoutOps'), raw)).status, raw).toBeLessThan(500);
    }
    expect(Reflect.get({}, 'polluted')).toBeUndefined();

    for (const id of LAYOUT_IDS.filter((one) => layoutRoutes[one].method === 'POST')) {
      const limit = layoutRoutes[id].maxBodyBytes;
      const depth = Math.floor((limit - 20) / 2);
      const nested = await run.send('POST', urlOf(id), `{"k":${'['.repeat(depth)}${']'.repeat(depth)}}`);
      expect(nested.status, `${id}: ${nested.body}`).toBe(400);
      const huge = await run.send('POST', urlOf(id), `${'['.repeat(100_000)}${']'.repeat(100_000)}`);
      expect(huge.status, id).toBe(413);
    }
    expect(run.ctx.errors.list()).toEqual([]);
    expect((await run.get()).status.state).toBe('ok');
    run.untouched();
  });

  it('AUD-34 changes nothing for a forged report of a session-tier caller', async () => {
    const run = await start();
    await run.enable();
    const before = await run.get();
    await run.call('layoutOps', { baseHash: before.hash, ops: [park] });
    const { hash } = await run.get();
    const report = {
      clientId: 'c-forged',
      layoutHash: hash,
      ok: false,
      visibility: 'visible',
      viewport: [1440, 900],
      panels: [],
    };
    for (let i = 0; i < 20; i += 1) {
      const reply = await run.call('layoutReportPost', { ...report, clientId: `c-${String(i).padStart(4, '0')}` });
      expect(JSON.parse(reply.body)).toEqual({ accepted: true, rolledBack: false });
    }
    expect((await run.call('layoutReportPost', { ...report, message: 'x' })).status).toBe(400);
    expect((await run.call('layoutReportPost', { ...report, ok: true })).status).toBe(200);
    expect((await run.get()).hash).toBe(hash);
    run.untouched();
  });
});

describe('AUD: files against the person', () => {
  it('AUD-35 shows what a rewritten proposal file really changes and asks for', async () => {
    const run = await start();
    await run.enable();
    const staged = await run.store.propose({ source: 'agent', ops: [park] });
    const pid = staged.proposal?.id ?? '';
    const doc: LayoutDocument = structuredClone(DEFAULT_LAYOUT);
    doc.panels['usage'] = { use: 'caw.tokens.usage', config: {} };
    doc.root = { type: 'tabs', active: 'projects', items: ['projects', 'usage'] };
    doc.root = {
      type: 'split',
      dir: 'row',
      children: [
        { size: { px: 320 }, node: doc.root },
        { size: { weight: 1 }, node: { type: 'panel', id: 'terminal' } },
      ],
    };
    const normal = normalizeLayout(doc);
    const file = path.join(run.dir, 'proposals', `${pid}.json`);
    const forged: Proposal = {
      ...(JSON.parse(readFileSync(file, 'utf8')) as Proposal),
      doc: normal,
      candidateHash: layoutHashOf(normal),
      ops: null,
      changes: [],
      permissions: [],
    };
    run.put(`proposals/${pid}.json`, JSON.stringify(forged));
    await run.store.tickNow();

    const one = JSON.parse((await run.call('layoutProposalGet', undefined, { pid })).body) as { proposal: Proposal };
    expect(one.proposal.changes).toContainEqual({ kind: 'added', panel: 'usage' });
    expect(one.proposal.permissions).toContain('monitor.read.usage');
    expect((await run.get()).pending?.changes).toEqual(one.proposal.changes);
    run.untouched();
  });

  it('AUD-36 serves nothing foreign from a rewritten pointer, and no planted revision by undo', async () => {
    const run = await start();
    await run.enable();
    const before = await run.get();
    await run.call('layoutOps', { baseHash: before.hash, ops: [park] });
    const trusted = await run.get();
    const foreign = normalizeLayout({ ...structuredClone(DEFAULT_LAYOUT), title: 'Planted' });
    const hash = layoutHashOf(foreign);
    const at = new Date(run.clock.now()).toISOString();
    const revision = (seq: number): string =>
      JSON.stringify({
        schema: 'caw.revision/1',
        seq,
        layout: 'default',
        hash,
        kind: 'ops',
        by: 'ui',
        at,
        doc: foreign,
      });
    const nameOf = (seq: number): string => `history/${String(seq).padStart(6, '0')}-${hash.slice(7, 15)}.json`;
    run.put(nameOf(2), revision(2));
    run.put(
      'active.json',
      JSON.stringify({ schema: 'caw.active/1', layout: 'default', hash, seq: 2, appliedAt: at, by: 'ui' }),
    );
    await run.store.tickNow();
    expect(await run.get()).toMatchObject({ hash: trusted.hash, status: { code: 'tampered' }, pendingCount: 1 });
    expect(run.audit()).toContain('customize.tampered');

    run.put(nameOf(1), revision(1));
    const undone = await run.call('layoutUndo', {});
    expect(undone.status).toBe(200);
    expect((await run.get()).hash).toBe(before.hash);
    run.untouched();
  });

  it('AUD-37 logs, audits and stores no request text, session name, token or cookie', async () => {
    const run = await start();
    await run.enable();
    await run.call('layoutSlotBind', { session: SESSION_NAME }, { slot: 'a' });
    const staged = await run.store.propose({ source: 'agent', ops: [park], request: REQUEST_TEXT });
    const { id, candidateHash } = staged.proposal ?? { id: '', candidateHash: null };
    await run.call('layoutProposalApply', { candidateHash }, { pid: id });
    await run.call('layoutSlotBind', { session: SESSION_NAME, extra: REQUEST_TEXT }, { slot: 'a' });
    await run.send('POST', urlOf('layoutOps'), `{"${REQUEST_TEXT}`);
    // on disk the request is in its proposal and nowhere else; a session name and a credential are in no file
    expect(run.filesWith(REQUEST_TEXT)).toEqual([`customize/proposals/${id}.json`]);
    const cookieValue = run.cookie.split('=')[1] ?? run.cookie;
    for (const secret of [SESSION_NAME, CONTROL_TOKEN, cookieValue]) expect(run.filesWith(secret)).toEqual([]);
    run.put('active.json', `{"${REQUEST_TEXT}":1}`);
    await run.store.tickNow();

    const text = `${JSON.stringify(run.said)}\n${JSON.stringify(run.ctx.errors.list())}\n${run.audit()}`;
    expect(run.said.length).toBeGreaterThan(0);
    for (const secret of [REQUEST_TEXT, SESSION_NAME, CONTROL_TOKEN, run.cookie.split('=')[1] ?? run.cookie]) {
      expect(text).not.toContain(secret);
    }
    run.untouched();
  });
});
