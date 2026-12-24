// `createControlServer` (CAW-100, design 6.4): the modules, the grant verifier, the feed of the event stream and the two
// operations of the control channel over one plane; a user instance without a plane gets the same shape that refuses
// everything; `close` drains the plane once.
import type { Server } from 'node:http';

import { createAccessService } from '@mcs/engine';
import { ControlViewSchema, ErrorEnvelopeSchema, routes, type RouteId } from '@mcs/shared';
import { FakeClock, allocatePort, assertPortClosed, httpRequest } from '@mcs/testkit';
import express, { type Express } from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { FakeControlPlane, SAMPLE_BEARER, sampleView } from '../../test/terminal/helpers/fake-control.ts';
import { createAccessVerifier } from '../http/access-guard.ts';
import { cookieName } from '../http/cookie.ts';
import { bindRouteServices, mountedRoutes, type RouteDeps } from '../route-adapter.ts';
import { createControlServer, type ControlServer } from './index.ts';

// FIXTURE: invented data for tests
const INSTANCE = '0b6f0f4e-6c1e-4a46-9d0a-0a5b3f7c9e11';
const NOW = Date.UTC(2026, 0, 1);
const CONTROL_IDS = Object.values(routes)
  .filter((route) => /^\/api\/v3\/(terminal\/)?control\//.test(route.path))
  .map((route) => route.id);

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

async function serve(control: ControlServer) {
  const app: Express = express();
  const port = await allocatePort();
  const access = createAccessService({ clock: new FakeClock(NOW) });
  bindRouteServices(app, {
    errors: { push: () => undefined },
    logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
    validateResponses: true,
    access: { verifier: createAccessVerifier(access, INSTANCE, control.verifier), port: () => port },
  });
  for (const mount of control.modules) mount(app, {} as RouteDeps);
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(port, '127.0.0.1', () => {
      resolve(listening);
    });
  });
  servers.push({ server, port });
  const signed = access.exchange(access.mint().code);
  if (!signed.ok) throw new Error('sign-in failed');
  const cookie = `${cookieName(INSTANCE)}=${signed.credential}`;
  const send = async (id: RouteId, body: unknown = {}, headers: Record<string, string> = { Cookie: cookie }) => {
    const { method, path } = routes[id];
    const url = path.replace(':id', 'g_0123456789ab').replace(':name', 'app-1');
    const reply = await httpRequest(port, url, {
      method,
      headers: {
        ...(method === 'POST' ? { 'Content-Type': 'application/json', 'X-MCS-Request': '1' } : {}),
        ...headers,
      },
      ...(method === 'POST'
        ? { ...('Cookie' in headers ? { origin: `http://127.0.0.1:${String(port)}` } : {}), body: JSON.stringify(body) }
        : {}),
    });
    return { status: reply.status, json: JSON.parse(reply.body) as unknown };
  };
  const codeOf = (json: unknown): string => ErrorEnvelopeSchema.parse(json).error.code;
  return { app, send, codeOf };
}

const newControl = (plane: FakeControlPlane | null): ControlServer => createControlServer({ plane, now: () => NOW });

describe('TC-CTL-80 createControlServer', () => {
  it('mounts the seventeen control routes of the registry and nothing else', async () => {
    const s = await serve(newControl(new FakeControlPlane()));
    expect(CONTROL_IDS).toHaveLength(17);
    expect(
      mountedRoutes(s.app)
        .map((route) => route.id)
        .sort(),
    ).toEqual([...CONTROL_IDS].sort());
  });

  it('hands the plane to the verifier, the feed and the channel', () => {
    const plane = new FakeControlPlane();
    const control = newControl(plane);
    expect(control.verifier.mode()).toBe('on');
    plane.modeNow = 'paused';
    expect(control.verifier.mode()).toBe('paused');
    control.verifier.verify('Bearer x');
    expect(plane.verified).toEqual(['Bearer x']);
    expect(control.feed.view()).toBe(plane.viewNow);
    let told = 0;
    const off = control.feed.subscribe(() => {
      told += 1;
    });
    plane.change(sampleView({ mode: 'off' }));
    off();
    plane.change(sampleView());
    expect(told).toBe(1);
    expect(control.channel.status()).toEqual({ mode: 'paused', grants: 1 });
    control.channel.pause();
    expect(plane.calls).toEqual([{ op: 'pause', args: [] }]);
  });

  it('drains the plane once at close, however often it is closed', async () => {
    const plane = new FakeControlPlane();
    const control = newControl(plane);
    expect(plane.drained).toBe(0);
    await control.close();
    await control.close();
    expect(plane.drained).toBe(1);
  });
});

describe('TC-CTL-80 a user instance without a plane (no terminal can run here)', () => {
  it('shows control off, turns nothing on and holds no grant', async () => {
    const control = newControl(null);
    const s = await serve(control);
    const off = ControlViewSchema.parse((await s.send('controlState')).json);
    expect(off).toMatchObject({ mode: 'off', grants: [], controlled: [], notes: [], takenOver: [] });
    expect((await s.send('controlSetMode', { mode: 'off' })).status).toBe(200);
    expect((await s.send('controlPause')).status).toBe(200);
    expect(s.codeOf((await s.send('controlSetMode', { mode: 'on' })).json)).toBe('terminal_unavailable');
    expect(s.codeOf((await s.send('controlResume')).json)).toBe('control_disabled');
    const grant = {
      label: 'script',
      verbs: ['observe'],
      folders: [],
      named: [],
      ttlSeconds: 3600,
      budgets: { maxChildren: 0, maxLive: 0, maxPrompts: 0, promptsPerMinute: 1 },
      allowUnpromptedChildren: false,
    };
    expect(s.codeOf((await s.send('controlCreateGrant', grant)).json)).toBe('control_disabled');
    expect(s.codeOf((await s.send('controlRevokeGrant')).json)).toBe('grant_not_found');
    expect(s.codeOf((await s.send('controlTakeOver')).json)).toBe('terminal_not_found');
    expect((await s.send('controlAudit')).json).toEqual({ lines: [], total: 0 });
    expect(control.channel.status()).toEqual({ mode: 'off', grants: 0 });
    control.feed.subscribe(() => undefined)();
    await control.close();
  });

  it('refuses every route of an agent as control_disabled, whatever the bearer', async () => {
    const s = await serve(newControl(null));
    for (const route of Object.values(routes).filter((entry) => entry.access === 'grant')) {
      const reply = await s.send(route.id, {}, { Authorization: `Bearer ${SAMPLE_BEARER}` });
      expect(reply.status, route.id).toBe(403);
      expect(s.codeOf(reply.json), route.id).toBe('control_disabled');
    }
  });
});
