// SEC-04 and SEC-05 (05 section 5.6, S-NET-3..5) on real servers: fetch metadata, the one data-free POST (the hook nudge),
// no CORS on any answer, and the writes of the user instance, which a page of another origin or a plain form cannot send.
import { randomUUID } from 'node:crypto';

import type { ErrorCode } from '@mcs/shared';
import { httpRequest, type UserInstance } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  START_TIMEOUT_MS,
  closeAll,
  expectNoCors,
  expectRefusal,
  initTask,
  rawRequest,
  startTask,
  startUser,
  type RawReply,
  type TaskHome,
} from './_server.ts';

const CROSS_SITE: ErrorCode = 'cross_site_request';
const CSRF: ErrorCode = 'csrf_rejected';
const ORIGIN: ErrorCode = 'origin_not_allowed';
const MEDIA_TYPE: ErrorCode = 'unsupported_media_type';
const TOO_LARGE: ErrorCode = 'payload_too_large';
const BAD_JSON: ErrorCode = 'body_invalid_json';
const BAD_SHAPE: ErrorCode = 'validation_failed';
const OTHER_INSTANCE: ErrorCode = 'instance_mismatch';
const METHOD: ErrorCode = 'method_not_allowed';

const NUDGE = '/api/v3/ingest/nudge';
const JSON_TYPE = ['Content-Type', 'application/json'] as const;

let task: TaskHome;

beforeAll(async () => {
  task = await initTask('sec-csrf');
  await startTask(task);
}, START_TIMEOUT_MS);

afterAll(closeAll, START_TIMEOUT_MS);

const nudgeBody = (instanceId: string = task.instanceId): string => JSON.stringify({ instanceId });

function nudge(
  body: string,
  headers: readonly (readonly [string, string])[] = [JSON_TYPE],
  method = 'POST',
): Promise<RawReply> {
  return rawRequest(task.port, { method, path: NUDGE, headers, body });
}

describe('fetch metadata (SEC-04)', () => {
  const read = (site: string, path: string, method = 'GET'): Promise<RawReply> =>
    rawRequest(task.port, { method, path, headers: [['Sec-Fetch-Site', site]] });

  it('SEC-04 refuses cross-site on every method and surface, in any letter case', async () => {
    for (const site of ['cross-site', 'Cross-Site', 'CROSS-SITE']) {
      for (const [path, method] of [
        ['/api/v3/sessions', 'GET'],
        ['/api/v3/sessions', 'HEAD'],
        ['/api/v3/stream', 'GET'],
        ['/', 'GET'],
        [NUDGE, 'POST'],
        [NUDGE, 'OPTIONS'],
      ] as const) {
        const reply = await read(site, path, method);
        if (method === 'HEAD') expect(reply.status).toBe(403);
        else expectRefusal(reply, 403, CROSS_SITE);
        expectNoCors(reply);
      }
    }
  });

  // another port of this machine is the same site: a dev server or another local app must not be able to write here
  it('SEC-04 refuses same-site on every method but GET', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']) {
      const reply = await read('same-site', NUDGE, method);
      if (method === 'HEAD') expect(reply.status).toBe(403);
      else expectRefusal(reply, 403, CROSS_SITE);
    }
    expect((await read('same-site', '/api/v3/sessions')).status).toBe(200);
  });

  it('SEC-04 lets same-origin, none and a request without the header through', async () => {
    for (const site of ['same-origin', 'none']) {
      expect((await read(site, '/api/v3/sessions')).status).toBe(200);
    }
    expect((await httpRequest(task.port, '/api/v3/sessions')).status).toBe(200);
  });
});

describe('the hook nudge, the one data-free POST (SEC-05)', () => {
  it('SEC-05 answers 204 to the one valid body', async () => {
    const reply = await nudge(nudgeBody());
    expect(reply.status).toBe(204);
    expect(reply.body).toBe('');
    expectNoCors(reply);
  });

  it('SEC-05 answers 415 to every media type a form or a simple cross-origin request can send, and to none', async () => {
    for (const type of [
      'text/plain',
      'application/x-www-form-urlencoded',
      'multipart/form-data',
      'application/jsonx',
    ]) {
      expectRefusal(await nudge(nudgeBody(), [['Content-Type', type]]), 415, MEDIA_TYPE);
    }
    expectRefusal(await nudge(nudgeBody(), []), 415, MEDIA_TYPE);
  });

  it('SEC-05 refuses any Origin header, even the one of this server: the hook handler is not a browser', async () => {
    for (const origin of [`http://127.0.0.1:${String(task.port)}`, `http://localhost:${String(task.port)}`, 'null']) {
      expectRefusal(await nudge(nudgeBody(), [JSON_TYPE, ['Origin', origin]]), 403, ORIGIN);
    }
  });

  it('SEC-05 answers 413 above 256 bytes, with and without a declared length, and takes 256', async () => {
    const pad = (size: number): string => nudgeBody().padEnd(size, ' ');
    expect((await nudge(pad(256))).status).toBe(204);
    expectRefusal(await nudge(pad(257)), 413, TOO_LARGE);
    const chunk = pad(300);
    const chunked = await nudge(`${chunk.length.toString(16)}\r\n${chunk}\r\n0\r\n\r\n`, [
      JSON_TYPE,
      ['Transfer-Encoding', 'chunked'],
    ]);
    expectRefusal(chunked, 413, TOO_LARGE);
  });

  it('SEC-05 answers 400 to text that is not JSON or not exactly {instanceId}, without echoing it', async () => {
    const text = await nudge('CANARY-not-json');
    expectRefusal(text, 400, BAD_JSON);
    for (const body of [
      JSON.stringify({ instanceId: task.instanceId, event: 'CANARY-data' }),
      JSON.stringify({ instanceId: 'CANARY-id' }),
      JSON.stringify([task.instanceId]),
      '{}',
      'null',
    ]) {
      const reply = await nudge(body);
      expectRefusal(reply, 400, BAD_SHAPE);
      expect(reply.body).not.toContain('CANARY');
    }
    expect(text.body).not.toContain('CANARY');
  });

  it('SEC-05 answers 409 to the id of another instance', async () => {
    expectRefusal(await nudge(nudgeBody(randomUUID())), 409, OTHER_INSTANCE);
  });

  it('SEC-05 answers 405 with Allow to OPTIONS and to every other method, with no CORS header', async () => {
    const preflight = await rawRequest(task.port, {
      method: 'OPTIONS',
      path: NUDGE,
      headers: [
        ['Origin', `http://127.0.0.1:${String(task.port)}`],
        ['Access-Control-Request-Method', 'POST'],
        ['Access-Control-Request-Headers', 'content-type,x-mcs-request'],
      ],
    });
    expectRefusal(preflight, 405, METHOD);
    expect(preflight.headers['allow']).toBe('POST');
    expectNoCors(preflight);
    for (const method of ['PUT', 'DELETE', 'PATCH', 'GET']) {
      const reply = await nudge(nudgeBody(), [JSON_TYPE], method);
      expectRefusal(reply, 405, METHOD);
      expectNoCors(reply);
    }
    for (const path of ['/api/v3/sessions', '/api/v3/stream', '/']) {
      const reply = await rawRequest(task.port, { method: 'OPTIONS', path });
      expectRefusal(reply, 405, METHOD);
      expect(reply.headers['allow']).toBe('GET, HEAD');
      expectNoCors(reply);
    }
  });
});

describe('the writes of the user instance (SEC-05)', () => {
  let app: UserInstance;

  beforeAll(async () => {
    app = await startUser('sec-csrf-user');
  }, START_TIMEOUT_MS);

  const post = (path: string, headers: readonly (readonly [string, string])[], body: string): Promise<RawReply> =>
    rawRequest(app.port, { method: 'POST', path, headers, body });

  /** What a page of another origin can send without a preflight: a form or a "simple" fetch. */
  const simple = ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data'] as const;

  it('SEC-05 refuses the code exchange without the custom header, and does not spend the code', async () => {
    const code = (await app.accessUrl()).split('#code=')[1] ?? '';
    const body = JSON.stringify({ code });
    const origin = ['Origin', app.baseUrl] as const;
    const marker = ['X-MCS-Request', '1'] as const;
    const path = '/api/v3/auth/exchange';

    expectRefusal(await post(path, [origin, JSON_TYPE], body), 403, CSRF);
    expectRefusal(await post(path, [origin, JSON_TYPE, ['X-MCS-Request', '0']], body), 403, CSRF);
    for (const type of simple) {
      expectRefusal(await post(path, [origin, ['Content-Type', type], marker], body), 403, CSRF);
    }
    expectRefusal(await post(path, [JSON_TYPE, marker], body), 403, ORIGIN);
    expectRefusal(await post(path, [['Origin', 'http://evil.example'], JSON_TYPE, marker], body), 403, ORIGIN);

    const accepted = await post(path, [origin, JSON_TYPE, marker], body);
    expect(accepted.status).toBe(200);
    expectNoCors(accepted);
    expect(accepted.headers['set-cookie']).toMatch(/HttpOnly/i);
    expect(accepted.headers['set-cookie']).toMatch(/SameSite=Strict/i);
  }, 60_000);

  it('SEC-05 refuses to start a terminal for a forged request that carries a live cookie', async () => {
    const cookie = ['Cookie', await app.cookie()] as const;
    const origin = ['Origin', app.baseUrl] as const;
    const path = '/api/v3/terminal/sessions';
    const body = JSON.stringify({ path: app.project('forged') });

    expectRefusal(await post(path, [cookie, origin, JSON_TYPE], body), 403, CSRF);
    for (const type of simple) {
      expectRefusal(await post(path, [cookie, origin, ['Content-Type', type]], body), 403, CSRF);
    }
    expectRefusal(await post(path, [cookie, JSON_TYPE, ['X-MCS-Request', '1']], body), 403, ORIGIN);
    expectRefusal(
      await post(path, [cookie, ['Origin', 'http://evil.example'], JSON_TYPE, ['X-MCS-Request', '1']], body),
      403,
      ORIGIN,
    );
    expectRefusal(
      await post(path, [cookie, origin, ['Sec-Fetch-Site', 'same-site'], JSON_TYPE, ['X-MCS-Request', '1']], body),
      403,
      CROSS_SITE,
    );
    expect(app.fakeLog().count('start')).toBe(0);
  }, 60_000);
});
