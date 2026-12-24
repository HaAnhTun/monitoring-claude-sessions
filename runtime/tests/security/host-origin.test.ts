// SEC-01..SEC-03 (05 section 5.6, S-NET-1..3) on real servers: the listen address of every kind of server is 127.0.0.1
// and no other, the `Host` allow-list is exact on every surface (DNS rebinding), and so is the `Origin` allow-list.
import { createServer } from 'node:net';

import type { ErrorCode } from '@mcs/shared';
import { allocatePort, httpRequest } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  START_TIMEOUT_MS,
  closeAll,
  connects,
  expectNoCors,
  expectRefusal,
  initTask,
  otherAddresses,
  rawExchange,
  rawRequest,
  startBundled,
  startTask,
  startUser,
  stateOf,
  type TaskHome,
} from './_server.ts';

const HOST_REFUSED: ErrorCode = 'host_not_allowed';
const ORIGIN_REFUSED: ErrorCode = 'origin_not_allowed';

let task: TaskHome;

beforeAll(async () => {
  task = await initTask('sec-host');
  await startTask(task);
}, START_TIMEOUT_MS);

afterAll(closeAll, START_TIMEOUT_MS);

/**
 * The server answers on 127.0.0.1 and on no other address of this machine. The addresses are tried at once: Windows takes
 * about two seconds to report a refused connection.
 */
async function expectLoopbackOnly(port: number): Promise<void> {
  expect(await connects('127.0.0.1', port)).toBe(true);
  const answered = await Promise.all(
    otherAddresses().map(async (address) => ((await connects(address, port)) ? address : null)),
  );
  expect(
    answered.filter((address) => address !== null),
    `port ${String(port)} answers beyond 127.0.0.1`,
  ).toEqual([]);
}

describe('the listen address (SEC-01)', () => {
  // the control of the probe: without it, "refused on 127.0.0.2" could mean that the address reaches nothing here. A server
  // that listened on every address would answer on it
  it.runIf(process.platform === 'win32' || process.platform === 'linux')(
    'SEC-01 the second loopback address of the probe can be reached when something listens on it',
    async () => {
      const port = await allocatePort();
      const second = createServer();
      await new Promise<void>((resolve) => {
        second.listen(port, '127.0.0.2', () => {
          resolve();
        });
      });
      try {
        expect(await connects('127.0.0.2', port)).toBe(true);
      } finally {
        await new Promise((resolve) => second.close(resolve));
      }
    },
  );

  it('SEC-01 a task instance started by the CLI listens on 127.0.0.1 only', async () => {
    expect(stateOf(task)).toEqual({ port: task.port, url: `http://127.0.0.1:${String(task.port)}` });
    await expectLoopbackOnly(task.port);
  }, 30_000);

  it(
    'SEC-01 the user instance, which has the terminal routes, listens on 127.0.0.1 only',
    async () => {
      const app = await startUser('sec-host-user');
      await expectLoopbackOnly(app.port);
      await app.stop();
    },
    START_TIMEOUT_MS,
  );

  it(
    'SEC-01 the server of the committed bundle listens on 127.0.0.1 only',
    async () => {
      const bundled = await startBundled();
      await expectLoopbackOnly(bundled.port);
    },
    START_TIMEOUT_MS,
  );

  it('SEC-01 there is no option and no configuration key for another address', async () => {
    const flag = await task.mcs(['start', '--task', 'demo', '--host', '0.0.0.0']);
    expect(flag.code).toBe(2);
    // `configure` takes every key of the task configuration (the setup of `initTask` sets `server.portScan` with it)
    const key = await task.mcs([
      'configure',
      '--task',
      'demo',
      '--set',
      'server.host=0.0.0.0',
      '--reason',
      'security suite',
    ]);
    expect(key.code, key.stderr || key.stdout).toBe(1);
    expect(key.stdout + key.stderr).toContain('Unrecognized key: "host"');
    await expectLoopbackOnly(task.port);
  }, 60_000);
});

/** Every kind of surface: the health routes, a metadata route, the stream, a page of the web build and a path that is none. */
const SURFACES = ['/api/v3/health', '/api/health', '/api/v3/sessions', '/api/v3/stream', '/', '/nope'] as const;

/** What the server sends a refused Host: nothing that names the instance, and nothing of the request. */
function expectHostRefusal(reply: { status: number; headers: Readonly<Record<string, string>>; body: string }): void {
  const message = expectRefusal(reply, 403, HOST_REFUSED);
  expect(message).toBe('The Host header is not allowed.');
  expect(reply.headers['x-mcs-instance']).toBeUndefined();
  expect(reply.headers['x-mcs-runtime']).toBeUndefined();
  expectNoCors(reply);
}

describe('the Host allow-list (SEC-02)', () => {
  const foreign = (port: number): string[] => [
    '',
    '0.0.0.0',
    `0.0.0.0:${String(port)}`,
    '[::1]',
    `[::1]:${String(port)}`,
    `[::ffff:127.0.0.1]:${String(port)}`,
    'evil.example',
    `evil.example:${String(port)}`,
    `EVIL.example:${String(port)}`,
    `127.0.0.1.evil.com:${String(port)}`,
    `localhost.evil.com:${String(port)}`,
    `evil.com@127.0.0.1:${String(port)}`,
    `127.0.0.1:${String(port)}.evil.com`,
    `127.0.0.1:${String(port === 65535 ? 1 : port + 1)}`,
    `127.0.0.1:0${String(port)}`,
    '127.0.0.1',
    'localhost',
    `127.0.0.1.:${String(port)}`,
    `localhost.:${String(port)}`,
    `127.000.000.001:${String(port)}`,
    `127.1:${String(port)}`,
    `2130706433:${String(port)}`,
    `127.0.0.2:${String(port)}`,
    `127.0.0.1:${String(port)}, evil.example`,
  ];

  it('SEC-02 refuses every other Host on every surface, with no instance header and no echo', async () => {
    for (const host of foreign(task.port)) {
      for (const path of SURFACES) {
        const reply = await rawRequest(task.port, { path, host });
        expectHostRefusal(reply);
        expect(reply.body).not.toContain('evil');
      }
    }
  });

  // the design compares without case (05 5.3 S-NET-2): a browser lower-cases a name, a tool may not
  it('SEC-02 answers the two loopback names with the bound port in any letter case, and nothing else does', async () => {
    const port = String(task.port);
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LocalHost:${port}`, `LOCALHOST:${port}`]) {
      for (const path of ['/api/v3/health', '/api/v3/sessions', '/']) {
        const reply = await rawRequest(task.port, { path, host });
        expect(reply.status, `${host} ${path}`).toBe(200);
      }
    }
  });

  it('SEC-02 refuses two Host headers in either order, and a request without one', async () => {
    const good = `127.0.0.1:${String(task.port)}`;
    for (const headers of [[['Host', 'evil.example']], [['Host', good]], [['host', 'evil.example']]] as const) {
      expectHostRefusal(await rawRequest(task.port, { path: '/api/v3/health', headers }));
    }
    expectHostRefusal(
      await rawRequest(task.port, { path: '/api/v3/health', host: 'evil.example', headers: [['Host', good]] }),
    );
    expectHostRefusal(await rawRequest(task.port, { path: '/api/v3/health', host: null, version: '1.0' }));
    // HTTP/1.1 without Host never reaches the application: the HTTP parser of Node refuses it
    const reply = await rawRequest(task.port, { path: '/api/v3/health', host: null });
    expect(reply.status).toBe(400);
    expect(reply.headers['x-mcs-instance']).toBeUndefined();
    expect(reply.body).toBe('');
  });

  it('SEC-02 a Host pushed past the header limit does not count: the request is refused', async () => {
    const filler = Array.from({ length: 80 }, (_, i): [string, string] => [`X-Filler-${String(i)}`, 'x']);
    const reply = await rawRequest(task.port, {
      path: '/api/v3/health',
      host: null,
      headers: [...filler, ['Host', `127.0.0.1:${String(task.port)}`]],
    });
    expect([400, 403, 431]).toContain(reply.status);
    expect(reply.body).not.toContain(task.instanceId);
  });

  it('SEC-02 guards the hook nudge too', async () => {
    const reply = await rawRequest(task.port, {
      method: 'POST',
      path: '/api/v3/ingest/nudge',
      host: 'evil.example',
      headers: [['Content-Type', 'application/json']],
      body: JSON.stringify({ instanceId: task.instanceId }),
    });
    expectHostRefusal(reply);
  });

  it('SEC-02 guards a connection that asks to upgrade: a task instance has no socket at all', async () => {
    const lines = [
      'GET /api/v3/terminal/sessions/demo/socket HTTP/1.1',
      'Host: evil.example',
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      '',
      '',
    ];
    const reply = await rawExchange(task.port, lines.join('\r\n'));
    expect(reply.status).not.toBe(101);
  });
});

describe('the Origin allow-list (SEC-03)', () => {
  const foreign = (port: number): string[] => [
    'null',
    '',
    'http://evil.example',
    `http://evil.example:${String(port)}`,
    `https://127.0.0.1:${String(port)}`,
    `ws://127.0.0.1:${String(port)}`,
    'file://',
    `http://127.0.0.1:${String(port === 65535 ? 1 : port + 1)}`,
    'http://127.0.0.1',
    `http://127.0.0.1.evil.com:${String(port)}`,
    `http://[::1]:${String(port)}`,
    `http://127.0.0.1:${String(port)}/`,
    `HTTP://127.0.0.1:${String(port)}`,
    `http://LOCALHOST:${String(port)}`,
    `http://127.0.0.1:${String(port)} http://evil.example`,
    // a Vite dev server is not allowed: the dev proxy rewrites the Origin
    'http://localhost:5173',
  ];

  it('SEC-03 answers 403 origin_not_allowed for every other Origin, on every surface', async () => {
    for (const origin of foreign(task.port)) {
      for (const path of SURFACES) {
        const reply = await rawRequest(task.port, { path, headers: [['Origin', origin]] });
        expectRefusal(reply, 403, ORIGIN_REFUSED);
        expectNoCors(reply);
        expect(reply.body).not.toContain('evil');
      }
    }
  });

  it('SEC-03 accepts no Origin and exactly the two of the bound port', async () => {
    for (const host of ['127.0.0.1', 'localhost']) {
      const reply = await httpRequest(task.port, '/api/v3/sessions', {
        origin: `http://${host}:${String(task.port)}`,
      });
      expect(reply.status).toBe(200);
      expectNoCors(reply);
    }
    expect((await httpRequest(task.port, '/api/v3/sessions')).status).toBe(200);
  });

  it('SEC-03 refuses two Origin headers in either order, whatever the second one says', async () => {
    const good = `http://127.0.0.1:${String(task.port)}`;
    for (const [first, second] of [
      [good, 'http://evil.example'],
      ['http://evil.example', good],
      [good, good],
    ] as const) {
      const reply = await rawRequest(task.port, {
        path: '/api/v3/sessions',
        headers: [
          ['Origin', first],
          ['Origin', second],
        ],
      });
      expectRefusal(reply, 403, ORIGIN_REFUSED);
      expectNoCors(reply);
    }
  });
});
