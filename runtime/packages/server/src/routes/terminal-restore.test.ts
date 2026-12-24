// The restore routes (ADR 0113) over a fake port: what each handler asks of it, what it answers (every body is parsed with
// `routes.<id>.response`), what an instance without a list says, what the schemas keep from the port, the session cookie as the only
// credential, and that nothing is logged. The guards of the whole app and the real service are covered by
// `test/terminal/restore.int.test.ts`.
import { createServer, type Server } from 'node:http';

import type { AccessService, Logger } from '@mcs/engine';
import { ErrorEnvelopeSchema, routes, type ErrorCode, type TerminalRestorable } from '@mcs/shared';
import { allocatePort, assertPortClosed, httpRequest } from '@mcs/testkit';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAccessVerifier } from '../http/access-guard.ts';
import { cookieName } from '../http/cookie.ts';
import { bindRouteServices, type RouteDeps } from '../route-adapter.ts';
import type { TerminalRestorePort } from '../terminal/ports.ts';
import { createTerminalRestoreRoutes } from './terminal-restore.ts';

type HttpReply = Awaited<ReturnType<typeof httpRequest>>;

// FIXTURE: invented data for tests
const INSTANCE = '0b6f0f4e-6c1e-4a46-9d0a-0a5b3f7c9e11';
const CREDENTIAL = 'cXV4cXV4cXV4cXV4cXV4cXV4cXV4cXV4cXV4cXV4cXU';
const COOKIE = `${cookieName(INSTANCE)}=${CREDENTIAL}`;
const TOKEN = 'ab'.repeat(32);
const NOW = Date.UTC(2026, 10, 15, 8, 0, 0);
const ENTRY_ID = 'r_0123456789ab';
const SESSION_ID = '00000000-0000-4000-8000-000000000001';

const LIST: TerminalRestorable = {
  available: true,
  policy: 'ask',
  lastRun: { id: '0123456789ab', endedAt: '2026-11-15T01:12:09.000Z', reason: 'unclean', forced: false, terminals: 1 },
  entries: [
    {
      id: ENTRY_ID,
      sessionId: SESSION_ID,
      name: 'app',
      path: 'D:\\FIXTURE-work\\app',
      folderKey: 'd--fixture-work-app',
      startedAt: '2026-11-14T20:01:00.000Z',
      lastSeenAt: '2026-11-14T23:58:31.000Z',
      origin: 'previous',
      status: 'restorable',
      blocked: null,
      forkAllowed: true,
    },
  ],
  spacingMs: 400,
  maxSessions: 8,
};

const access: Pick<AccessService, 'verify' | 'verifyBearer'> = {
  verify: (credential) => (credential === CREDENTIAL ? { credentialId: 'session-fixture-1', expiresAtMs: 1 } : null),
  verifyBearer: (header) => header === `Bearer ${TOKEN}`,
};

const servers: { readonly server: Server; readonly port: number }[] = [];
afterEach(async () => {
  const started = servers.splice(0);
  await Promise.all(
    started.map(
      ({ server }) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => {
            resolve();
          });
        }),
    ),
  );
  for (const { port } of started) await assertPortClosed(port);
});

function fakeRestore() {
  return {
    list: vi.fn<TerminalRestorePort['list']>(() => Promise.resolve(LIST)),
    forget: vi.fn<TerminalRestorePort['forget']>((ids) => Promise.resolve(ids.length)),
  };
}

interface Harness {
  readonly port: number;
  readonly restore: ReturnType<typeof fakeRestore>;
  readonly logs: string[];
}

/** `ports`: `'list'` (a host with a list), `'none'` (a host without one) or `'no-host'`. */
async function start(ports: 'list' | 'none' | 'no-host' = 'list'): Promise<Harness> {
  const logs: string[] = [];
  const log =
    (level: string) =>
    (event: string, fields?: unknown): void => {
      logs.push(JSON.stringify({ level, event, fields }));
    };
  const logger: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'> = {
    debug: log('debug'),
    info: log('info'),
    warn: log('warn'),
    error: log('error'),
  };
  const restore = fakeRestore();
  const app = express();
  let port = 0;
  bindRouteServices(app, {
    errors: { push: () => undefined },
    logger,
    validateResponses: true,
    access: { verifier: createAccessVerifier(access, INSTANCE), port: () => port },
  });
  const deps = { ctx: { logger }, nudge: () => undefined, task: null } as unknown as RouteDeps;
  createTerminalRestoreRoutes({
    ports: ports === 'no-host' ? null : { restore: ports === 'list' ? restore : null },
    now: () => NOW,
  })(app, deps);
  const server = createServer(app);
  port = await allocatePort();
  await new Promise<void>((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve();
    });
  });
  servers.push({ server, port });
  return { port, restore, logs };
}

function codeOf(reply: HttpReply): ErrorCode | undefined {
  const parsed = ErrorEnvelopeSchema.safeParse(JSON.parse(reply.body));
  return parsed.success ? parsed.data.error.code : undefined;
}

function get(h: Harness, headers: Record<string, string> = { Cookie: COOKIE }): Promise<HttpReply> {
  return httpRequest(h.port, routes.terminalRestorable.path, { headers });
}

function post(h: Harness, body: unknown, headers: Record<string, string> = { Cookie: COOKIE }): Promise<HttpReply> {
  return httpRequest(h.port, routes.terminalRestorableForget.path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-MCS-Request': '1', ...headers },
    origin: `http://127.0.0.1:${String(h.port)}`,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('GET /terminal/restorable', () => {
  it('answers the list of the port with the time it was made', async () => {
    const h = await start();
    const reply = await get(h);
    expect(reply.status).toBe(200);
    expect(routes.terminalRestorable.response.parse(JSON.parse(reply.body))).toEqual({
      ...LIST,
      generatedAt: '2026-11-15T08:00:00.000Z',
    });
    expect(h.restore.list).toHaveBeenCalledTimes(1);
  });

  it.each(['none', 'no-host'] as const)(
    'says nothing is available, with status 200, when there is %s',
    async (ports) => {
      const reply = await get(await start(ports));
      expect(reply.status).toBe(200);
      expect(routes.terminalRestorable.response.parse(JSON.parse(reply.body))).toEqual({
        available: false,
        policy: 'off',
        lastRun: null,
        entries: [],
        spacingMs: 0,
        maxSessions: 0,
        generatedAt: '2026-11-15T08:00:00.000Z',
      });
    },
  );
});

describe('POST /terminal/restorable/forget', () => {
  it('hands the ids to the port and answers how many went', async () => {
    const h = await start();
    const reply = await post(h, { ids: [ENTRY_ID] });
    expect(reply.status).toBe(200);
    expect(routes.terminalRestorableForget.response.parse(JSON.parse(reply.body))).toEqual({ forgotten: 1 });
    expect(h.restore.forget).toHaveBeenCalledExactlyOnceWith([ENTRY_ID]);
  });

  it.each(['none', 'no-host'] as const)('is terminal_unavailable when there is %s', async (ports) => {
    const reply = await post(await start(ports), { ids: [ENTRY_ID] });
    expect(codeOf(reply)).toBe('terminal_unavailable');
  });

  it('refuses an extra key, a bad id, no id, 65 ids and more than 4 KiB before the port is asked', async () => {
    const h = await start();
    const many = Array.from({ length: 65 }, (_, i) => `r_${i.toString(16).padStart(12, '0')}`);
    const cases: [unknown, number, ErrorCode][] = [
      [{ ids: [ENTRY_ID], path: 'D:\\x' }, 400, 'validation_failed'],
      [{ ids: ['r_zzzzzzzzzzzz'] }, 400, 'validation_failed'],
      [{ ids: [SESSION_ID] }, 400, 'validation_failed'],
      [{ ids: [] }, 400, 'validation_failed'],
      [{}, 400, 'validation_failed'],
      [{ ids: many }, 400, 'validation_failed'],
      [{ ids: [ENTRY_ID], pad: 'x'.repeat(4097) }, 413, 'payload_too_large'],
      ['{"ids": ', 400, 'body_invalid_json'],
    ];
    for (const [body, status, code] of cases) {
      const reply = await post(h, body);
      expect([reply.status, codeOf(reply)], JSON.stringify(body).slice(0, 60)).toEqual([status, code]);
    }
    expect(h.restore.forget).not.toHaveBeenCalled();
  });
});

describe('the access chain', () => {
  it('takes the session cookie only: no cookie, a wrong one and the control token as a Bearer value are 401', async () => {
    const h = await start();
    const wrong = `${cookieName(INSTANCE)}=${'x'.repeat(43)}`;
    const refused: Record<string, string>[] = [{}, { Cookie: wrong }, { Authorization: `Bearer ${TOKEN}` }];
    for (const headers of refused) {
      expect(codeOf(await get(h, headers))).toBe('access_required');
      expect(codeOf(await post(h, { ids: [ENTRY_ID] }, headers))).toBe('access_required');
    }
    expect(h.restore.list).not.toHaveBeenCalled();
    expect(h.restore.forget).not.toHaveBeenCalled();
  });

  it('refuses a forget without the Origin of the page', async () => {
    const h = await start();
    const reply = await httpRequest(h.port, routes.terminalRestorableForget.path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MCS-Request': '1', Cookie: COOKIE },
      body: JSON.stringify({ ids: [ENTRY_ID] }),
    });
    expect([reply.status, codeOf(reply)]).toEqual([403, 'origin_not_allowed']);
    expect(h.restore.forget).not.toHaveBeenCalled();
  });
});

describe('what the log may say', () => {
  it('a success logs nothing, and a failure logs no id, path or message of the port', async () => {
    const h = await start();
    await get(h);
    await post(h, { ids: [ENTRY_ID] });
    expect(h.logs).toEqual([]);
    h.restore.list.mockRejectedValueOnce(new Error(`cannot read D:\\FIXTURE-work\\app of ${SESSION_ID}`));
    expect((await get(h)).status).toBe(500);
    const text = h.logs.join('\n');
    expect(h.logs.length).toBeGreaterThan(0);
    for (const secret of ['FIXTURE-work', SESSION_ID, ENTRY_ID]) expect(text).not.toContain(secret);
  });
});
