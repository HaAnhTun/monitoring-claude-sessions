// Probes of the security audit of the terminal surface (CAW-88, `docs/security-audit.md`, ids TC-AUDSEC): real bytes over TCP
// against the production app of a user instance (`startTerminalHarness`: the real engine host and access service, a scripted
// pseudo terminal). What the design's own suites already prove (`terminal-security.int.test.ts`, the `sec-stack-*` files, the
// socket suites) is not repeated here; this file holds the finding the audit fixed and the probes that no other test sends.
import { connect, type Socket } from 'node:net';

import { routes } from '@mcs/shared';
import { scaled, waitFor } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { SERVER_LIMITS } from '../../src/app.ts';
import { closeTerminalHarnesses, startTerminalHarness, type TerminalHarness } from './helpers/terminal-harness.ts';

const clients: Socket[] = [];
const thrown: string[] = [];
const record = (error: unknown): void => {
  thrown.push(error instanceof Error ? ('code' in error && String(error.code)) || error.name : 'non-error');
};

afterEach(async () => {
  for (const socket of clients.splice(0)) socket.destroy();
  process.off('uncaughtException', record);
  thrown.splice(0);
  await closeTerminalHarnesses();
});

interface Exchange {
  readonly socket: Socket;
  /** Everything the server sent so far. */
  text(): string;
  /** True once the server ended the connection. */
  ended(): boolean;
}

/** Sends `bytes` on a new connection and keeps what comes back; the client never closes by itself. */
function send(port: number, bytes: string): Exchange {
  const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
  clients.push(socket);
  let text = '';
  let ended = false;
  socket.on('data', (chunk: Buffer) => {
    text += chunk.toString('latin1');
  });
  socket.on('error', () => {
    ended = true;
  });
  socket.on('end', () => {
    ended = true;
  });
  socket.on('close', () => {
    ended = true;
  });
  socket.once('connect', () => {
    socket.write(bytes, 'latin1');
  });
  return { socket, text: () => text, ended: () => ended };
}

function request(line: string, headers: readonly string[], body = ''): string {
  return [`${line} HTTP/1.1`, ...headers, '', body].join('\r\n');
}

const hostOf = (h: TerminalHarness): string => `Host: 127.0.0.1:${String(h.port)}`;
const upgradeRequest = (h: TerminalHarness, urlPath: string): string =>
  request(`GET ${urlPath}`, [hostOf(h), 'Connection: Upgrade', 'Upgrade: websocket']);

const serverEnded = (x: Exchange, what: string): Promise<true> =>
  waitFor(() => (x.ended() ? (true as const) : undefined), { what, timeoutMs: scaled(5000) });

async function healthStatus(h: TerminalHarness): Promise<number> {
  const reply = await h.http('GET', routes.health.path, { cookie: null });
  return reply.status;
}

describe('CAW-88 an upgrade request that is pipelined behind another request', { timeout: scaled(30_000) }, () => {
  // the first request of each pair: a stream that never finishes, a short answer, a refusal
  const FIRST: readonly (readonly [string, string])[] = [
    ['the monitor stream', routes.stream.path],
    ['the health answer', routes.health.path],
    ['a refused terminal route', routes.terminalState.path],
  ];

  it.each(FIRST)(
    'TC-AUDSEC-01 behind %s: the server closes the connection, throws nothing and keeps no socket',
    async (_name, firstPath) => {
      const h = await startTerminalHarness();
      process.on('uncaughtException', record);

      const x = send(h.port, request(`GET ${firstPath}`, [hostOf(h)]) + upgradeRequest(h, '/x'));
      await serverEnded(x, 'the server to close the connection of the pipelined upgrade');

      expect(thrown).toEqual([]);
      expect(await healthStatus(h)).toBe(200);
      x.socket.destroy();
      // the leak check of the harness: a socket the server kept would hold `close()` and be named by it
      await h.close();
    },
  );

  it('TC-AUDSEC-01 sent after the head of a stream arrived: the same, and the stream is released', async () => {
    const h = await startTerminalHarness();
    process.on('uncaughtException', record);

    const x = send(h.port, request(`GET ${routes.stream.path}`, [hostOf(h)]));
    await waitFor(() => x.text().includes('event: hello'), { what: 'the stream', timeoutMs: scaled(5000) });
    x.socket.write(upgradeRequest(h, '/x'));
    await serverEnded(x, 'the server to close the connection of the late upgrade');

    expect(thrown).toEqual([]);
    expect(await healthStatus(h)).toBe(200);
    x.socket.destroy();
    await h.close();
  });

  it(
    'TC-AUDSEC-02 more of them than the server accepts connections leave it reachable and able to stop',
    { timeout: scaled(60_000) },
    async () => {
      const h = await startTerminalHarness();
      process.on('uncaughtException', record);
      const bytes = request(`GET ${routes.health.path}`, [hostOf(h)]) + upgradeRequest(h, '/x');

      const total = SERVER_LIMITS.maxConnections + 8;
      for (let at = 0; at < total; at += 16) {
        const batch = Array.from({ length: Math.min(16, total - at) }, () => send(h.port, bytes));
        await Promise.all(
          batch.map(async (x) => {
            // an answer or a close: either way the server has read the request before the client leaves
            await waitFor(() => x.text() !== '' || x.ended(), { what: 'an answer', timeoutMs: scaled(5000) });
            x.socket.destroy();
          }),
        );
      }

      await waitFor(async () => (await healthStatus(h).catch(() => 0)) === 200, {
        what: 'the server to answer a new connection',
        timeoutMs: scaled(5000),
      });
      expect(thrown).toEqual([]);
      await h.close();
    },
  );
});

describe('CAW-88 raw requests the browser would never send', { timeout: scaled(30_000) }, () => {
  const statusOf = async (h: TerminalHarness, bytes: string): Promise<{ status: string; code: string }> => {
    const x = send(h.port, bytes);
    await serverEnded(x, 'the answer');
    return {
      status: x.text().split('\r\n')[0]?.split(' ')[1] ?? '',
      code: /"code":"([a-z_]+)"/.exec(x.text())?.[1] ?? '',
    };
  };

  it('TC-AUDSEC-03 a Host that only resembles a loopback name with the port is 403 host_not_allowed', async () => {
    const h = await startTerminalHarness();
    const port = String(h.port);
    const HOSTS = [
      `localhost.:${port}`,
      `127.0.0.1.:${port}`,
      `127.0.0.1:${port}.`,
      `[::1]:${port}`,
      `[::ffff:127.0.0.1]:${port}`,
      '127.0.0.1',
      `evil@127.0.0.1:${port}`,
      `127.1:${port}`,
      `0.0.0.0:${port}`,
    ];
    for (const host of HOSTS) {
      const reply = await statusOf(h, request(`GET ${routes.health.path}`, [`Host: ${host}`, 'Connection: close']));
      expect(reply, host).toEqual({ status: '403', code: 'host_not_allowed' });
    }
    // a forwarded name never stands in for the Host, and HTTP/1.0 without one is refused too
    const forwarded = request(`GET ${routes.health.path}`, [
      `Host: evil.example:${port}`,
      `X-Forwarded-Host: 127.0.0.1:${port}`,
      'Connection: close',
    ]);
    expect(await statusOf(h, forwarded)).toEqual({ status: '403', code: 'host_not_allowed' });
    expect(await statusOf(h, `GET ${routes.health.path} HTTP/1.0\r\n\r\n`)).toEqual({
      status: '403',
      code: 'host_not_allowed',
    });
    // an absolute-form request line does not move the decision away from the Host header
    const absolute = request(`GET http://evil.example${routes.terminalState.path}`, [hostOf(h), 'Connection: close']);
    expect(await statusOf(h, absolute)).toEqual({ status: '401', code: 'access_required' });
  });

  it('TC-AUDSEC-04 hostile upgrade requests are answered or closed, and none is thrown out of the listener', async () => {
    const h = await startTerminalHarness();
    process.on('uncaughtException', record);
    const upgrade = ['Connection: Upgrade', 'Upgrade: websocket'];
    const cases: readonly (readonly [string, string])[] = [
      ['a broken percent escape in the name', upgradeRequest(h, '/api/v3/terminal/sessions/%ZZ/socket')],
      ['a NUL in the name', upgradeRequest(h, '/api/v3/terminal/sessions/a%00b/socket')],
      ['a body behind a POST', request('POST /api/v3/terminal/sessions', [hostOf(h), ...upgrade], '{"path":"x"}')],
      ['CONNECT', request(`CONNECT 127.0.0.1:${String(h.port)}`, [hostOf(h)])],
      ['two upgrade requests in one packet', upgradeRequest(h, '/x') + upgradeRequest(h, '/x')],
    ];
    for (const [name, bytes] of cases) {
      const x = send(h.port, bytes);
      await serverEnded(x, name);
      expect(x.text(), name).not.toContain(' 101 ');
      expect(x.text(), name).not.toContain(' 500 ');
    }
    expect(thrown).toEqual([]);
    expect(h.backend.spawns).toHaveLength(0);
    expect(await healthStatus(h)).toBe(200);
  });
});
