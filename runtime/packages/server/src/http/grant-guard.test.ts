// The guard of the routes of an agent (CAW-100, design 6.2, ADR 0116) on a real Express app and socket, mounted through the
// route adapter as every route is. What is proved is the order: the csrf guard of a write, then `Origin`, fetch metadata, the
// switch, the bearer, and only then the body and the handler. A recording verifier and a recording handler show that nothing
// runs after a refusal.
import type { Server } from 'node:http';

import { createAccessService, type GrantVerdict } from '@mcs/engine';
import { ErrorEnvelopeSchema, defineRoute, textOf, type ControlMode, type ErrorCode } from '@mcs/shared';
import { FakeClock, allocatePort, assertPortClosed, httpRequest } from '@mcs/testkit';
import express, { type Express } from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { FakeControlPlane, SAMPLE_BEARER, SAMPLE_GRANT_ID } from '../../test/terminal/helpers/fake-control.ts';
import { bindRouteServices, registerRoute } from '../route-adapter.ts';
import { accessOf, createAccessVerifier, type AccessContext } from './access-guard.ts';
import { cookieName } from './cookie.ts';

// FIXTURE: invented data for tests
const INSTANCE = '0b6f0f4e-6c1e-4a46-9d0a-0a5b3f7c9e11';
const CONTROL_TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const AUTH = { Authorization: `Bearer ${SAMPLE_BEARER}` };
const WRITE = { 'Content-Type': 'application/json', 'X-MCS-Request': '1' };

const readRoute = defineRoute({
  id: 'testGrantRead',
  method: 'GET',
  path: '/api/v3/control/test',
  params: null,
  query: null,
  body: null,
  response: z.strictObject({ ok: z.literal(true) }),
  successStatus: 200,
  errors: [],
  summary: 'A test route of an agent.',
  contentType: 'application/json',
  access: 'grant',
});

const writeRoute = defineRoute({
  id: 'testGrantWrite',
  method: 'POST',
  path: '/api/v3/control/test',
  params: null,
  query: null,
  body: z.strictObject({ word: textOf(1, 16) }),
  response: z.strictObject({ ok: z.literal(true) }),
  successStatus: 200,
  errors: [],
  summary: 'A write route of an agent.',
  contentType: 'application/json',
  access: 'grant',
});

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
  const ran: (AccessContext | undefined)[] = [];
  const clock = new FakeClock(Date.UTC(2026, 0, 1));
  const access = createAccessService({ clock, controlToken: CONTROL_TOKEN });
  const app: Express = express();
  const port = await allocatePort();
  bindRouteServices(app, {
    errors: { push: () => undefined },
    logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
    validateResponses: true,
    access: {
      verifier: createAccessVerifier(access, INSTANCE, plane),
      port: () => port,
    },
  });
  for (const route of [readRoute, writeRoute]) {
    registerRoute(app, route, ({ res }) => {
      ran.push(accessOf(res));
      return { ok: true };
    });
  }
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(port, '127.0.0.1', () => {
      resolve(listening);
    });
  });
  servers.push({ server, port });
  const signIn = (): string => {
    const outcome = access.exchange(access.mint().code);
    if (!outcome.ok) throw new Error('sign-in failed');
    return `${cookieName(INSTANCE)}=${outcome.credential}`;
  };
  const get = (headers: Record<string, string> = AUTH) => httpRequest(port, readRoute.path, { headers });
  const post = (headers: Record<string, string> = { ...WRITE, ...AUTH }, body = '{"word":"hello"}') =>
    httpRequest(port, writeRoute.path, { method: 'POST', headers, body });
  return { plane, ran, port, get, post, signIn };
}

function refusalOf(reply: Awaited<ReturnType<typeof httpRequest>>, status: number, code: ErrorCode): void {
  expect(reply.status).toBe(status);
  expect(ErrorEnvelopeSchema.parse(JSON.parse(reply.body)).error.code).toBe(code);
}

describe('TC-CTL-70 the order of the grant guard: nothing runs after a refusal', () => {
  it('admits a right bearer, records who called, and only then runs the handler', async () => {
    const s = await start();
    expect((await s.get()).status).toBe(200);
    expect((await s.post()).status).toBe(200);
    expect(s.ran).toEqual([
      { via: 'grant', grantId: SAMPLE_GRANT_ID, kind: 'script', label: 'script', subject: null },
      { via: 'grant', grantId: SAMPLE_GRANT_ID, kind: 'script', label: 'script', subject: null },
    ]);
    expect(s.plane.verified).toEqual([AUTH.Authorization, AUTH.Authorization]);
  });

  it('asks the csrf guard of a write first: without the headers of the app nothing of the grant is looked at', async () => {
    const s = await start();
    refusalOf(await s.post(AUTH), 403, 'csrf_rejected');
    expect(s.plane.verified).toEqual([]);
    expect(s.ran).toEqual([]);
  });

  it('never reads the body of a refused write and closes its connection', async () => {
    const s = await start();
    s.plane.verdict = { ok: false, reason: 'invalid' };
    const reply = await s.post({ ...WRITE, ...AUTH }, 'this is not json');
    refusalOf(reply, 401, 'grant_required');
    expect(reply.headers['connection']).toBe('close');
    expect(s.ran).toEqual([]);
    expect(reply.body).not.toContain('not json');
  });

  it('reads and checks the body only of an admitted write', async () => {
    const s = await start();
    refusalOf(await s.post({ ...WRITE, ...AUTH }, 'this is not json'), 400, 'body_invalid_json');
    expect(s.ran).toEqual([]);
  });
});

describe('TC-CTL-71 a browser cannot use a route of an agent', () => {
  it('refuses any Origin, also the one of the app itself, before the switch and the bearer', async () => {
    const s = await start();
    s.plane.modeNow = 'off';
    for (const origin of [`http://127.0.0.1:${String(s.port)}`, `http://localhost:${String(s.port)}`]) {
      refusalOf(await s.get({ ...AUTH, Origin: origin }), 403, 'origin_not_allowed');
      const write = await s.post({ ...WRITE, ...AUTH, Origin: origin });
      refusalOf(write, 403, 'origin_not_allowed');
      expect(write.headers['connection']).toBe('close');
    }
    expect(s.plane.verified).toEqual([]);
    expect(s.ran).toEqual([]);
  });

  it('refuses any Sec-Fetch-Site, also same-origin and none', async () => {
    const s = await start();
    for (const site of ['same-origin', 'none']) {
      refusalOf(await s.get({ ...AUTH, 'Sec-Fetch-Site': site }), 403, 'cross_site_request');
      refusalOf(await s.post({ ...WRITE, ...AUTH, 'Sec-Fetch-Site': site }), 403, 'cross_site_request');
    }
    expect(s.plane.verified).toEqual([]);
    expect(s.ran).toEqual([]);
  });
});

describe('TC-CTL-72 the switch and the bearer', () => {
  it.each<ControlMode>(['off', 'paused'])('is 403 control_disabled while control is %s', async (mode) => {
    const s = await start();
    s.plane.modeNow = mode;
    refusalOf(await s.get(), 403, 'control_disabled');
    refusalOf(await s.post(), 403, 'control_disabled');
    expect(s.plane.verified).toEqual([]);
  });

  it('is 401 with the challenge of a grant for no bearer and for a wrong one, and repeats nothing', async () => {
    const s = await start();
    s.plane.verdict = { ok: false, reason: 'invalid' };
    for (const headers of [{}, { Authorization: 'Bearer zq-echo-mark' }] as Record<string, string>[]) {
      const reply = await s.get(headers);
      refusalOf(reply, 401, 'grant_required');
      expect(reply.headers['www-authenticate']).toBe('CAW-Grant');
      expect(reply.body).not.toContain('zq-echo-mark');
    }
  });

  it('is 429 with the wait of the failure limiter, and 429 control_budget for the request limit of a grant', async () => {
    const s = await start();
    const limited: GrantVerdict = { ok: false, reason: 'rate_limited', retryAfterMs: 4200 };
    s.plane.verdict = limited;
    const reply = await s.get();
    refusalOf(reply, 429, 'access_rate_limited');
    expect(reply.headers['retry-after']).toBe('5');
    s.plane.verdict = { ok: false, reason: 'budget' };
    const budget = await s.get();
    refusalOf(budget, 429, 'control_budget');
    expect(ErrorEnvelopeSchema.parse(JSON.parse(budget.body)).error.details).toEqual([
      { path: 'budget', issue: 'requests' },
    ]);
    expect(s.ran).toEqual([]);
  });

  it('does not take the cookie or the control token for a bearer of a grant (TC-SEC-71)', async () => {
    const s = await start();
    const cookie = s.signIn();
    s.plane.verdict = { ok: false, reason: 'invalid' };
    refusalOf(await s.get({ Cookie: cookie }), 401, 'grant_required');
    refusalOf(await s.get({ Authorization: `Bearer ${CONTROL_TOKEN}` }), 401, 'grant_required');
    // what the verifier was asked about is the header alone: a cookie never reaches it
    expect(s.plane.verified).toEqual([undefined, `Bearer ${CONTROL_TOKEN}`]);
    expect(s.ran).toEqual([]);
  });
});
