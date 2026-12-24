// SEC-08 and SEC-09 (05 section 5.6, S-NET-7 and 8; the policy of ADR 0086) on every kind of answer, twice: the server of
// the built runtime and the server of the committed bundle, which is what a user runs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ErrorCode } from '@mcs/shared';
import { httpRequest } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  START_TIMEOUT_MS,
  closeAll,
  expectNoCors,
  expectRefusal,
  initTask,
  rawRequest,
  startBundled,
  startTask,
  type RawReply,
  type RawRequest,
} from './_server.ts';

afterAll(closeAll, START_TIMEOUT_MS);

interface Target {
  readonly port: number;
  /** A temp root of the server: no answer may name it. */
  readonly root: string;
}

const SERVERS: readonly (readonly [string, () => Promise<Target>])[] = [
  [
    'built',
    async () => {
      const task = await initTask('sec-headers');
      await startTask(task);
      return { port: task.port, root: task.root };
    },
  ],
  [
    'bundled',
    async () => {
      const bundled = await startBundled();
      // the process that answers is the one of the bundle: it reports the code stamp of the copied folder
      const stamp: unknown = JSON.parse(readFileSync(join(bundled.skillDir, 'bundle', '.mcs-build.json'), 'utf8'));
      const reply = await httpRequest(bundled.port, '/api/v3/health');
      expect(reply.headers['x-mcs-runtime']).toContain((stamp as { codeStamp: string }).codeStamp);
      return { port: bundled.port, root: join(bundled.skillDir, '..') };
    },
  ],
];

/** The policy of ADR 0086 for a page, with the nonce left open: written out here, not read from the server code. */
function policy(port: number, nonce: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    `style-src-elem 'self' 'nonce-${nonce}'`,
    "img-src 'self' data:",
    `connect-src 'self' ws://127.0.0.1:${String(port)}`,
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
  ].join('; ');
}

function expectSecurityHeaders(reply: { headers: Readonly<Record<string, string>> }, what: string): void {
  expect(
    {
      nosniff: reply.headers['x-content-type-options'],
      referrer: reply.headers['referrer-policy'],
      opener: reply.headers['cross-origin-opener-policy'],
      resource: reply.headers['cross-origin-resource-policy'],
      frame: reply.headers['x-frame-options'],
    },
    what,
  ).toEqual({
    nosniff: 'nosniff',
    referrer: 'no-referrer',
    opener: 'same-origin',
    resource: 'same-origin',
    frame: 'DENY',
  });
  expect(reply.headers['x-powered-by'], what).toBeUndefined();
  expect(reply.headers['server'], what).toBeUndefined();
  expectNoCors(reply);
}

describe.each(SERVERS)('the headers of the %s server', (_name, start) => {
  let target: Target;
  let asset = '';

  beforeAll(async () => {
    target = await start();
    const index = await httpRequest(target.port, '/');
    asset = /src="(\/assets\/[^"]+[.]js)"/.exec(index.body)?.[1] ?? '';
    expect(asset).not.toBe('');
  }, START_TIMEOUT_MS);

  /** One request for every kind of answer the server has, with the status that shows which one it is. */
  const answers = (): readonly (readonly [string, RawRequest, number])[] => [
    ['health', { path: '/api/v3/health' }, 200],
    ['metadata', { path: '/api/v3/sessions' }, 200],
    ['HEAD', { method: 'HEAD', path: '/api/v3/sessions' }, 200],
    ['not found in the API', { path: '/api/v3/nope' }, 404],
    ['wrong method', { method: 'POST', path: '/api/v3/sessions' }, 405],
    ['preflight', { method: 'OPTIONS', path: '/api/v3/sessions' }, 405],
    ['refused Host', { path: '/api/v3/sessions', host: 'evil.example' }, 403],
    ['refused Origin', { path: '/api/v3/sessions', headers: [['Origin', 'null']] }, 403],
    ['cross-site', { path: '/api/v3/sessions', headers: [['Sec-Fetch-Site', 'cross-site']] }, 403],
    ['long URL', { path: `/api/v3/sessions?q=${'a'.repeat(9000)}` }, 414],
    ['nudge of another type', { method: 'POST', path: '/api/v3/ingest/nudge', body: 'x' }, 415],
    ['page', { path: '/' }, 200],
    ['page path', { path: '/sessions/abc', headers: [['Accept', 'text/html']] }, 200],
    ['asset', { path: asset }, 200],
    ['theme script', { path: '/theme-init.js' }, 200],
    ['unknown asset', { path: '/assets/nope.js' }, 404],
    ['unknown file', { path: '/nope.txt' }, 404],
  ];

  it('SEC-08 sends the security headers on every answer, and never a CORS or a product header', async () => {
    for (const [what, request, status] of answers()) {
      const reply = await rawRequest(target.port, request);
      expect(reply.status, what).toBe(status);
      expectSecurityHeaders(reply, what);
      if (request.path.startsWith('/api/')) expect(reply.headers['cache-control'], what).toBe('no-store');
    }
  });

  it('SEC-08 sends the security headers on the event stream', async () => {
    const headers = await new Promise<Readonly<Record<string, string>>>((resolve, reject) => {
      const controller = new AbortController();
      fetch(`http://127.0.0.1:${String(target.port)}/api/v3/stream`, { signal: controller.signal }).then((response) => {
        resolve(Object.fromEntries(response.headers));
        controller.abort();
      }, reject);
    });
    expect(headers['content-type']).toContain('text/event-stream');
    expect(headers['cache-control']).toContain('no-store');
    expectSecurityHeaders({ headers }, 'stream');
  });

  it('SEC-08 sends the content security policy on every HTML answer, with a new nonce each time', async () => {
    const nonces = new Set<string>();
    for (const path of ['/', '/index.html', '/', '/sessions/abc']) {
      const reply = await rawRequest(target.port, { path, headers: [['Accept', 'text/html']] });
      expect(reply.headers['content-type']).toContain('text/html');
      const csp = reply.headers['content-security-policy'] ?? '';
      const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(csp)?.[1] ?? '';
      expect(Buffer.from(nonce, 'base64')).toHaveLength(16);
      expect(csp).toBe(policy(target.port, nonce));
      expect(reply.headers['permissions-policy']).toBe(
        'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(self)',
      );
      expect(reply.headers['cache-control']).toBe('no-store');
      expect(reply.body).not.toContain('__CSP_NONCE__');
      nonces.add(nonce);
    }
    expect(nonces.size).toBe(4);
  });

  /** Nothing of the request and nothing of the machine comes back in an error. */
  function expectNoEcho(reply: RawReply, what: string): void {
    expect(reply.body, what).not.toContain('CANARY');
    expect(reply.body, what).not.toContain(target.root);
    expect(reply.body, what).not.toContain(target.root.replaceAll('\\', '/'));
    expect(reply.body, what).not.toContain('node_modules');
  }

  it('SEC-09 answers an error with code, message, requestId and optional details only, echoing nothing', async () => {
    const json = ['Content-Type', 'application/json'] as const;
    const nudge = '/api/v3/ingest/nudge';
    const cases: readonly (readonly [RawRequest, number, ErrorCode])[] = [
      [{ method: 'POST', path: nudge, headers: [json], body: '{"CANARY":' }, 400, 'body_invalid_json'],
      [{ method: 'POST', path: nudge, headers: [json], body: '{"CANARY":"CANARY"}' }, 400, 'validation_failed'],
      [{ path: '/api/v3/CANARY' }, 404, 'route_not_found'],
      [{ path: '/api/v3/sessions/CANARY' }, 400, 'validation_failed'],
      [{ path: '/api/v3/sessions/00000000-0000-4000-9000-000000000000' }, 404, 'session_not_found'],
      [{ path: '/api/v3/sessions?CANARY=CANARY' }, 400, 'validation_failed'],
      [{ path: '/api/v3/sessions?limit=CANARY' }, 400, 'validation_failed'],
      [{ path: '/api/v3/sessions', host: 'CANARY.example' }, 403, 'host_not_allowed'],
      [{ path: '/api/v3/sessions', headers: [['Origin', 'http://CANARY.example']] }, 403, 'origin_not_allowed'],
    ];
    for (const [request, status, code] of cases) {
      const reply = await rawRequest(target.port, request);
      expectRefusal(reply, status, code);
      expectNoEcho(reply, `${request.method ?? 'GET'} ${request.path}`);
    }
  });
});
