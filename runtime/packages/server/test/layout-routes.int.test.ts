// The sixteen layout routes (ADR 0123) through `createApp({ extraModules })`: the real access service and guards, a real
// customization store over a temp folder, a fake terminal host and a real HTTP server on a port of the testkit. The grant test
// uses the real control plane of agent control. Every layout, name and token here is invented test data.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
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
import {
  CUSTOMIZE_ERROR_CODES,
  CustomizeError,
  openCustomizeStore,
  type CustomizeErrorCode,
  type CustomizeStore,
} from '@mcs/engine/customize';
import {
  ERROR_HTTP_STATUS,
  ErrorEnvelopeSchema,
  RUNTIME_VERSION,
  buildPath,
  layoutRoutes,
  type ErrorCode,
  type LayoutRouteId,
} from '@mcs/shared';
import {
  BOOTSTRAP_PANEL_FACTS,
  MAX_SLOTS,
  createStaticCatalogue,
  formatLayout,
  makeFinding,
  type LayoutDocument,
  type LayoutGetResponse,
  type LayoutOp,
  type MutationResponse,
} from '@mcs/shared/layout';
import { allocatePort, assertPortClosed, FakeClock, httpRequest, useTempDirs } from '@mcs/testkit';
import { createFuzzRng, FUZZ_BASE_LAYOUT, fuzzLayout } from '@mcs/testkit/layout-fuzz';
import { afterEach, describe, expect, it } from 'vitest';

import { createApp, createHttpServer } from '../src/app.ts';
import { createAccessVerifier } from '../src/http/access-guard.ts';
import { createAuthRoutes } from '../src/routes/auth.ts';
import { createLayoutRoutes, type LayoutStorePort, type LiveSessionNames } from '../src/routes/layout.ts';
import { createTerminalRoutes } from '../src/routes/terminal.ts';
import { mintAndExchange, pageOrigin, writeHeaders } from './terminal/helpers/auth.ts';
import { closeControlStacks, startControlStack } from './terminal/helpers/control-stack.ts';
import { FakeTerminalPorts } from './terminal/helpers/fake-terminal.ts';

type HttpReply = Awaited<ReturnType<typeof httpRequest>>;

const makeTemp = useTempDirs();
const NOW = Date.UTC(2026, 9, 11, 14, 5, 7);
const ID = '11111111-1111-4111-8111-111111111111';
const CONTROL_TOKEN = 'ab'.repeat(32);
const OTHER_HASH = `sha256:${'0'.repeat(64)}`;
const catalogue = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS);
const LAYOUT_IDS = Object.keys(layoutRoutes) as LayoutRouteId[];
const PARAMS = { pid: 'p-00000000', slot: 'a' };

const running: { server: Server; ctx: InstanceContext; port: number; store: CustomizeStore | null }[] = [];
afterEach(async () => {
  await closeControlStacks();
  for (const { server, ctx, port, store } of running.splice(0)) {
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => {
        resolve();
      });
    });
    await store?.stop(0);
    ctx.db.close();
    await assertPortClosed(port);
  }
});

function silentLogger(): Logger {
  const none = (): void => undefined;
  return {
    debug: none,
    info: none,
    warn: none,
    error: none,
    stats: { droppedFields: 0, rotations: 0, rotateFailures: 0, writeFailures: 0 },
    close: () => Promise.resolve(),
  };
}

const liveNames = (ports: FakeTerminalPorts): LiveSessionNames => ({
  names: () => ports.sessions.list().map((session) => session.name),
  onChange: (listener) => ports.sessions.subscribe(listener),
});

const urlOf = (id: LayoutRouteId, params: Readonly<Record<string, string>> = PARAMS): string => {
  const route = layoutRoutes[id];
  // the params schema is strict: give a route the names of its path and no other
  const names = route.params === null ? [] : Object.keys(route.params.shape);
  return buildPath(route, Object.fromEntries(Object.entries(params).filter(([name]) => names.includes(name))));
};

interface CallOptions {
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: string;
  readonly body?: unknown;
  /** The raw text of the body, sent as it is. */
  readonly raw?: string;
  /** Replaces the cookie headers of the page. */
  readonly headers?: Record<string, string>;
  readonly origin?: string | null;
}

interface StartOptions {
  /** The store the routes are built over; by default a real one over a temp folder. */
  readonly store?: LayoutStorePort;
}

/** A workspace and its instance context: an app binds a context once. */
async function instanceOf(clock: FakeClock) {
  const root = makeTemp('layout-routes').path;
  const skill = path.join(root, 'skill');
  const runtimeDir = path.join(skill, 'runtime');
  mkdirSync(path.join(skill, 'config'), { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });
  copyFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), path.join(skill, 'config', 'defaults.json'));
  writeFileSync(path.join(runtimeDir, 'defaults.json'), '{"schema_version": 1}\n');
  const repo = path.join(root, 'repo');
  mkdirSync(repo);
  const { ws } = await initWorkspace({ repo, name: 'Demo', slug: 'demo', clock, newId: () => ID });
  const ctx = await buildInstanceContext({
    instanceDir: ws.dir,
    env: { MCS_HOME: path.join(root, 'mcs-home'), CLAUDE_CONFIG_DIR: path.join(root, 'claude-home') },
    cli: {},
    skillDir: skill,
    runtimeDir,
    build: { runtimeVersion: RUNTIME_VERSION, codeStamp: 'abcdef0123' },
    clock,
    logger: silentLogger(),
  });
  return { ws, ctx };
}

async function start(options: StartOptions = {}) {
  const clock = new FakeClock(NOW);
  const { ws, ctx } = await instanceOf(clock);
  const real =
    options.store === undefined
      ? openCustomizeStore({ ws, clock, catalogue: () => catalogue, errors: ctx.errors, hint: false })
      : null;
  await real?.load();
  const store = options.store ?? real;
  if (store === null) throw new Error('no store');

  const port = await allocatePort();
  const access = createAccessService({ clock, controlToken: CONTROL_TOKEN });
  const ports = new FakeTerminalPorts();
  const app = createApp({
    ctx,
    port: () => port,
    nudge: () => undefined,
    task: null,
    access: createAccessVerifier(access, ctx.instanceId),
    extraModules: [
      createAuthRoutes({ access, instanceId: ctx.instanceId }),
      createTerminalRoutes({ ports, epoch: ctx.db.epoch, now: () => ctx.clock.now() }),
      createLayoutRoutes({ store, sessions: liveNames(ports) }),
    ],
  });
  const server = createHttpServer(app, ctx.config.runtime.server.requestTimeoutMs);
  await new Promise<void>((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve();
    });
  });
  running.push({ server, ctx, port, store: real });
  const cookie = await mintAndExchange(port, access);

  /** A request of the page: the cookie, and for a write the headers and the Origin of the page. */
  const call = (id: LayoutRouteId, given: CallOptions = {}): Promise<HttpReply> => {
    const { method } = layoutRoutes[id];
    const url = `${urlOf(id, given.params)}${given.query ?? ''}`;
    const post = method === 'POST';
    const headers = given.headers ?? (post ? writeHeaders(cookie) : { Cookie: cookie });
    const origin = given.origin === undefined ? (post ? pageOrigin(port) : null) : given.origin;
    return httpRequest(port, url, {
      method,
      headers,
      ...(origin === null ? {} : { origin }),
      ...(post ? { body: given.raw ?? JSON.stringify(given.body ?? {}) } : {}),
      timeoutMs: 30_000,
    });
  };

  /** A request that must succeed; the body is checked with the schema of the route. */
  const ok = async <T = unknown>(id: LayoutRouteId, given: CallOptions = {}): Promise<T> => {
    const reply = await call(id, given);
    expect(reply.status, `${id}: ${reply.body}`).toBe(200);
    const body: unknown = JSON.parse(reply.body);
    const checked = layoutRoutes[id].response.safeParse(body);
    expect(checked.error?.issues ?? [], id).toEqual([]);
    return body as T;
  };

  const get = (): Promise<LayoutGetResponse> => ok<LayoutGetResponse>('layoutGet');
  const enable = (): Promise<unknown> => ok('layoutSettings', { body: { enabled: true } });
  const sendOps = async (ops: readonly LayoutOp[]): Promise<HttpReply> => {
    const { hash } = await get();
    return call('layoutOps', { body: { baseHash: hash, ops } });
  };
  const dir = path.join(ws.dir, 'customize');
  return { ctx, clock, ws, dir, port, ports, store, real, cookie, call, ok, get, enable, sendOps };
}

function envelopeOf(reply: HttpReply) {
  return ErrorEnvelopeSchema.parse(JSON.parse(reply.body)).error;
}

function refused(reply: HttpReply, code: ErrorCode, label: string = code): void {
  expect([reply.status, envelopeOf(reply).code], `${label}: ${reply.body}`).toEqual([ERROR_HTTP_STATUS[code], code]);
}

const park: LayoutOp = { op: 'hide', panel: 'projects' };
/** A change to what the default layout already says. */
const same: LayoutOp = { op: 'set', panel: 'terminal', config: { bind: 'selected' } };
const show: LayoutOp = { op: 'show', panel: 'projects' };
const resize = (px: number): LayoutOp => ({ op: 'resize', panel: 'projects', size: { px } });

/** A valid body of each write route. */
const bodies = (hash: string): Readonly<Partial<Record<LayoutRouteId, unknown>>> => ({
  layoutProposalApply: { candidateHash: hash },
  layoutProposalReject: {},
  layoutOps: { baseHash: hash, ops: [park] },
  layoutSwitch: { id: 'default' },
  layoutUndo: {},
  layoutReset: { id: 'default' },
  layoutSlotBind: { session: 'demo-1' },
  layoutSlotClear: {},
  layoutReportPost: report(hash, true),
  layoutSettings: { enabled: true },
});

function report(layoutHash: string, okFlag: boolean, clientId = 'c-3b9f') {
  return {
    clientId,
    layoutHash,
    ok: okFlag,
    visibility: 'visible',
    viewport: [1440, 900],
    panels: [{ id: 'terminal', use: 'caw.terminal', status: okFlag ? 'mounted' : 'error', attached: 1 }],
  };
}

const writes = LAYOUT_IDS.filter((id) => layoutRoutes[id].method === 'POST');
const reads = LAYOUT_IDS.filter((id) => layoutRoutes[id].method === 'GET');

describe('LAY-L2d: who may call a layout route', () => {
  it('refuses every route without the session cookie', async () => {
    const run = await start();
    for (const id of LAYOUT_IDS) {
      const post = layoutRoutes[id].method === 'POST';
      const reply = await run.call(id, { headers: post ? writeHeaders() : {}, body: bodies(OTHER_HASH)[id] });
      refused(reply, 'access_required', id);
    }
  });

  it('takes the control token on the five reader GETs only, never on a write and never where a session is named', async () => {
    const run = await start();
    const bearer = { Authorization: `Bearer ${CONTROL_TOKEN}` };
    for (const id of reads) {
      const reply = await run.call(id, { headers: bearer });
      if (layoutRoutes[id].access === 'reader') {
        // a proposal that is not there is the one reader route with nothing to show
        expect(reply.status, id).toBe(id === 'layoutProposalGet' ? 404 : 200);
      } else {
        refused(reply, 'access_required', id);
      }
    }
    for (const id of writes) {
      const headers = { ...writeHeaders(), ...bearer };
      refused(await run.call(id, { headers, body: bodies(OTHER_HASH)[id] }), 'access_required', id);
    }
  });

  it('refuses a write without the csrf header or from another origin before anything is read', async () => {
    const run = await start();
    for (const id of writes) {
      const body = bodies(OTHER_HASH)[id];
      const plain = { 'Content-Type': 'application/json', Cookie: run.cookie };
      refused(await run.call(id, { headers: plain, body }), 'csrf_rejected', id);
      refused(await run.call(id, { origin: 'http://evil.example', body }), 'origin_not_allowed', id);
      refused(await run.call(id, { origin: null, body }), 'origin_not_allowed', id);
    }
    expect((await run.get()).enabled).toBe(false);
  });

  it('opens no layout route for the bearer of a real grant of agent control', async () => {
    const root = path.join(makeTemp('layout-grant').path, 'instances');
    mkdirSync(path.join(root, 'demo'), { recursive: true });
    const clock = new FakeClock(NOW);
    const { ws } = await initWorkspace({ repo: path.dirname(root), name: 'Grant', slug: 'grant', clock });
    const store = openCustomizeStore({ ws, clock, catalogue: () => catalogue, hint: false });
    await store.load();
    const sessions: LiveSessionNames = { names: () => [], onChange: () => () => undefined };
    const stack = await startControlStack({ extraModules: [createLayoutRoutes({ store, sessions })] });
    const bearer = await stack.grant();
    // the bearer is a live one: the control routes take it
    expect((await stack.agent(bearer, 'controlWhoami')).status).toBe(200);
    for (const id of LAYOUT_IDS) {
      const post = layoutRoutes[id].method === 'POST';
      const reply = await httpRequest(stack.port, urlOf(id), {
        method: layoutRoutes[id].method,
        headers: { ...(post ? writeHeaders() : {}), Authorization: `Bearer ${bearer}` },
        ...(post ? { origin: pageOrigin(stack.port), body: JSON.stringify(bodies(OTHER_HASH)[id]) } : {}),
      });
      refused(reply, 'access_required', id);
    }
  });

  it('refuses a body over 16 KiB on ops, over 8 KiB on a report and over 4 KiB elsewhere', async () => {
    const run = await start();
    const padded = (id: LayoutRouteId, bytes: number): string => {
      const body = JSON.stringify(bodies(OTHER_HASH)[id]);
      return `${body}${' '.repeat(bytes - body.length)}`;
    };
    for (const id of writes) {
      const limit = layoutRoutes[id].maxBodyBytes;
      expect(limit).toBe(id === 'layoutOps' ? 16_384 : id === 'layoutReportPost' ? 8_192 : 4_096);
      refused(await run.call(id, { raw: padded(id, limit + 1) }), 'payload_too_large', id);
      const atLimit = await run.call(id, { raw: padded(id, limit) });
      expect(atLimit.status, id).not.toBe(413);
    }
  });

  it('is not there on a task instance, and cannot be mounted on an app without an access service', async () => {
    const run = await start();
    // a second instance of its own: an app binds a context once
    const { ctx } = await instanceOf(new FakeClock(NOW));
    const port = await allocatePort();
    const server = createHttpServer(createApp({ ctx, port: () => port, nudge: () => undefined, task: null }), 30_000);
    await new Promise<void>((resolve) => {
      server.listen(port, '127.0.0.1', () => {
        resolve();
      });
    });
    running.push({ server, ctx, port, store: null });
    for (const id of LAYOUT_IDS) {
      const post = layoutRoutes[id].method === 'POST';
      const reply = await httpRequest(port, urlOf(id), {
        method: layoutRoutes[id].method,
        ...(post ? { headers: writeHeaders(), origin: pageOrigin(port), body: '{}' } : {}),
      });
      refused(reply, 'route_not_found', id);
    }
    const { ctx: unwired } = await instanceOf(new FakeClock(NOW));
    const sessions = liveNames(run.ports);
    expect(() =>
      createApp({
        ctx: unwired,
        port: () => port,
        nudge: () => undefined,
        task: null,
        extraModules: [createLayoutRoutes({ store: run.store, sessions })],
      }),
    ).toThrow(/no access service/);
    unwired.db.close();
  });
});

describe('LAY-L2d: the snapshot and its ETag', () => {
  it('answers 304 with the same ETag while nothing changed, and 200 after a change', async () => {
    const run = await start();
    const first = await run.call('layoutGet');
    const etag = first.headers['etag'];
    expect(first.status).toBe(200);
    expect(etag).toMatch(/^W\/"\d+-[0-9a-f]{12}"$/u);
    const ask = (ifNoneMatch: string) =>
      run.call('layoutGet', { headers: { Cookie: run.cookie, 'If-None-Match': ifNoneMatch } });
    for (const header of [etag ?? '', `"other", ${etag ?? ''}`, (etag ?? '').slice(2)]) {
      const reply = await ask(header);
      expect([reply.status, reply.body], header).toEqual([304, '']);
      expect(reply.headers['etag'], header).toBe(etag);
      expect(reply.headers['cache-control'], header).toBe('no-store');
    }
    expect((await ask('W/"1-000000000000"')).status).toBe(200);
    await run.enable();
    const after = await ask(etag ?? '');
    expect(after.status).toBe(200);
    expect(after.headers['etag']).not.toBe(etag);
  });
});

describe('LAY-L2d: the changes of a person', () => {
  it('refuses every write but the settings while customization is off, and still answers the reads', async () => {
    const run = await start();
    const { hash } = await run.get();
    for (const id of writes.filter((one) => one !== 'layoutSettings')) {
      refused(await run.call(id, { body: bodies(hash)[id] }), 'layout_disabled', id);
    }
    for (const id of reads.filter((one) => one !== 'layoutProposalGet')) await run.ok(id);
    expect(run.ports.sessions.created).toEqual([]);

    const on = await run.ok<{ snapshot: LayoutGetResponse }>('layoutSettings', { body: { enabled: true } });
    expect(on.snapshot.enabled).toBe(true);
    const off = await run.ok<{ snapshot: LayoutGetResponse }>('layoutSettings', { body: { enabled: false } });
    expect(off.snapshot.enabled).toBe(false);
    // the switch takes `enabled` and nothing else: there is no switch that lets the command line apply
    refused(await run.call('layoutSettings', { body: { enabled: true, cliApply: true } }), 'validation_failed');
    refused(await run.call('layoutSettings', { body: {} }), 'validation_failed');
  });

  it('applies ops on the hash the browser saw, and undoes, switches and resets', async () => {
    const run = await start();
    await run.enable();
    const before = await run.get();
    const applied = await run.ok<MutationResponse>('layoutOps', { body: { baseHash: before.hash, ops: [park] } });
    expect(applied).toMatchObject({ applied: true, snapshot: { seq: 1, canUndo: true, source: 'user' } });
    expect(applied.unchanged).toBeUndefined();

    refused(await run.call('layoutOps', { body: { baseHash: before.hash, ops: [show] } }), 'layout_stale');
    const invalid = await run.sendOps([{ op: 'hide', panel: 'ghost' }]);
    refused(invalid, 'layout_invalid');
    expect(envelopeOf(invalid).details).toEqual([{ path: '/ops/0/panel', issue: 'op_target_missing' }]);
    const unchanged = await run.sendOps([same]);
    expect(JSON.parse(unchanged.body)).toMatchObject({ applied: false, unchanged: true });

    // an undo that names the layout it was asked on takes back nothing newer
    refused(await run.call('layoutUndo', { body: { baseHash: before.hash } }), 'layout_stale');
    expect((await run.get()).hash).toBe(applied.snapshot.hash);
    const undone = await run.ok<MutationResponse>('layoutUndo', { body: { baseHash: applied.snapshot.hash } });
    expect(undone.snapshot.hash).toBe(before.hash);
    refused(await run.call('layoutUndo', { body: { to: 999 } }), 'layout_not_found');
    refused(await run.call('layoutSwitch', { body: { id: 'nowhere' } }), 'layout_not_found');
    refused(await run.call('layoutReset', { body: { id: 'nowhere' } }), 'layout_not_found');

    mkdirSync(path.join(run.dir, 'layouts'), { recursive: true });
    writeFileSync(
      path.join(run.dir, 'layouts', 'fuzz.json'),
      formatLayout({ ...structuredClone(FUZZ_BASE_LAYOUT), title: 'Fuzz' }),
    );
    const switched = await run.ok<MutationResponse>('layoutSwitch', { body: { id: 'fuzz' } });
    expect(switched.snapshot.document.id).toBe('fuzz');
    await run.ok('layoutSwitch', { body: { id: 'default' } });
    await run.ok('layoutReset', { body: { id: 'default' } });
    const list = await run.ok<{ layouts: { id: string; active: boolean }[] }>('layoutList');
    expect(list.layouts.map((one) => [one.id, one.active])).toEqual([
      ['default', true],
      ['fuzz', false],
    ]);
  });

  it('answers 400 and no failure of the server for a nested config, at every depth a body of 16 KiB can hold', async () => {
    const run = await start();
    await run.enable();
    const { hash } = await run.get();
    // past the depth of a document, under and over the depth at which a recursive schema overflows the stack
    for (const depth of [20, 500, 1_500, 2_500, 5_000]) {
      const nested = `${'['.repeat(depth)}${']'.repeat(depth)}`;
      const raw = `{"baseHash":"${hash}","ops":[{"op":"set","panel":"terminal","config":{"k":${nested}}}]}`;
      const reply = await run.call('layoutOps', { raw });
      expect(reply.status, `depth ${String(depth)}: ${reply.body}`).toBe(400);
      expect(['validation_failed', 'layout_invalid'], String(depth)).toContain(envelopeOf(reply).code);
    }
    expect(run.ctx.errors.list()).toEqual([]);
    expect((await run.get()).seq).toBe(0);
  });

  it('refuses a settings file of a newer version as a layout it cannot write', async () => {
    const run = await start();
    mkdirSync(run.dir, { recursive: true });
    writeFileSync(path.join(run.dir, 'settings.json'), '{"schema":"caw.customize/2","enabled":true}\n');
    const reply = await run.call('layoutSettings', { body: { enabled: false } });
    refused(reply, 'layout_invalid');
    expect(envelopeOf(reply).details).toEqual([{ path: '', issue: 'schema_newer' }]);
  });
});

describe('LAY-L2d: proposals', () => {
  it('lists, shows, applies what was seen and rejects', async () => {
    const run = await start();
    await run.enable();
    const staged = await run.real?.propose({ source: 'agent', ops: [park], request: 'Hide the projects' });
    const pid = staged?.proposal?.id ?? '';
    const candidateHash = staged?.proposal?.candidateHash ?? '';

    const listed = await run.ok<{ proposals: { id: string }[] }>('layoutProposals');
    expect(listed.proposals.map((one) => one.id)).toEqual([pid]);
    const one = await run.ok<{ proposal: { status: string } }>('layoutProposalGet', { params: { pid } });
    expect(one.proposal.status).toBe('pending');
    expect(await run.get()).toMatchObject({ pendingCount: 1, pending: { id: pid, source: 'agent' } });

    refused(
      await run.call('layoutProposalApply', { params: { pid }, body: { candidateHash: OTHER_HASH } }),
      'proposal_stale',
    );
    const applied = await run.ok<MutationResponse>('layoutProposalApply', { params: { pid }, body: { candidateHash } });
    expect(applied).toMatchObject({ applied: true, snapshot: { pending: null, pendingCount: 0, seq: 1 } });
    refused(await run.call('layoutProposalApply', { params: { pid }, body: { candidateHash } }), 'proposal_stale');

    const second = await run.real?.propose({ source: 'agent', ops: [show] });
    const next = second?.proposal?.id ?? '';
    const rejected = await run.ok<{ snapshot: LayoutGetResponse }>('layoutProposalReject', {
      params: { pid: next },
      body: { restoreFile: true },
    });
    expect(rejected.snapshot.pendingCount).toBe(0);
    const all = await run.ok<{ proposals: unknown[] }>('layoutProposals', { query: '?status=all' });
    expect(all.proposals).toHaveLength(2);
    const limited = await run.ok<{ proposals: unknown[] }>('layoutProposals', { query: '?status=all&limit=1' });
    expect(limited.proposals).toHaveLength(1);
    expect((await run.ok<{ proposals: unknown[] }>('layoutProposals')).proposals).toEqual([]);

    refused(await run.call('layoutProposals', { query: '?limit=0' }), 'validation_failed');
    refused(await run.call('layoutProposalGet', { params: { pid: 'p-zzzzzzzz' } }), 'proposal_not_found');
    refused(await run.call('layoutProposalReject', { params: { pid: 'p-zzzzzzzz' }, body: {} }), 'proposal_not_found');
    refused(await run.call('layoutProposalGet', { params: { pid: 'p-zzzzzzzz' }, query: '?x=1' }), 'validation_failed');
  });
});

describe('LAY-L2d: slots', () => {
  it('binds a live session, names it only behind the session cookie, and forgets one that ended', async () => {
    const run = await start();
    await run.enable();
    const name = 'quiet-session-name';
    run.ports.addSession({ name });
    refused(
      await run.call('layoutSlotBind', { params: { slot: 'a' }, body: { session: 'ghost-1' } }),
      'terminal_not_found',
    );
    const bound = await run.ok<{ movedFrom: string | null }>('layoutSlotBind', {
      params: { slot: 'a' },
      body: { session: name },
    });
    expect(bound).toMatchObject({ slots: { a: { session: name } }, movedFrom: null });
    const moved = await run.ok('layoutSlotBind', { params: { slot: 'b' }, body: { session: name } });
    expect(moved).toMatchObject({ slots: { b: { session: name } }, movedFrom: 'a' });
    expect((await run.get()).slots).toEqual({ b: { bound: true } });
    expect(await run.ok('layoutSlots')).toMatchObject({ slots: { b: { session: name } } });

    // not one of the reader routes names it, whoever asks
    for (const id of reads.filter((one) => layoutRoutes[one].access === 'reader')) {
      expect((await run.call(id)).body, id).not.toContain(name);
    }

    const cleared = await run.ok('layoutSlotClear', { params: { slot: 'b' }, body: {} });
    expect(cleared).toEqual({ slots: {} });
    expect(await run.ok('layoutSlotClear', { params: { slot: 'b' }, body: {} })).toEqual({ slots: {} });

    await run.ok('layoutSlotBind', { params: { slot: 'a' }, body: { session: name } });
    run.ports.removeSession(name);
    // the subscription of the session list swept the binding: no slot route was called
    expect(run.store.slots.snapshot()).toEqual({});
    expect((await run.get()).slots).toEqual({});
  });

  it('refuses one more binding than the table holds', async () => {
    const run = await start();
    await run.enable();
    for (let i = 0; i <= MAX_SLOTS; i += 1) run.ports.addSession({ name: `demo-${String(i)}` });
    for (let i = 0; i < MAX_SLOTS; i += 1) {
      await run.ok('layoutSlotBind', { params: { slot: `s${String(i)}` }, body: { session: `demo-${String(i)}` } });
    }
    const reply = await run.call('layoutSlotBind', {
      params: { slot: 'one-more' },
      body: { session: `demo-${String(MAX_SLOTS)}` },
    });
    refused(reply, 'validation_failed');
    expect(envelopeOf(reply).details).toEqual([{ path: '', issue: 'slots_full' }]);
  });
});

describe('LAY-L2d: render reports', () => {
  it('keeps the report of a client, filters by hash and rolls a layout back once it could not be rendered', async () => {
    const run = await start();
    await run.enable();
    const before = await run.get();
    await run.ok('layoutOps', { body: { baseHash: before.hash, ops: [resize(400)] } });
    const { hash } = await run.get();

    expect(await run.ok('layoutReportPost', { body: report(hash, true) })).toEqual({
      accepted: true,
      rolledBack: false,
    });
    const got = await run.ok('layoutReportGet');
    expect(got).toMatchObject({ hash, clients: [{ clientId: 'c-3b9f', ok: true, ageSeconds: 0 }] });
    const prefix = hash.slice(0, 'sha256:'.length + 12);
    expect(await run.ok('layoutReportGet', { query: `?hash=${prefix}` })).toMatchObject({ clients: [{ ok: true }] });
    expect(await run.ok('layoutReportGet', { query: `?hash=${OTHER_HASH}` })).toEqual({ hash, clients: [] });
    refused(await run.call('layoutReportGet', { query: '?hash=abc' }), 'validation_failed');
    refused(await run.call('layoutReportPost', { body: { clientId: 'c-3b9f' } }), 'validation_failed');

    expect(await run.ok('layoutReportPost', { body: report(hash, false) })).toEqual({
      accepted: true,
      rolledBack: true,
    });
    expect((await run.get()).hash).toBe(before.hash);
  });
});

describe('LAY-L2d: what the store throws', () => {
  const findings = Array.from({ length: 12 }, (_, i) => makeFinding('op_invalid', `/ops/${String(i)}`));

  /** Answers the reads with nothing and refuses the one change with the given code. */
  function throwing(code: () => CustomizeErrorCode): LayoutStorePort {
    const refuse = (): never => {
      throw new CustomizeError(code(), code() === 'layout_invalid' ? findings : undefined);
    };
    const nothing = openCustomizeStore({
      ws: { slug: 'none', root: makeTemp('layout-stub').path, dir: makeTemp('layout-none').path, realDir: 'none' },
      clock: new FakeClock(NOW),
      catalogue: () => catalogue,
    });
    return {
      slots: nothing.slots,
      snapshot: () => ({ ...nothing.snapshot(), enabled: true }),
      response: () => nothing.response(),
      layouts: () => [],
      proposals: () => [],
      proposal: () => null,
      reports: () => ({ clients: [] }),
      applyOps: refuse,
      switchTo: refuse,
      undo: refuse,
      reset: refuse,
      applyProposal: refuse,
      rejectProposal: refuse,
      postReport: refuse,
      updateSettings: refuse,
    };
  }

  const TABLE: Readonly<Record<CustomizeErrorCode, ErrorCode>> = {
    layout_disabled: 'layout_disabled',
    layout_invalid: 'layout_invalid',
    layout_not_found: 'layout_not_found',
    layout_stale: 'layout_stale',
    proposal_not_found: 'proposal_not_found',
    proposal_stale: 'proposal_stale',
    proposal_limit: 'internal_error',
    schema_newer: 'layout_invalid',
    state_unwritable: 'internal_error',
    layout_busy: 'layout_busy',
    slots_full: 'validation_failed',
  };

  it('maps every code of CustomizeError to the catalogue, with no more than ten findings as details', async () => {
    let code: CustomizeErrorCode = 'layout_invalid';
    const run = await start({ store: throwing(() => code) });
    for (code of CUSTOMIZE_ERROR_CODES) {
      const reply = await run.call('layoutUndo', { body: {} });
      refused(reply, TABLE[code], code);
      expect(reply.headers['retry-after'], code).toBe(code === 'layout_busy' ? '1' : undefined);
      if (code === 'layout_invalid') {
        expect(envelopeOf(reply).details).toEqual(
          findings.slice(0, 10).map((one) => ({ path: one.path, issue: 'op_invalid' })),
        );
      }
    }
    // the failures of the machine and the impossible one are on record; a refusal is not
    expect(run.ctx.errors.list().map((entry) => entry.where)).toEqual(['layoutUndo', 'layoutUndo']);
  });
});

describe('LAY-L2d: a layout never touches a process (I1)', () => {
  it('leaves the create, kill, resume, write and resize counters at zero through 300 fuzzed steps', async () => {
    const run = await start();
    const session = run.ports.addSession({ name: 'demo-1' });
    await run.enable();
    await run.ok('layoutSlotBind', { params: { slot: 'a' }, body: { session: 'demo-1' } });
    mkdirSync(path.join(run.dir, 'layouts'), { recursive: true });
    writeFileSync(
      path.join(run.dir, 'layouts', 'fuzz.json'),
      formatLayout({ ...structuredClone(FUZZ_BASE_LAYOUT), title: 'Fuzz' } satisfies LayoutDocument),
    );
    await run.ok('layoutSwitch', { body: { id: 'fuzz' } });

    const rng = createFuzzRng(20_261_225);
    const batches = fuzzLayout(20_261_225, 2_000);
    const applied = new Map<string, number>();
    const count = (step: string, reply: HttpReply): void => {
      // a step the store refuses is fine; a failure of the server is not
      expect([200, 400, 404, 409], `${step}: ${reply.body}`).toContain(reply.status);
      if (reply.status === 200 && (JSON.parse(reply.body) as MutationResponse).applied) {
        applied.set(step, (applied.get(step) ?? 0) + 1);
      }
    };
    for (let step = 0; step < 300; step += 1) {
      run.clock.advance(1_000);
      const roll = rng.next();
      const batch = batches.next();
      const ops: readonly LayoutOp[] = batch.done === true ? [park] : batch.value.ops;
      if (roll < 0.55) {
        count('ops', await run.sendOps(ops));
      } else if (roll < 0.7) {
        const staged = await run.real?.propose({ source: 'agent', ops }).catch(() => null);
        const proposal = staged?.proposal;
        if (proposal?.status !== 'pending') continue;
        count(
          'apply',
          await run.call('layoutProposalApply', {
            params: { pid: proposal.id },
            body: { candidateHash: proposal.candidateHash },
          }),
        );
      } else if (roll < 0.82) {
        count('undo', await run.call('layoutUndo', { body: {} }));
      } else if (roll < 0.92) {
        count('switch', await run.call('layoutSwitch', { body: { id: rng.pick(['default', 'fuzz']) } }));
      } else {
        count('reset', await run.call('layoutReset', { body: { id: 'default' } }));
      }
    }
    // every kind of change did happen
    expect([...applied.keys()].sort()).toEqual(['apply', 'ops', 'reset', 'switch', 'undo']);
    const host = run.ports;
    expect({
      create: host.sessions.created.length,
      kill: host.sessions.killed.length,
      resume: host.resumed.length,
      write: session.written.length,
      resize: session.resizes.length,
    }).toEqual({ create: 0, kill: 0, resume: 0, write: 0, resize: 0 });
    expect(run.ctx.errors.list()).toEqual([]);
  }, 120_000);
});
