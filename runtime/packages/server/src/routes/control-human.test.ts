// The eight routes of a person (CAW-100, design 4.4) over a scripted plane: the session cookie and nothing else opens them,
// what each asks of the plane, and how a refusal of the plane becomes the code of the catalogue.
import type { Server } from 'node:http';

import { ControlError, createAccessService } from '@mcs/engine';
import { ErrorEnvelopeSchema, routes, type RouteId } from '@mcs/shared';
import { FakeClock, allocatePort, assertPortClosed, httpRequest } from '@mcs/testkit';
import express, { type Express } from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { FakeControlPlane, SAMPLE_BEARER, SAMPLE_GRANT_ID } from '../../test/terminal/helpers/fake-control.ts';
import { createAccessVerifier } from '../http/access-guard.ts';
import { cookieName } from '../http/cookie.ts';
import { bindRouteServices, mountedRoutes, type RouteDeps } from '../route-adapter.ts';
import { createControlHumanRoutes } from './control-human.ts';

// FIXTURE: invented data for tests
const INSTANCE = '0b6f0f4e-6c1e-4a46-9d0a-0a5b3f7c9e11';
const GRANT = {
  label: 'script',
  verbs: ['observe'],
  folders: ['d--work-app'],
  named: [],
  ttlSeconds: 3600,
  budgets: { maxChildren: 1, maxLive: 1, maxPrompts: 5, promptsPerMinute: 5 },
  allowUnpromptedChildren: false,
};
const HUMAN: readonly RouteId[] = [
  'controlState',
  'controlSetMode',
  'controlCreateGrant',
  'controlRevokeGrant',
  'controlPause',
  'controlResume',
  'controlTakeOver',
  'controlAudit',
];
const pathOf = (id: RouteId): string => routes[id].path.replace(':id', SAMPLE_GRANT_ID).replace(':name', 'app-1');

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
  const app: Express = express();
  const port = await allocatePort();
  const access = createAccessService({ clock: new FakeClock(Date.UTC(2026, 0, 1)) });
  bindRouteServices(app, {
    errors: { push: () => undefined },
    logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
    validateResponses: true,
    access: { verifier: createAccessVerifier(access, INSTANCE, plane), port: () => port },
  });
  createControlHumanRoutes(plane)(app, {} as RouteDeps);
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(port, '127.0.0.1', () => {
      resolve(listening);
    });
  });
  servers.push({ server, port });
  const signed = access.exchange(access.mint().code);
  if (!signed.ok) throw new Error('sign-in failed');
  const cookie = `${cookieName(INSTANCE)}=${signed.credential}`;
  const origin = `http://127.0.0.1:${String(port)}`;
  const send = async (
    method: 'GET' | 'POST',
    url: string,
    body: unknown = {},
    headers: Record<string, string> = { Cookie: cookie },
  ) => {
    const reply = await httpRequest(port, url, {
      method,
      headers: {
        ...(method === 'POST' ? { 'Content-Type': 'application/json', 'X-MCS-Request': '1' } : {}),
        ...headers,
      },
      ...(method === 'POST' ? { origin, body: JSON.stringify(body) } : {}),
    });
    return { status: reply.status, body: reply.body, json: JSON.parse(reply.body) as unknown };
  };
  return { app, plane, send };
}

describe('TC-CTL-79 the eight routes of a person', () => {
  it('are exactly the control routes of the registry behind the cookie', async () => {
    const s = await start();
    expect(mountedRoutes(s.app).map((route) => route.id)).toEqual(HUMAN);
    for (const id of HUMAN) expect(routes[id].access, id).toBe('session');
  });

  it('hand the plane the parsed input of each operation and answer what it says', async () => {
    const s = await start();
    expect((await s.send('GET', pathOf('controlState'))).json).toEqual(s.plane.viewNow);
    expect((await s.send('POST', pathOf('controlSetMode'), { mode: 'on' })).status).toBe(200);
    const created = await s.send('POST', pathOf('controlCreateGrant'), GRANT);
    expect(created.json).toMatchObject({ bearer: SAMPLE_BEARER, grant: { id: SAMPLE_GRANT_ID } });
    expect((await s.send('POST', pathOf('controlRevokeGrant'))).json).toEqual({ id: SAMPLE_GRANT_ID });
    expect((await s.send('POST', pathOf('controlPause'))).json).toMatchObject({ mode: 'paused' });
    expect((await s.send('POST', pathOf('controlResume'))).json).toMatchObject({ mode: 'on' });
    expect((await s.send('POST', pathOf('controlTakeOver'))).json).toEqual({ name: 'app-1', grants: 1 });
    expect((await s.send('GET', `${pathOf('controlAudit')}?limit=7`)).json).toEqual({ lines: [], total: 0 });
    expect(s.plane.calls).toEqual([
      { op: 'setMode', args: ['on'] },
      { op: 'createScriptGrant', args: [GRANT] },
      { op: 'revoke', args: [SAMPLE_GRANT_ID] },
      { op: 'pause', args: [] },
      { op: 'resume', args: [] },
      { op: 'takeOver', args: ['app-1'] },
      { op: 'audit', args: [7] },
    ]);
  });

  it('refuse a bearer of a grant: an agent cannot turn control on, create a grant or resume (401 access_required)', async () => {
    const s = await start();
    for (const id of HUMAN) {
      const reply = await s.send(routes[id].method, pathOf(id), {}, { Authorization: `Bearer ${SAMPLE_BEARER}` });
      expect(reply.status, id).toBe(401);
      expect(ErrorEnvelopeSchema.parse(reply.json).error.code, id).toBe('access_required');
    }
    expect(s.plane.calls).toEqual([]);
    expect(s.plane.verified).toEqual([]);
  });

  it('answer a refusal of the plane with its code', async () => {
    const s = await start();
    s.plane.failure = new ControlError('grant_not_found');
    const revoke = await s.send('POST', pathOf('controlRevokeGrant'));
    expect(revoke.status).toBe(404);
    expect(ErrorEnvelopeSchema.parse(revoke.json).error.code).toBe('grant_not_found');
    s.plane.failure = new ControlError('control_disabled');
    const resume = await s.send('POST', pathOf('controlResume'));
    expect(ErrorEnvelopeSchema.parse(resume.json).error.code).toBe('control_disabled');
  });

  it('take no key of a mode beyond on and off', async () => {
    const s = await start();
    for (const body of [{ mode: 'paused' }, { mode: 'on', ttlSeconds: 1 }]) {
      expect((await s.send('POST', pathOf('controlSetMode'), body)).status).toBe(400);
    }
    expect(s.plane.calls).toEqual([]);
  });
});
