// The layout store and its routes in a booted instance (CAW-116, ADR 0121, 0123): the real boot, the real user services over a
// scripted pseudo terminal, real named pipes and sockets. A user instance serves the built-in layout before any layout file
// was written (the boot writes the two home documents only, ADR 0128), and reading it writes nothing; a task instance has no layout route; a folder the store cannot use never stops the
// boot; a shutdown stops the component. Every layout, name and token here is invented test data.
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  createDaMemoryReader,
  createUserServices,
  defaultSkillDir,
  initWorkspace,
  userRootOf,
  type RuntimeFactories,
  type UserServices,
} from '@mcs/engine';
import { FakePtyBackend } from '@mcs/engine/testing';
import { RUNTIME_VERSION, buildPath, layoutRoutes, routes, type LayoutRouteId } from '@mcs/shared';
import { DEFAULT_LAYOUT } from '@mcs/shared/layout';
import { allocatePort, hermeticEnv, httpRequest, makeJunction, snapshotTree, useTempDirs, waitFor } from '@mcs/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { bootServer, type RunningServer } from '../src/boot.ts';
import { controlAddress, requestControl } from '../src/control-channel.ts';
import { pageOrigin, postExchange, writeHeaders } from './terminal/helpers/auth.ts';
import { FAKE_FIRST_PID } from './terminal/helpers/terminal-harness.ts';

const makeTemp = useTempDirs();
const STAMP = {
  schemaVersion: 1,
  runtimeVersion: RUNTIME_VERSION,
  buildStamp: 'f'.repeat(64),
  codeStamp: 'abcdef0123',
  node: 'v24.0.0',
  builtAt: '2026-10-12T08:00:00.000Z',
};
const PARAMS: Readonly<Record<string, string>> = { pid: 'p-00000000', slot: 'a' };

const running: RunningServer[] = [];
afterEach(async () => {
  for (const server of running.splice(0)) {
    server.requestShutdown('stop');
    await server.closed;
  }
});

interface Fixture {
  readonly root: string;
  readonly runtimeDir: string;
  readonly ws: string;
  readonly id: string;
  readonly env: Record<string, string>;
  /** A folder a terminal can start in. */
  readonly work: string;
}

/** A skill folder, a hermetic environment and one workspace of the kind asked for. */
async function fixture(kind: 'user' | 'task'): Promise<Fixture> {
  const root = makeTemp('layout-boot').path;
  const skillDir = path.join(root, 'skill');
  const runtimeDir = path.join(skillDir, 'runtime');
  mkdirSync(path.join(skillDir, 'config'), { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });
  copyFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), path.join(skillDir, 'config', 'defaults.json'));
  writeFileSync(path.join(runtimeDir, 'defaults.json'), '{"schema_version": 1}\n');
  writeFileSync(path.join(runtimeDir, '.mcs-build.json'), JSON.stringify(STAMP));
  const env = hermeticEnv(root);
  const id = randomUUID();
  const work = path.join(root, 'work');
  mkdirSync(work);
  let repo = path.join(root, 'repo');
  let user = {};
  if (kind === 'user') {
    repo = userRootOf(env);
    user = { root: repo, kind };
  }
  mkdirSync(repo, { recursive: true });
  const slug = kind === 'user' ? 'user' : 'demo';
  const { ws } = await initWorkspace({ repo, ...user, name: 'Demo', slug, newId: () => id });
  if (kind === 'user') {
    // a file that exists stands for claude; the scripted pty never runs it
    const command = path.join(root, process.platform === 'win32' ? 'fake-claude.exe' : 'fake-claude');
    writeFileSync(command, '', { mode: 0o755 });
    writeFileSync(path.join(ws.dir, 'runtime.json'), JSON.stringify({ schema_version: 1, terminal: { command } }));
  }
  return { root, runtimeDir, ws: ws.dir, id, env, work };
}

/** Boots the instance; `built` is told the user services the runtime made. */
async function booted(f: Fixture, built: (services: UserServices) => void = () => undefined) {
  const port = await allocatePort();
  const createServices: RuntimeFactories['createUserServices'] = (ctx, runtime) => {
    const services = createUserServices(ctx, runtime, {
      terminal: { backend: new FakePtyBackend({ firstPid: FAKE_FIRST_PID }), env: () => ({}) },
      picker: null,
      folders: {
        daMemory: createDaMemoryReader({ dir: path.join(f.root, 'no-da-memory'), cacheMs: 0 }),
        homeDir: f.root,
      },
    });
    built(services);
    return services;
  };
  const stderr: string[] = [];
  const result = await bootServer({
    argv: ['serve', `--mcs-instance=${f.id}`, `--instance-dir=${f.ws}`, `--port=${String(port)}`],
    env: f.env,
    runtimeDir: f.runtimeDir,
    stderr: (text) => stderr.push(text),
    factories: { createUserServices: createServices },
  });
  if (!result.ok) throw new Error(`boot failed with ${String(result.exitCode)}: ${result.message} ${stderr.join('')}`);
  running.push(result.server);
  return { server: result.server, port };
}

const tokenOf = (f: Fixture): string => readFileSync(path.join(f.ws, 'run', 'control.token'), 'utf8').trim();

/** A code of the control op `access`, exchanged for the cookie pair. */
async function signIn(f: Fixture, port: number): Promise<string> {
  const minted = await requestControl(
    controlAddress(f.id),
    { v: 1, op: 'access', instanceId: f.id, token: tokenOf(f) },
    { timeoutMs: 10_000 },
  );
  if (!minted.ok || minted.op !== 'access') throw new Error('the control op access did not answer a code');
  const reply = await postExchange(port, minted.code);
  const cookie = reply.headers['set-cookie']?.split(';')[0];
  if (cookie === undefined) throw new Error(`the exchange answered ${String(reply.status)}`);
  return cookie;
}

const urlOf = (id: LayoutRouteId): string => {
  const route = layoutRoutes[id];
  const names = route.params === null ? [] : Object.keys(route.params.shape);
  return buildPath(route, Object.fromEntries(names.map((name) => [name, PARAMS[name] ?? ''])));
};

const post = (port: number, url: string, cookie: string, body: unknown = {}) =>
  httpRequest(port, url, {
    method: 'POST',
    headers: writeHeaders(cookie),
    origin: pageOrigin(port),
    body: JSON.stringify(body),
  });

/** `GET /layout` with the cookie, checked against the schema of the route. */
async function layoutOf(port: number, cookie: string) {
  const reply = await httpRequest(port, urlOf('layoutGet'), { headers: { Cookie: cookie } });
  expect(reply.status, reply.body).toBe(200);
  return layoutRoutes.layoutGet.response.parse(JSON.parse(reply.body));
}

const customizeOf = (f: Fixture): string => path.join(f.ws, 'customize');

/** The workspace without what a running server writes anyway. */
const treeOf = (f: Fixture): string => snapshotTree(f.ws, { exclude: ['data/**', 'logs/**'] });

describe('LAY-L2e: a booted user instance serves the layout', () => {
  it('serves the built-in layout at seq 0, and a read writes nothing', async () => {
    const f = await fixture('user');
    let services: UserServices | undefined;
    const { port } = await booted(f, (built) => {
      services = built;
    });
    const homeOnly = ['AGENTS.md', 'CLAUDE.md'];
    expect(readdirSync(customizeOf(f)).sort()).toEqual(homeOnly);
    const cookie = await signIn(f, port);
    const before = treeOf(f);

    const first = await httpRequest(port, urlOf('layoutGet'), { headers: { Cookie: cookie } });
    expect(first.status, first.body).toBe(200);
    const body = layoutRoutes.layoutGet.response.parse(JSON.parse(first.body));
    expect(body).toMatchObject({ enabled: false, seq: 0, source: 'builtin', status: { state: 'ok', code: null } });
    expect(body.document.id).toBe(DEFAULT_LAYOUT.id);
    const etag = String(first.headers['etag']);
    const again = await httpRequest(port, urlOf('layoutGet'), {
      headers: { Cookie: cookie, 'If-None-Match': etag },
    });
    expect(again.status).toBe(304);

    // the command line reads with the control token; no credential reads nothing
    const bearer = { Authorization: `Bearer ${tokenOf(f)}` };
    expect((await httpRequest(port, urlOf('layoutGet'), { headers: bearer })).status).toBe(200);
    expect((await httpRequest(port, urlOf('layoutGet'))).status).toBe(401);
    for (const id of ['layoutList', 'layoutProposals', 'layoutReportGet', 'layoutSlots'] as const) {
      const reply = await httpRequest(port, urlOf(id), { headers: { Cookie: cookie } });
      expect(reply.status, id).toBe(200);
    }
    await services?.customize?.tickNow();

    expect(readdirSync(customizeOf(f)).sort()).toEqual(homeOnly);
    expect(treeOf(f)).toBe(before);
  });

  it('gives the routes the live names of the terminal host: a slot of a session that ended is dropped', async () => {
    const f = await fixture('user');
    let services: UserServices | undefined;
    const { port } = await booted(f, (built) => {
      services = built;
    });
    const cookie = await signIn(f, port);
    const store = services?.customize;
    if (store === null || store === undefined) throw new Error('no customization store');
    expect((await post(port, urlOf('layoutSettings'), cookie, { enabled: true })).status).toBe(200);
    expect((await layoutOf(port, cookie)).enabled).toBe(true);

    const unknown = await post(port, urlOf('layoutSlotBind'), cookie, { session: 'nobody-1' });
    expect(JSON.parse(unknown.body)).toMatchObject({ error: { code: 'terminal_not_found' } });
    const created = await post(port, routes.terminalCreateSession.path, cookie, { path: f.work });
    const { name } = routes.terminalCreateSession.response.parse(JSON.parse(created.body)).session;
    const bound = await post(port, urlOf('layoutSlotBind'), cookie, { session: name });
    expect(bound.status, bound.body).toBe(200);
    expect(store.slots.snapshot()['a']?.session).toBe(name);

    const killed = await post(port, routes.terminalKillSession.path.replace(':name', name), cookie);
    expect(killed.status).toBe(200);
    // no layout route is called here: the change of the host alone drops the binding
    await waitFor(() => Object.keys(store.slots.snapshot()).length === 0, { what: 'the slot to be dropped' });
  });

  it('a shutdown stops the component of the store', async () => {
    const f = await fixture('user');
    let stopped: unknown;
    const { server } = await booted(f, (services) => {
      if (services.customize === null || services.customize === undefined) throw new Error('no customization store');
      stopped = vi.spyOn(services.customize, 'stop');
    });
    expect(stopped).not.toHaveBeenCalled();
    server.requestShutdown('stop');
    await server.closed;
    expect(stopped).toHaveBeenCalledOnce();
  });

  it('boots over a customize that is not a folder, and serves the built-in', async () => {
    const f = await fixture('user');
    writeFileSync(customizeOf(f), 'not a folder');
    const { port } = await booted(f);
    const body = await layoutOf(port, await signIn(f, port));
    expect(body).toMatchObject({ seq: 0, source: 'fallback', status: { state: 'degraded' } });
    expect(body.document.id).toBe(DEFAULT_LAYOUT.id);
    expect(readFileSync(customizeOf(f), 'utf8')).toBe('not a folder');
  });

  it('boots over a customize that is a link to another folder, which it neither reads nor writes', async () => {
    const f = await fixture('user');
    const outside = path.join(f.root, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'settings.json'), '{"schema":"caw.customize/1","enabled":true}\n');
    makeJunction(customizeOf(f), outside);
    const before = snapshotTree(outside);
    const { port } = await booted(f);
    const body = await layoutOf(port, await signIn(f, port));
    // the settings file behind the link says "on": it was not read
    expect(body).toMatchObject({ enabled: false, seq: 0, source: 'fallback', status: { state: 'degraded' } });
    expect(body.document.id).toBe(DEFAULT_LAYOUT.id);
    expect(snapshotTree(outside)).toBe(before);
  });
});

describe('LAY-L2e: a task instance', () => {
  it('has no layout route and no store', async () => {
    const f = await fixture('task');
    let built = 0;
    const { port } = await booted(f, () => {
      built += 1;
    });
    const cookie = `caw_${f.id.slice(0, 8)}=${'A'.repeat(43)}`;
    for (const id of Object.keys(layoutRoutes) as LayoutRouteId[]) {
      const { method } = layoutRoutes[id];
      const reply =
        method === 'POST'
          ? await post(port, urlOf(id), cookie)
          : await httpRequest(port, urlOf(id), { headers: { Cookie: cookie } });
      expect(reply.status, id).toBe(404);
      expect(JSON.parse(reply.body), id).toMatchObject({ error: { code: 'route_not_found' } });
    }
    expect(built).toBe(0);
    expect(existsSync(customizeOf(f))).toBe(false);
  });
});
