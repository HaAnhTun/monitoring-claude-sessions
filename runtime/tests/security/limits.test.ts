// SEC-06 and SEC-07 (05 section 5.6, S-NET-6) on real servers: URL and body limits, the server timeouts (seen from outside,
// and read from the server object), the connection and stream limits, and repeated query keys.
import { request } from 'node:http';
import { connect, type Socket } from 'node:net';

import type { ErrorCode } from '@mcs/shared';
import { httpRequest, waitFor } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SERVER_LIMITS, createHttpServer } from '../../packages/server/src/app.ts';
import {
  START_TIMEOUT_MS,
  closeAll,
  expectRefusal,
  initTask,
  rawExchange,
  rawRequest,
  startTask,
  startUser,
  type TaskHome,
} from './_server.ts';

const URI_TOO_LONG: ErrorCode = 'uri_too_long';
const TOO_LARGE: ErrorCode = 'payload_too_large';
const STREAM_LIMIT: ErrorCode = 'stream_limit';
const PARAM_REPEATED: ErrorCode = 'param_repeated';

/** `server.requestTimeoutMs` of the second instance: the default of 30 s is too long to wait out in a test. */
const SHORT_REQUEST_TIMEOUT_MS = 3000;

let task: TaskHome;

beforeAll(async () => {
  task = await initTask('sec-limits');
  await startTask(task);
}, START_TIMEOUT_MS);

afterAll(closeAll, START_TIMEOUT_MS);

/** A request target of exactly `length` characters. */
function target(prefix: string, length: number): string {
  return prefix + 'a'.repeat(length - prefix.length);
}

describe('the request limits (SEC-06)', () => {
  it('SEC-06 answers 414 above 8192 characters of URL, on API and pages, and not at 8192', async () => {
    for (const prefix of ['/api/v3/sessions?q=', '/?q=']) {
      const within = await rawRequest(task.port, { path: target(prefix, 8192) });
      expect(within.status).not.toBe(414);
      expect(within.status).toBeLessThan(500);
      expectRefusal(await rawRequest(task.port, { path: target(prefix, 8193) }), 414, URI_TOO_LONG);
    }
    // past the header buffer of Node the parser answers itself, and the server lives on
    const huge = await rawRequest(task.port, { path: target('/?q=', 100_000) });
    expect([0, 414, 431]).toContain(huge.status);
    expect((await httpRequest(task.port, '/api/v3/health')).status).toBe(200);
  });

  it('SEC-06 refuses a declared body above the limit before a byte of it arrives', async () => {
    const reply = await rawExchange(
      task.port,
      [
        'POST /api/v3/ingest/nudge HTTP/1.1',
        `Host: 127.0.0.1:${String(task.port)}`,
        'Content-Type: application/json',
        'Content-Length: 1000000000',
        '',
        '',
      ].join('\r\n'),
    );
    expectRefusal(reply, 413, TOO_LARGE);
    expect(reply.headers['connection']).toBe('close');
  });

  it(
    'SEC-06 answers 413 to a body above the limit of a write route of the user instance',
    async () => {
      const app = await startUser('sec-limits-user');
      const headers = [
        ['Origin', app.baseUrl],
        ['Content-Type', 'application/json'],
        ['X-MCS-Request', '1'],
      ] as const;
      const path = '/api/v3/auth/exchange';
      for (const size of [4097, 70_000]) {
        const body = JSON.stringify({ code: 'x'.repeat(size) });
        const reply = await rawRequest(app.port, { method: 'POST', path, headers, body });
        expectRefusal(reply, 413, TOO_LARGE);
        expect(reply.body).not.toContain('xxxx');
      }
      const chunk = 'x'.repeat(5000);
      const chunked = await rawRequest(app.port, {
        method: 'POST',
        path,
        headers: [...headers, ['Transfer-Encoding', 'chunked']],
        body: `${chunk.length.toString(16)}\r\n${chunk}\r\n0\r\n\r\n`,
      });
      expectRefusal(chunked, 413, TOO_LARGE);
      await app.stop();
    },
    START_TIMEOUT_MS,
  );

  it('SEC-06 answers 400 param_repeated to a query key given twice', async () => {
    for (const path of ['/api/v3/sessions?limit=1&limit=2', '/api/v3/sessions?limit=1&limit=1']) {
      expectRefusal(await httpRequest(task.port, path), 400, PARAM_REPEATED);
    }
  });
});

/** Writes `bytes`, then waits for the server to close: how long it took and what the server said before. */
function closedByServer(port: number, bytes: string): Promise<{ afterMs: number; received: string }> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const socket = connect({ host: '127.0.0.1', port });
    let received = '';
    socket.setEncoding('utf8');
    socket.on('data', (text: string) => {
      received += text;
    });
    socket.on('error', () => undefined);
    socket.once('close', () => {
      resolve({ afterMs: performance.now() - started, received });
    });
    socket.setTimeout(45_000, () => {
      reject(new Error('the server kept the connection for 45 s'));
      socket.destroy();
    });
    socket.once('connect', () => {
      socket.write(bytes);
    });
  });
}

describe('the server timeouts (SEC-06)', () => {
  it('SEC-06 sets the timeouts and limits of ADR 0045 on the server object', () => {
    const server = createHttpServer(() => undefined, 30_000);
    expect({
      headersTimeout: server.headersTimeout,
      requestTimeout: server.requestTimeout,
      keepAliveTimeout: server.keepAliveTimeout,
      maxHeadersCount: server.maxHeadersCount,
      maxConnections: server.maxConnections,
    }).toEqual({
      headersTimeout: 10_000,
      requestTimeout: 30_000,
      keepAliveTimeout: 5000,
      maxHeadersCount: 64,
      maxConnections: 128,
    });
    // the check interval is a constructor option that the object does not show: the closes below prove its effect
    expect(SERVER_LIMITS.checkIntervalMs).toBe(1000);
  });

  // the upper bounds are generous (a loaded machine); the point is that the server ends the connection at all, and not early
  it('SEC-06 closes a client that stops in its headers, and an idle kept-alive connection', async () => {
    const host = `Host: 127.0.0.1:${String(task.port)}`;
    const [stalled, idle] = await Promise.all([
      closedByServer(task.port, `GET /api/v3/health HTTP/1.1\r\n${host}\r\nX-Partial: `),
      closedByServer(task.port, `GET /api/v3/health HTTP/1.1\r\n${host}\r\n\r\n`),
    ]);
    expect(stalled.received).toMatch(/^HTTP\/1[.]1 408 /);
    expect(stalled.afterMs).toBeGreaterThan(9000);
    expect(stalled.afterMs).toBeLessThan(25_000);
    expect(idle.received).toMatch(/^HTTP\/1[.]1 200 /);
    expect(idle.afterMs).toBeGreaterThan(4000);
    expect(idle.afterMs).toBeLessThan(20_000);
  }, 60_000);

  it(
    'SEC-06 closes a client that stops in its body after server.requestTimeoutMs',
    async () => {
      const slow = await initTask('sec-limits-slow');
      const set = await slow.mcs([
        'configure',
        '--task',
        'demo',
        '--set',
        `server.requestTimeoutMs=${String(SHORT_REQUEST_TIMEOUT_MS)}`,
        '--reason',
        'security suite',
      ]);
      expect(set.code, set.stderr).toBe(0);
      await startTask(slow);
      const head = [
        'POST /api/v3/ingest/nudge HTTP/1.1',
        `Host: 127.0.0.1:${String(slow.port)}`,
        'Content-Type: application/json',
        'Content-Length: 100',
        '',
        '{"instanceId":',
      ].join('\r\n');
      const closed = await closedByServer(slow.port, head);
      expect(closed.afterMs).toBeGreaterThan(SHORT_REQUEST_TIMEOUT_MS - 500);
      expect(closed.afterMs).toBeLessThan(20_000);
      expect((await httpRequest(slow.port, '/api/v3/health')).status).toBe(200);
    },
    START_TIMEOUT_MS,
  );

  it('SEC-06 takes no more than 128 connections at once', async () => {
    const open: Socket[] = [];
    let dropped = 0;
    const hold = (): Promise<void> =>
      new Promise((resolve, reject) => {
        const socket = connect({ host: '127.0.0.1', port: task.port });
        open.push(socket);
        socket.on('error', reject);
        socket.on('data', () => undefined);
        socket.once('close', () => {
          dropped += 1;
        });
        socket.once('connect', () => {
          // part of a request line: the connection counts and nothing answers it yet
          socket.write('GET / HTTP/1.1\r\n', () => {
            resolve();
          });
        });
      });
    try {
      for (let i = 0; i < 127; i += 1) await hold();
      const last = await rawRequest(task.port, { path: '/api/v3/health' });
      expect(last.status).toBe(200);
      await hold();
      expect(dropped).toBe(0);
      const beyond = await rawRequest(task.port, { path: '/api/v3/health' });
      expect(beyond.status).toBe(0);
    } finally {
      for (const socket of open) socket.destroy();
    }
    await waitFor(async () => (await rawRequest(task.port, { path: '/api/v3/health' })).status === 200, {
      what: 'the server to take connections again',
      timeoutMs: 15_000,
      intervalMs: 100,
    });
  }, 40_000);
});

interface Stream {
  readonly status: number;
  /** The body of a refusal; empty for an open stream. */
  readonly body: string;
  close(): void;
}

function openStream(port: number): Promise<Stream> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path: '/api/v3/stream', agent: false, headers: { Accept: 'text/event-stream' } },
      (res) => {
        const close = (): void => {
          req.destroy();
        };
        const status = res.statusCode ?? 0;
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (text: string) => {
          if (status !== 200) body += text;
        });
        res.on('error', () => undefined);
        if (status === 200) resolve({ status, body, close });
        else {
          res.once('end', () => {
            resolve({ status, body, close });
          });
        }
      },
    );
    req.once('error', reject);
    req.end();
  });
}

describe('the stream limit (SEC-07)', () => {
  it('SEC-07 takes 16 streams, answers 503 stream_limit to the 17th, and takes one again when one closes', async () => {
    const streams: Stream[] = [];
    try {
      for (let i = 0; i < 16; i += 1) streams.push(await openStream(task.port));
      expect(streams.map((stream) => stream.status)).toEqual(new Array<number>(16).fill(200));
      const extra = await openStream(task.port);
      streams.push(extra);
      expectRefusal(extra, 503, STREAM_LIMIT);

      streams[0]?.close();
      await waitFor(
        async () => {
          const next = await openStream(task.port);
          streams.push(next);
          return next.status === 200;
        },
        { what: 'a free stream place', timeoutMs: 10_000, intervalMs: 100 },
      );
    } finally {
      for (const stream of streams) stream.close();
    }
  });
});
