// The nine routes of an agent (CAW-100, design 4.4) over a scripted plane: what each asks of the plane with the parsed input,
// how a refusal of the plane becomes the code of the catalogue, and what a client that leaves does to the server. The plane
// itself is the engine's; `control-routes.int.test.ts` runs these routes over the real one.
import { request as httpRequestRaw, type Server } from 'node:http';

import { ControlError, createAccessService } from '@mcs/engine';
import { ErrorEnvelopeSchema, routes, type RouteId } from '@mcs/shared';
import { FakeClock, allocatePort, assertPortClosed, httpRequest, waitFor } from '@mcs/testkit';
import express, { type Express } from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import {
  FakeControlPlane,
  SAMPLE_BEARER,
  SAMPLE_TOKEN,
  samplePrincipal,
} from '../../test/terminal/helpers/fake-control.ts';
import { createAccessVerifier } from '../http/access-guard.ts';
import { bindRouteServices, mountedRoutes, type RouteDeps } from '../route-adapter.ts';
import { createControlAgentRoutes } from './control.ts';

// FIXTURE: invented data for tests
const INSTANCE = '0b6f0f4e-6c1e-4a46-9d0a-0a5b3f7c9e11';
const AUTH = { Authorization: `Bearer ${SAMPLE_BEARER}` };
const WRITE = { ...AUTH, 'Content-Type': 'application/json', 'X-MCS-Request': '1' };
const ROUTE_OF = (id: RouteId, name = 'app-1'): string => routes[id].path.replace(':name', name);

const servers: { readonly server: Server; readonly port: number }[] = [];
afterEach(async () => {
  for (const { server, port } of servers.splice(0)) {
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => {
        resolve();
      });
    });
    await assertPortClosed(port);
  }
});

async function start() {
  const plane = new FakeControlPlane();
  const failures: string[] = [];
  const app: Express = express();
  const port = await allocatePort();
  const access = createAccessService({ clock: new FakeClock(Date.UTC(2026, 0, 1)) });
  bindRouteServices(app, {
    errors: { push: (entry) => failures.push(entry.message) },
    logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
    validateResponses: true,
    access: { verifier: createAccessVerifier(access, INSTANCE, plane), port: () => port },
  });
  createControlAgentRoutes(plane)(app, {} as RouteDeps);
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(port, '127.0.0.1', () => {
      resolve(listening);
    });
  });
  servers.push({ server, port });
  const get = async (url: string) => {
    const reply = await httpRequest(port, url, { headers: AUTH });
    return { status: reply.status, json: JSON.parse(reply.body) as unknown };
  };
  const post = async (url: string, body: unknown = {}) => {
    const reply = await httpRequest(port, url, { method: 'POST', headers: WRITE, body: JSON.stringify(body) });
    return { status: reply.status, json: JSON.parse(reply.body) as unknown };
  };
  return { app, plane, port, failures, get, post };
}

describe('TC-CTL-78 the nine routes of an agent', () => {
  it('are exactly the routes of the registry with the access of a grant', async () => {
    const s = await start();
    const expected = Object.values(routes)
      .filter((route) => route.access === 'grant')
      .map((route) => route.id);
    expect(expected).toHaveLength(9);
    expect(mountedRoutes(s.app).map((route) => route.id)).toEqual(expected);
  });

  it('hand the plane the principal of the bearer and the parsed input of each operation', async () => {
    const s = await start();
    expect((await s.get(ROUTE_OF('controlWhoami'))).status).toBe(200);
    expect((await s.get(ROUTE_OF('controlSessions'))).status).toBe(200);
    expect((await s.post(ROUTE_OF('controlSpawn'), { prompt: 'FIXTURE task' })).status).toBe(200);
    expect((await s.post(ROUTE_OF('controlPrompt'), { text: 'FIXTURE next', key: 'k-1' })).status).toBe(200);
    const query = `?after=${SAMPLE_TOKEN}&until=ready,blocked&timeoutMs=2000`;
    expect((await s.get(`${ROUTE_OF('controlWait')}${query}`)).status).toBe(200);
    expect((await s.get(ROUTE_OF('controlResult'))).status).toBe(200);
    expect((await s.post(ROUTE_OF('controlInterrupt'))).status).toBe(200);
    expect((await s.post(ROUTE_OF('controlKill'))).status).toBe(200);
    expect((await s.post(ROUTE_OF('controlNote'), { text: 'FIXTURE note', ttlSeconds: 60 })).status).toBe(200);
    expect(s.plane.calls).toEqual([
      { op: 'whoami', args: [] },
      { op: 'ls', args: [] },
      { op: 'spawn', args: [{ prompt: 'FIXTURE task' }] },
      { op: 'prompt', args: ['app-1', { text: 'FIXTURE next', key: 'k-1' }] },
      { op: 'wait', args: ['app-1', { after: SAMPLE_TOKEN, until: ['ready', 'blocked'], timeoutMs: 2000 }] },
      { op: 'result', args: ['app-1', { turn: 'last' }] },
      { op: 'interrupt', args: ['app-1'] },
      { op: 'kill', args: ['app-1'] },
      { op: 'note', args: ['app-1', { text: 'FIXTURE note', ttlSeconds: 60 }] },
    ]);
    expect(s.plane.principals).toEqual(Array.from({ length: 9 }, () => samplePrincipal));
  });

  it('answer a refusal of the plane with its code and details, and log no failure', async () => {
    const s = await start();
    s.plane.failure = new ControlError('session_busy');
    const busy = await s.post(ROUTE_OF('controlPrompt'), { text: 'FIXTURE next' });
    expect(busy.status).toBe(409);
    expect(ErrorEnvelopeSchema.parse(busy.json).error.code).toBe('session_busy');
    s.plane.failure = new ControlError('prompt_invalid', [{ path: 'text', issue: 'leading_mode' }]);
    const invalid = await s.post(ROUTE_OF('controlPrompt'), { text: '!FIXTURE' });
    expect(invalid.status).toBe(400);
    expect(ErrorEnvelopeSchema.parse(invalid.json).error).toMatchObject({
      code: 'prompt_invalid',
      details: [{ path: 'text', issue: 'leading_mode' }],
    });
    expect(s.failures).toEqual([]);
  });

  it('keeps an unexpected failure an internal error in the ring', async () => {
    const s = await start();
    s.plane.failure = new Error('zq-secret');
    const reply = await s.get(ROUTE_OF('controlSessions'));
    expect(reply.status).toBe(500);
    expect(JSON.stringify(reply.json)).not.toContain('zq-secret');
    expect(s.failures).toHaveLength(1);
  });

  it('refuses a body with a field of its own, so there is no way to send keys or arguments', async () => {
    const s = await start();
    for (const [url, body] of [
      [ROUTE_OF('controlSpawn'), { args: ['--x'] }],
      [ROUTE_OF('controlPrompt'), { text: 'a', keys: 'b' }],
      [ROUTE_OF('controlKill'), { force: true }],
    ] as const) {
      const reply = await s.post(url, body);
      expect(reply.status, url).toBe(400);
      expect(ErrorEnvelopeSchema.parse(reply.json).error.code, url).toBe('validation_failed');
    }
    expect(s.plane.calls).toEqual([]);
  });

  it('aborts the wait of a client that leaves and records no failure for it', async () => {
    const s = await start();
    let ended = 0;
    s.plane.waiting = (signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          ended += 1;
          reject(signal.reason as Error);
        });
      });
    const client = httpRequestRaw({
      host: '127.0.0.1',
      port: s.port,
      path: ROUTE_OF('controlWait'),
      headers: AUTH,
      agent: false,
    });
    client.on('error', () => undefined);
    client.end();
    await waitFor(() => s.plane.signal !== null, { what: 'the wait to reach the plane' });
    client.destroy();
    await waitFor(() => ended === 1, { what: 'the wait to be aborted' });
    // a later request is answered after the rejection of the wait was handled
    expect((await s.get(ROUTE_OF('controlSessions'))).status).toBe(200);
    expect(s.failures).toEqual([]);
  });

  it('cannot be mounted on an app without a grant verifier', () => {
    const app = express();
    expect(() => {
      createControlAgentRoutes(new FakeControlPlane())(app, {} as RouteDeps);
    }).toThrow(/access 'grant'/);
  });
});
