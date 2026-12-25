// The server boot on a real workspace, a real database, real named pipes and real sockets (01 4.4, 4.11, 4.13):
// T-LC-03 (every boot exit code, crafted), the happy path (127.0.0.1 only, token and state after the bind, port scan),
// T-LC-14 boot part (a killed server leaves state.json behind; the next boot says so and the database is intact), and the
// command line of the real entry. The database is the real one: it is created by the first boot.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect, createServer, type Server } from 'node:net';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  EMPTY_USER_SERVICES,
  createDaMemoryReader,
  createUserServices,
  defaultSkillDir,
  initWorkspace,
  openInstanceDb,
  openSqlite,
  pragmaValue,
  userRootOf,
  type RuntimeFactories,
} from '@mcs/engine';
import { FakePtyBackend } from '@mcs/engine/testing';
import { RUNTIME_VERSION, StateFileSchema, layoutRoutes, routes } from '@mcs/shared';
import {
  allocatePort,
  assertPortClosed,
  hermeticEnv,
  httpRequest,
  killAllTracked,
  makeJunction,
  spawnTracked,
  useTempDirs,
  waitFor,
} from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { bootServer, type BootInput, type BootResult, type RunningServer } from '../src/boot.ts';
import { controlAddress, requestControl } from '../src/control-channel.ts';
import { pageOrigin, postExchange, writeHeaders } from './terminal/helpers/auth.ts';
import { FAKE_FIRST_PID } from './terminal/helpers/terminal-harness.ts';

const makeTemp = useTempDirs();
const REAL_BOOT = fileURLToPath(new URL('../dist/boot.js', import.meta.url));
const REAL_MAIN = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const STAMP = {
  schemaVersion: 1,
  runtimeVersion: RUNTIME_VERSION,
  buildStamp: 'f'.repeat(64),
  codeStamp: 'abcdef0123',
  node: 'v24.0.0',
  builtAt: '2026-10-12T08:00:00.000Z',
};

interface Fixture {
  readonly root: string;
  readonly skillDir: string;
  readonly runtimeDir: string;
  readonly ws: string;
  readonly id: string;
  readonly env: Record<string, string>;
}

/** A skill folder (defaults and a build stamp), a repo with one initialised task, and a hermetic environment. */
async function fixture(
  o: { runtime?: Record<string, unknown>; stamp?: Record<string, unknown> | null } = {},
): Promise<Fixture> {
  const root = makeTemp('serve-boot').path;
  const skillDir = path.join(root, 'skill');
  const runtimeDir = path.join(skillDir, 'runtime');
  mkdirSync(path.join(skillDir, 'config'), { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });
  copyFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), path.join(skillDir, 'config', 'defaults.json'));
  writeFileSync(path.join(runtimeDir, 'defaults.json'), '{"schema_version": 1}\n');
  if (o.stamp !== null) writeFileSync(path.join(runtimeDir, '.mcs-build.json'), JSON.stringify(o.stamp ?? STAMP));
  const repo = path.join(root, 'repo');
  mkdirSync(repo);
  const id = randomUUID();
  const { ws } = await initWorkspace({
    repo,
    name: 'Demo',
    slug: 'demo',
    description: 'A synthetic task.',
    newId: () => id,
  });
  if (o.runtime !== undefined) {
    writeFileSync(path.join(ws.dir, 'runtime.json'), JSON.stringify({ schema_version: 1, ...o.runtime }));
  }
  return { root, skillDir, runtimeDir, ws: ws.dir, id, env: hermeticEnv(root) };
}

function argvOf(f: Fixture, port: number, extra: readonly string[] = []): string[] {
  return ['serve', `--mcs-instance=${f.id}`, `--instance-dir=${f.ws}`, `--port=${String(port)}`, ...extra];
}

const running: { server: RunningServer; port: number | null }[] = [];
const holders: Server[] = [];
afterEach(async () => {
  for (const { server } of running.splice(0)) {
    server.requestShutdown('stop');
    await server.closed;
  }
  for (const holder of holders.splice(0))
    await new Promise<void>((resolve) =>
      holder.close(() => {
        resolve();
      }),
    );
  await killAllTracked();
});

interface Boot {
  readonly result: BootResult;
  readonly stderr: string[];
}

async function boot(f: Fixture, port: number, over: Partial<BootInput> = {}): Promise<Boot> {
  const stderr: string[] = [];
  const result = await bootServer({
    argv: argvOf(f, port),
    env: f.env,
    runtimeDir: f.runtimeDir,
    stderr: (text) => stderr.push(text),
    ...over,
  });
  if (result.ok) running.push({ server: result.server, port: result.server.port });
  return { result, stderr };
}

async function booted(f: Fixture, port: number, over: Partial<BootInput> = {}): Promise<RunningServer> {
  const { result, stderr } = await boot(f, port, over);
  if (!result.ok) throw new Error(`boot failed with ${String(result.exitCode)}: ${result.message} ${stderr.join('')}`);
  return result.server;
}

async function occupy(port: number): Promise<void> {
  const holder = createServer();
  await new Promise<void>((resolve, reject) => {
    holder.once('error', reject);
    holder.listen({ port, host: '127.0.0.1' }, () => {
      resolve();
    });
  });
  holders.push(holder);
}

function failed(boot: Boot): { exitCode: number; message: string } {
  if (boot.result.ok) throw new Error('the boot was expected to fail');
  return { exitCode: boot.result.exitCode, message: boot.result.message };
}

/** Nobody answers on the control address any more. */
async function expectChannelFree(f: Fixture): Promise<void> {
  await expect(requestControl(controlAddress(f.id), { v: 1, op: 'identify' }, { timeoutMs: 1500 })).rejects.toThrow();
}

/** The first non-loopback IPv4 address of this machine, when it has one. */
const FOREIGN_ADDRESS = Object.values(networkInterfaces())
  .flat()
  .find((entry) => entry?.family === 'IPv4' && !entry.internal)?.address;

/** `connected`, or the error code of a connection attempt. */
function connectOutcome(host: string, port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      socket.destroy();
      resolve(error.code ?? 'error');
    });
  });
}

function exists(f: Fixture, ...segments: string[]): boolean {
  return existsSync(path.join(f.ws, ...segments));
}

function runtimeLog(f: Fixture): { event: string; level: string; [key: string]: unknown }[] {
  const file = path.join(f.ws, 'logs', 'runtime.log');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as { event: string; level: string });
}

describe('T-LC-03: every boot failure has its exit code (01 4.1, 4.4)', () => {
  it('17: a bad command line is a one-line message and nothing is started', async () => {
    const f = await fixture();
    const outcome = failed(await boot(f, 0, { argv: ['serve', `--mcs-instance=${f.id}`] }));
    expect(outcome.exitCode).toBe(17);
    expect(outcome.message).toContain('--instance-dir');
    await expectChannelFree(f);
    expect(exists(f, 'state.json')).toBe(false);
    expect(existsSync(path.join(f.ws, 'logs', 'runtime.log'))).toBe(false);
  });

  it('17: a folder without instance.json (a legacy-only workspace, or no workspace at all) is WORKSPACE_INVALID', async () => {
    const f = await fixture();
    rmSync(path.join(f.ws, 'instance.json'));
    expect(failed(await boot(f, await allocatePort())).exitCode).toBe(17);
    const missing = path.join(path.dirname(f.ws), 'no-such-task');
    const outcome = failed(await boot(f, await allocatePort(), { argv: argvOf({ ...f, ws: missing }, 18999) }));
    expect(outcome.exitCode).toBe(17);
  });

  it('17: a task folder that is a link is refused (a workspace never follows links)', async () => {
    const f = await fixture();
    const link = path.join(path.dirname(f.ws), 'linked');
    makeJunction(link, f.ws);
    expect(failed(await boot(f, 18999, { argv: argvOf({ ...f, ws: link }, 18999) })).exitCode).toBe(17);
  });

  it('11: the instance id of the command line is not the one of instance.json', async () => {
    const f = await fixture();
    const outcome = failed(await boot(f, 18999, { argv: argvOf({ ...f, id: randomUUID() }, 18999) }));
    expect(outcome.exitCode).toBe(11);
    expect(outcome.message.toLowerCase()).toContain('instance');
    await expectChannelFree(f);
    expect(exists(f, 'data', 'monitor.db')).toBe(false);
  });

  it('11: task.json names another folder than the one the server is asked to serve', async () => {
    const f = await fixture();
    const taskFile = path.join(f.ws, 'task.json');
    const task = JSON.parse(readFileSync(taskFile, 'utf8')) as Record<string, unknown>;
    writeFileSync(taskFile, JSON.stringify({ ...task, id: 'someone-else' }, null, 2));
    expect(failed(await boot(f, 18999)).exitCode).toBe(11);
  });

  it('11: the database belongs to another instance; it is never opened for writing or fixed', async () => {
    const f = await fixture();
    const dbFile = path.join(f.ws, 'data', 'monitor.db');
    openInstanceDb({
      path: dbFile,
      expectedInstanceId: randomUUID(),
      mode: 'serve',
      runtimeVersion: RUNTIME_VERSION,
    }).close();
    const before = readFileSync(dbFile);
    const outcome = failed(await boot(f, await allocatePort()));
    expect(outcome.exitCode).toBe(11);
    expect(Buffer.compare(readFileSync(dbFile), before)).toBe(0);
    await expectChannelFree(f);
  });

  it('12: another runtime holds the control channel: exit at once, and nothing of the instance is touched', async () => {
    const f = await fixture();
    const first = await booted(f, await allocatePort());
    const state = readFileSync(path.join(f.ws, 'state.json'));
    const token = readFileSync(path.join(f.ws, 'run', 'control.token'));
    const log = readFileSync(path.join(f.ws, 'logs', 'runtime.log'));
    const second = failed(await boot(f, await allocatePort()));
    expect(second.exitCode).toBe(12);
    expect(second.message).toMatch(/control|running|lock/i);
    expect(Buffer.compare(readFileSync(path.join(f.ws, 'state.json')), state)).toBe(0);
    expect(Buffer.compare(readFileSync(path.join(f.ws, 'run', 'control.token')), token)).toBe(0);
    expect(Buffer.compare(readFileSync(path.join(f.ws, 'logs', 'runtime.log')), log)).toBe(0);
    // the first runtime did not notice
    expect(await requestControl(controlAddress(f.id), { v: 1, op: 'identify' })).toMatchObject({
      ok: true,
      pid: process.pid,
      phase: 'ready',
    });
    expect(first.port).not.toBeNull();
  });

  it('12: two boots that start together: exactly one runs and the other exits 12 (the OS decides, not a pre-check)', async () => {
    const f = await fixture();
    const [first, second] = await Promise.all([boot(f, await allocatePort()), boot(f, await allocatePort())]);
    const outcomes = [first, second].map((boot) => (boot.result.ok ? 0 : boot.result.exitCode));
    expect(outcomes.sort()).toEqual([0, 12]);
  });

  it('13: no free port in base..base+portScan: the ports stay as they were, and no state or token is written', async () => {
    const f = await fixture({ runtime: { server: { portScan: 0 } } });
    const base = await allocatePort();
    await occupy(base);
    const outcome = failed(await boot(f, base));
    expect(outcome.exitCode).toBe(13);
    expect(outcome.message).toContain(String(base));
    expect(exists(f, 'state.json')).toBe(false);
    expect(exists(f, 'run', 'control.token')).toBe(false);
    await expectChannelFree(f);
    // the failed boot released the database: the next boot, on a free port, works
    const next = await allocatePort();
    expect((await booted(f, next)).port).toBe(next);
  });

  it('14: a database that cannot be opened is DB_ERROR, and the database is not replaced', async () => {
    const f = await fixture();
    const dbFile = path.join(f.ws, 'data', 'monitor.db');
    writeFileSync(
      dbFile,
      'this is not a database, only text that is long enough to look like a damaged file '.repeat(20),
    );
    const before = readFileSync(dbFile);
    expect(failed(await boot(f, await allocatePort())).exitCode).toBe(14);
    expect(Buffer.compare(readFileSync(dbFile), before)).toBe(0);
  });

  it('15: a database from a newer runtime is refused untouched', async () => {
    const f = await fixture();
    const dbFile = path.join(f.ws, 'data', 'monitor.db');
    openInstanceDb({ path: dbFile, expectedInstanceId: f.id, mode: 'serve', runtimeVersion: RUNTIME_VERSION }).close();
    const raw = openSqlite(dbFile, { readonly: false, fileMustExist: true, timeoutMs: 2000 });
    raw.exec(
      `INSERT INTO schema_migrations (version, name, checksum, applied_at, runtime_version, duration_ms) VALUES (99, 'future', '${'a'.repeat(64)}', 1, '9.9.9', 0)`,
    );
    raw.pragma('user_version = 99');
    raw.pragma('wal_checkpoint(TRUNCATE)');
    raw.close();
    expect(failed(await boot(f, await allocatePort())).exitCode).toBe(15);
    await expectChannelFree(f);
  });

  it('16: a database older than this runtime says to run the upgrade, and nothing is migrated', async () => {
    const f = await fixture();
    const dbFile = path.join(f.ws, 'data', 'monitor.db');
    openInstanceDb({ path: dbFile, expectedInstanceId: f.id, mode: 'serve', runtimeVersion: RUNTIME_VERSION }).close();
    const raw = openSqlite(dbFile, { readonly: false, fileMustExist: true, timeoutMs: 2000 });
    raw.exec('DELETE FROM schema_migrations');
    raw.pragma('user_version = 0');
    raw.pragma('wal_checkpoint(TRUNCATE)');
    raw.close();
    const outcome = failed(await boot(f, await allocatePort()));
    expect(outcome.exitCode).toBe(16);
    expect(outcome.message.toLowerCase()).toMatch(/upgrade|older/);
    const check = openSqlite(dbFile, { readonly: true, fileMustExist: true, timeoutMs: 2000 });
    expect(check.prepare('SELECT count(*) AS n FROM schema_migrations').get()).toEqual({ n: 0 });
    check.close();
  });

  it('18: a missing build stamp, a damaged one, and a stamp of another runtime version', async () => {
    for (const stamp of [null, { ...STAMP, runtimeVersion: '2.0.0' }]) {
      const f = await fixture({ stamp });
      const outcome = failed(await boot(f, await allocatePort()));
      expect(outcome.exitCode).toBe(18);
      expect(outcome.message).toContain('.mcs-build.json');
      await expectChannelFree(f);
      expect(exists(f, 'data', 'monitor.db')).toBe(false);
    }
    const damaged = await fixture();
    writeFileSync(path.join(damaged.runtimeDir, '.mcs-build.json'), '{ not json');
    expect(failed(await boot(damaged, await allocatePort())).exitCode).toBe(18);
  });

  it('10: a configuration that does not validate, with the reason on stderr and nothing started', async () => {
    const f = await fixture({ runtime: { server: { portScan: 1000 } } });
    const outcome = failed(await boot(f, await allocatePort()));
    expect(outcome.exitCode).toBe(10);
    expect(outcome.message).toMatch(/portScan|server/);
    await expectChannelFree(f);
    expect(exists(f, 'state.json')).toBe(false);
  });

  it('70: a failure while the runtime is created cleans up: no state, no token, no channel, the database is free', async () => {
    const f = await fixture();
    const outcome = failed(
      await boot(f, await allocatePort(), {
        factories: {
          createIngestService: () => {
            throw new Error('the ingest service could not be created');
          },
        },
      }),
    );
    expect(outcome.exitCode).toBe(70);
    await expectChannelFree(f);
    expect(exists(f, 'state.json')).toBe(false);
    expect(exists(f, 'run', 'control.token')).toBe(false);
    openInstanceDb({
      path: path.join(f.ws, 'data', 'monitor.db'),
      expectedInstanceId: f.id,
      mode: 'maintenance',
      runtimeVersion: RUNTIME_VERSION,
    }).close();
  });

  it('70: a component that fails to start stops the ones that started, and takes back state.json and the token', async () => {
    const f = await fixture();
    const stops: string[] = [];
    const outcome = failed(
      await boot(f, await allocatePort(), {
        factories: {
          createLifecycleSweeper: () => ({
            start: () => undefined,
            stop: () => {
              stops.push('sweeper');
              return Promise.resolve();
            },
            tickNow: () => Promise.resolve(),
          }),
          createDbScheduler: () => ({
            start: () => {
              throw new Error('the scheduler could not start');
            },
            stop: () => Promise.resolve(),
          }),
        },
      }),
    );
    expect(outcome.exitCode).toBe(70);
    expect(stops).toEqual(['sweeper']);
    expect(exists(f, 'state.json')).toBe(false);
    expect(exists(f, 'run', 'control.token')).toBe(false);
    await expectChannelFree(f);
  });
});

describe('a booted server (01 4.4 steps 9-11, 4.11)', () => {
  it('serves on the bound port, writes the token and state.json after the bind, and says ready', async () => {
    const f = await fixture();
    const base = await allocatePort();
    const server = await booted(f, base);
    expect(server.port).toBe(base);
    expect(server.url).toBe(`http://127.0.0.1:${String(base)}`);

    const health = await httpRequest(base, '/api/v3/health');
    expect(health.status).toBe(200);
    expect((JSON.parse(health.body) as { instanceId: string }).instanceId).toBe(f.id);
    expect((await httpRequest(base, '/api/health')).status).toBe(200);

    const token = readFileSync(path.join(f.ws, 'run', 'control.token'), 'utf8');
    expect(token).toMatch(/^[0-9a-f]{64}\n$/);

    const state = StateFileSchema.parse(JSON.parse(readFileSync(path.join(f.ws, 'state.json'), 'utf8')));
    expect(state).toMatchObject({
      pid: process.pid,
      port: base,
      url: `http://127.0.0.1:${String(base)}`,
      engine: 'node',
      instanceId: f.id,
      codeStamp: 'abcdef0123',
      runtimeVersion: RUNTIME_VERSION,
      task: 'demo',
      config: null,
      control: controlAddress(f.id),
    });
    expect(Object.keys(JSON.parse(readFileSync(path.join(f.ws, 'state.json'), 'utf8')) as object).slice(0, 7)).toEqual([
      'pid',
      'url',
      'port',
      'started',
      'version',
      'task',
      'config',
    ]);

    expect(await requestControl(controlAddress(f.id), { v: 1, op: 'identify' })).toEqual({
      v: 1,
      ok: true,
      op: 'identify',
      instanceId: f.id,
      pid: process.pid,
      phase: 'ready',
      runtimeVersion: RUNTIME_VERSION,
      codeStamp: 'abcdef0123',
      port: base,
      url: `http://127.0.0.1:${String(base)}`,
      startedAt: state.startedAt,
    });
    expect(runtimeLog(f).some((line) => line.event === 'runtime_ready' && line['port'] === base)).toBe(true);
    expect(server.ctx.process.phase()).toBe('ready');
  });

  it('passes --port and --log-level on: the configured level decides what the log keeps', async () => {
    const f = await fixture();
    const port = await allocatePort();
    const server = await booted(f, port, { argv: argvOf(f, port, ['--log-level=debug']) });
    expect(server.ctx.config.runtime.logLevel).toBe('debug');
    expect((await httpRequest(port, '/api/health')).status).toBe(200);
    await waitFor(() => runtimeLog(f).some((line) => line.event === 'http_request' && line.level === 'debug'), {
      what: 'a debug line of the access log',
    });
    expect(server.port).toBe(port);
  });

  it('scans upward from the configured port: base taken, the next free port within base+19 is used', async () => {
    const f = await fixture();
    const base = await allocatePort();
    await occupy(base);
    const server = await booted(f, base);
    expect(server.port).not.toBeNull();
    expect(server.port ?? 0).toBeGreaterThan(base);
    expect(server.port ?? 0).toBeLessThanOrEqual(base + 19);
    const state = JSON.parse(readFileSync(path.join(f.ws, 'state.json'), 'utf8')) as { port: number };
    expect(state.port).toBe(server.port);
  });

  it.skipIf(FOREIGN_ADDRESS === undefined)(
    'listens on 127.0.0.1 only: the same port on another address of this machine is refused',
    async () => {
      const server = await booted(await fixture(), await allocatePort());
      const port = server.port ?? 0;
      expect(await connectOutcome('127.0.0.1', port)).toBe('connected');
      expect(await connectOutcome(FOREIGN_ADDRESS ?? '', port)).toBe('ECONNREFUSED');
    },
  );

  it('answers a request for another Host name with a refusal (the guards of WP-17 are in front)', async () => {
    const f = await fixture();
    const server = await booted(f, await allocatePort());
    const reply = await httpRequest(server.port ?? 0, '/api/v3/health', { host: 'evil.example:80' });
    expect(reply.status).toBe(403);
    expect((JSON.parse(reply.body) as { error: { code: string } }).error.code).toBe('host_not_allowed');
  });

  it('says previousRunUnclean when state.json is left over from a run that died, and takes the file over', async () => {
    const f = await fixture();
    const leftover = {
      pid: 2_000_000_001,
      url: 'http://127.0.0.1:18000',
      port: 18000,
      started: 1_760_000_000.5,
      version: RUNTIME_VERSION,
      task: 'demo',
      config: null,
      schema_version: 1,
      engine: 'node',
      instanceId: f.id,
      runtimeVersion: RUNTIME_VERSION,
      codeStamp: 'abcdef0123',
    };
    writeFileSync(path.join(f.ws, 'state.json'), JSON.stringify(leftover));
    const server = await booted(f, await allocatePort());
    expect(server.ctx.process.previousRunUnclean).toBe(true);
    expect(runtimeLog(f).some((line) => line.event === 'previous_run_unclean')).toBe(true);
    expect((JSON.parse(readFileSync(path.join(f.ws, 'state.json'), 'utf8')) as { pid: number }).pid).toBe(process.pid);
  });

  it('says nothing unclean after a clean first start or a graceful stop', async () => {
    const f = await fixture();
    const first = await booted(f, await allocatePort());
    expect(first.ctx.process.previousRunUnclean).toBe(false);
    first.requestShutdown('stop');
    await first.closed;
    expect(exists(f, 'state.json')).toBe(false);
    const second = await booted(f, await allocatePort());
    expect(second.ctx.process.previousRunUnclean).toBe(false);
    expect(runtimeLog(f).filter((line) => line.event === 'previous_run_unclean')).toEqual([]);
  });
});

describe('T-LC-14 boot part: a server that was killed (01 4.13)', () => {
  /** A shim at `<runtime>/packages/server/dist/main.js` that runs the built boot with this fixture's runtime folder. */
  function shimFor(f: Fixture): string {
    const dist = path.join(f.runtimeDir, 'packages', 'server', 'dist');
    mkdirSync(dist, { recursive: true });
    const shim = path.join(dist, 'main.js');
    writeFileSync(
      shim,
      [
        `import { serveMain } from ${JSON.stringify(pathToFileURL(REAL_BOOT).href)};`,
        `process.exit(await serveMain({ argv: process.argv.slice(2), env: process.env, runtimeDir: ${JSON.stringify(f.runtimeDir)} }));`,
        '',
      ].join('\n'),
    );
    return shim;
  }

  it('leaves state.json and the token behind; the next boot reports it, takes the files over and finds the database intact', async () => {
    expect(existsSync(REAL_BOOT), 'build the runtime first (npm run build): the child runs dist/boot.js').toBe(true);
    const f = await fixture();
    const port = await allocatePort();
    const child = spawnTracked(process.execPath, [shimFor(f), ...argvOf(f, port)], { env: f.env });
    await waitFor(
      async () => {
        const reply = await requestControl(controlAddress(f.id), { v: 1, op: 'identify' }, { timeoutMs: 1000 });
        return reply.ok && reply.op === 'identify' && reply.phase === 'ready' ? reply : null;
      },
      { timeoutMs: 30_000, what: 'the child server to be ready' },
    );
    const live = JSON.parse(readFileSync(path.join(f.ws, 'state.json'), 'utf8')) as { pid: number };
    expect(live.pid).toBe(child.pid);

    child.kill();
    await child.exited;
    expect(exists(f, 'state.json'), 'a killed server cannot clean up').toBe(true);
    expect(exists(f, 'run', 'control.token')).toBe(true);
    await expectChannelFree(f);
    await assertPortClosed(port);

    const second = await booted(f, await allocatePort());
    expect(second.ctx.process.previousRunUnclean).toBe(true);
    expect(runtimeLog(f).some((line) => line.event === 'previous_run_unclean')).toBe(true);
    expect((JSON.parse(readFileSync(path.join(f.ws, 'state.json'), 'utf8')) as { pid: number }).pid).toBe(process.pid);
    expect(pragmaValue(second.ctx.db.driver, 'integrity_check')).toBe('ok');
  }, 90_000);
});

describe('the real entry (dist/main.js)', () => {
  it('prints the problem of a bad command line on stderr and exits 17', () => {
    expect(existsSync(REAL_MAIN), 'build the runtime first (npm run build)').toBe(true);
    const root = makeTemp('serve-main').path;
    const result = spawnSync(process.execPath, [REAL_MAIN, 'serve', '--bogus'], {
      cwd: root,
      env: hermeticEnv(root),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20_000,
    });
    expect(result.status).toBe(17);
    expect(result.stderr).toContain('--mcs-instance');
    expect(result.stdout).toBe('');
  }, 30_000);
});

// ---- the user instance (CAW-32, design 02 section 9) -----------------------------------------------------------------------------

/** The user instance of a temporary MCS_HOME, with `terminal.command` naming a file that exists (the scripted pty never runs it). */
async function userFixture(): Promise<Fixture & { readonly work: string }> {
  const root = makeTemp('serve-boot-user').path;
  const skillDir = path.join(root, 'skill');
  const runtimeDir = path.join(skillDir, 'runtime');
  mkdirSync(path.join(skillDir, 'config'), { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });
  copyFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), path.join(skillDir, 'config', 'defaults.json'));
  writeFileSync(path.join(runtimeDir, 'defaults.json'), '{"schema_version": 1}\n');
  writeFileSync(path.join(runtimeDir, '.mcs-build.json'), JSON.stringify(STAMP));
  const env = hermeticEnv(root);
  const userRoot = userRootOf(env);
  mkdirSync(userRoot, { recursive: true });
  const id = randomUUID();
  const { ws } = await initWorkspace({
    repo: userRoot,
    root: userRoot,
    name: 'Claude Agent Workspace',
    slug: 'user',
    kind: 'user',
    newId: () => id,
  });
  const command = path.join(root, process.platform === 'win32' ? 'fake-claude.exe' : 'fake-claude');
  writeFileSync(command, '', { mode: 0o755 });
  writeFileSync(path.join(ws.dir, 'runtime.json'), JSON.stringify({ schema_version: 1, terminal: { command } }));
  const work = path.join(root, 'work');
  mkdirSync(work);
  return { root, skillDir, runtimeDir, ws: ws.dir, id, env, work };
}

/** The scripted terminals of these tests, with pids that name no process: the real service signals them like real ones. */
function scriptedPtys(): FakePtyBackend {
  return new FakePtyBackend({ firstPid: FAKE_FIRST_PID });
}

/** The real user services over the scripted pty: the host, the access service, the folder service, no folder dialog. */
function realUserServices(root: string, backend = scriptedPtys()): RuntimeFactories['createUserServices'] {
  return (ctx, services) =>
    createUserServices(ctx, services, {
      terminal: { backend, env: () => ({}) },
      picker: null,
      folders: { daMemory: createDaMemoryReader({ dir: path.join(root, 'no-da-memory'), cacheMs: 0 }), homeDir: root },
    });
}

const tokenOf = (f: Fixture): string => readFileSync(path.join(f.ws, 'run', 'control.token'), 'utf8').trim();

/** The code of the control op `access` (what `caw open` asks for). */
async function mintedCode(f: Fixture): Promise<string> {
  const minted = await requestControl(
    controlAddress(f.id),
    { v: 1, op: 'access', instanceId: f.id, token: tokenOf(f) },
    { timeoutMs: 10_000 },
  );
  if (!minted.ok || minted.op !== 'access') throw new Error('the control op access did not answer a code');
  return minted.code;
}

/** The code exchanged over HTTP for the `<name>=<value>` cookie pair. */
async function signIn(f: Fixture, port: number): Promise<string> {
  const reply = await postExchange(port, await mintedCode(f));
  const cookie = reply.headers['set-cookie']?.split(';')[0];
  if (reply.status !== 200 || cookie === undefined) throw new Error(`the exchange answered ${String(reply.status)}`);
  return cookie;
}

function getWith(port: number, urlPath: string, headers: Record<string, string> = {}) {
  return httpRequest(port, urlPath, { headers });
}

function postWith(port: number, urlPath: string, cookie: string, body: unknown = {}) {
  return httpRequest(port, urlPath, {
    method: 'POST',
    headers: writeHeaders(cookie),
    origin: pageOrigin(port),
    body: JSON.stringify(body),
  });
}

describe('the user instance wires the terminal side (CAW-32, design 02 section 9)', () => {
  it('redeems the code of the control op over HTTP and serves the state, create and kill routes with the cookie', async () => {
    const f = await userFixture();
    const port = await allocatePort();
    const backend = scriptedPtys();
    await booted(f, port, { factories: { createUserServices: realUserServices(f.root, backend) } });

    const cookie = await signIn(f, port);
    expect(cookie).toMatch(/^caw_[0-9a-f]{8}=[A-Za-z0-9_-]{43}$/);
    expect((await getWith(port, routes.terminalState.path)).status).toBe(401);
    const stateOf = async () =>
      routes.terminalState.response.parse(
        JSON.parse((await getWith(port, routes.terminalState.path, { Cookie: cookie })).body),
      );
    const first = await stateOf();
    expect(first.capabilities.available).toBe(true);
    expect(first.sessions).toEqual([]);

    const created = await postWith(port, routes.terminalCreateSession.path, cookie, { path: f.work });
    expect(created.status).toBe(200);
    const session = routes.terminalCreateSession.response.parse(JSON.parse(created.body)).session;
    expect((await stateOf()).sessions.map((row) => row.name)).toEqual([session.name]);
    // the real tree kill stands behind the scripted pty, so its pid must name no process of this machine
    expect(backend.last?.pid).toBe(FAKE_FIRST_PID);

    const killed = await postWith(port, routes.terminalKillSession.path.replace(':name', session.name), cookie);
    expect(killed.status).toBe(200);
    expect((await stateOf()).sessions).toEqual([]);
  });

  it('serves the folder routes with the cookie only, and the reader routes also with the control token as a Bearer value', async () => {
    const f = await userFixture();
    const port = await allocatePort();
    await booted(f, port, { factories: { createUserServices: realUserServices(f.root) } });
    const cookie = await signIn(f, port);
    const bearer = { Authorization: `Bearer ${tokenOf(f)}` };

    expect((await getWith(port, routes.listFolders.path)).status).toBe(401);
    expect((await getWith(port, routes.listFolders.path, { Cookie: cookie })).status).toBe(200);
    expect((await getWith(port, routes.listFolders.path, bearer)).status).toBe(401);

    const reader = routes.listToolCalls.path;
    expect((await getWith(port, reader)).status).toBe(401);
    expect((await getWith(port, reader, { Cookie: cookie })).status).toBe(200);
    expect((await getWith(port, reader, bearer)).status).toBe(200);
    expect((await getWith(port, reader, { Authorization: `Bearer ${'0'.repeat(64)}` })).status).toBe(401);
    // what carries no transcript stays open to local clients
    expect((await getWith(port, routes.health.path)).status).toBe(200);
  });

  it('accepts the control token of this boot as the Bearer value even when the access service has no token source of its own', async () => {
    const f = await userFixture();
    const port = await allocatePort();
    const factory: RuntimeFactories['createUserServices'] = (ctx, services) => {
      const real = realUserServices(f.root)(ctx, services);
      const service = real.accessService;
      // a hand-built access service, as a test makes one: its own check never knows the token
      return {
        ...real,
        accessService: service === undefined || service === null ? null : { ...service, verifyBearer: () => false },
      };
    };
    await booted(f, port, { factories: { createUserServices: factory } });
    const reader = routes.listToolCalls.path;
    expect((await getWith(port, reader, { Authorization: `Bearer ${tokenOf(f)}` })).status).toBe(200);
    expect((await getWith(port, reader, { Authorization: `Bearer ${'1'.repeat(64)}` })).status).toBe(401);
  });

  it('mounts nothing on a task instance: every auth, terminal and folder path is a 404 or 405, folders included (TC-SEC-60)', async () => {
    const task = await fixture();
    const port = await allocatePort();
    await booted(task, port);
    const paths = [
      routes.authSession.path,
      routes.authExchange.path,
      routes.authLogout.path,
      routes.terminalState.path,
      routes.terminalEvents.path,
      routes.terminalCreateSession.path,
      routes.terminalPickFolder.path,
      routes.terminalResume.path,
      routes.terminalKillSession.path.replace(':name', 'demo-1'),
      routes.terminalSocket.path.replace(':name', 'demo-1'),
      routes.listFolders.path,
      routes.addFolder.path,
      routes.removeFolder.path.replace(':key', 'demo'),
      routes.sessionResume.path.replace(':sessionId', randomUUID()),
      layoutRoutes.layoutGet.path,
      layoutRoutes.layoutSettings.path,
      '/api/v3/folders/demo/remove/extra',
      '/api/v3/terminal',
      '/api/v3/terminal/',
      '/api/v3/terminal/sessions/',
    ];
    const cookie = `caw_${task.id.slice(0, 8)}=${'A'.repeat(43)}`;
    for (const url of paths) {
      for (const method of ['GET', 'POST']) {
        const reply = await httpRequest(port, url, {
          method,
          headers: writeHeaders(cookie),
          origin: pageOrigin(port),
          ...(method === 'POST' ? { body: '{}' } : {}),
        });
        expect([404, 405], `${method} ${url}`).toContain(reply.status);
        expect(JSON.parse(reply.body) as { error: { code: string } }, `${method} ${url}`).toMatchObject({
          error: { code: reply.status === 404 ? 'route_not_found' : 'method_not_allowed' },
        });
      }
    }
    // a task instance serves its reader routes open, as it always did
    expect((await getWith(port, routes.listToolCalls.path)).status).toBe(200);
  });

  it('does not start a user instance whose services have no access service: exit 70, and nothing is left behind', async () => {
    const f = await userFixture();
    const port = await allocatePort();
    const stderr: string[] = [];
    const result = await bootServer({
      argv: argvOf(f, port),
      env: f.env,
      runtimeDir: f.runtimeDir,
      stderr: (text) => stderr.push(text),
      factories: { createUserServices: () => ({ ...EMPTY_USER_SERVICES, accessService: null }) },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.exitCode).toBe(70);
    expect(stderr.join('')).toContain('no access service');
    expect(exists(f, 'state.json')).toBe(false);
    expect(exists(f, 'run', 'control.token')).toBe(false);
    await expectChannelFree(f);
    await assertPortClosed(port);
  });

  it('does not start either when hand-built services leave the access service out altogether', async () => {
    const f = await userFixture();
    const port = await allocatePort();
    const result = await bootServer({
      argv: argvOf(f, port),
      env: f.env,
      runtimeDir: f.runtimeDir,
      stderr: () => undefined,
      factories: {
        createUserServices: () => ({
          census: EMPTY_USER_SERVICES.census,
          access: null,
          components: [],
        }),
      },
    });
    expect(result.ok ? 0 : result.exitCode).toBe(70);
  });

  it('starts a user instance with no terminal host: the state says why and the create route answers terminal_unavailable', async () => {
    const f = await userFixture();
    const port = await allocatePort();
    await booted(f, port, {
      factories: {
        createUserServices: (ctx, services) => ({ ...realUserServices(f.root)(ctx, services), terminal: null }),
      },
    });
    const cookie = await signIn(f, port);
    const state = routes.terminalState.response.parse(
      JSON.parse((await getWith(port, routes.terminalState.path, { Cookie: cookie })).body),
    );
    expect(state.capabilities.available).toBe(false);
    expect(state.sessions).toEqual([]);
    const created = await postWith(port, routes.terminalCreateSession.path, cookie, { path: f.work });
    expect(JSON.parse(created.body)).toMatchObject({ error: { code: 'terminal_unavailable' } });
    // a layout needs no terminal: its routes are mounted all the same, with no session to bind
    const slots = await getWith(port, layoutRoutes.layoutSlots.path, { Cookie: cookie });
    expect(JSON.parse(slots.body)).toEqual({ slots: {} });
  });

  it('spends a code once and ends the cookie at logout', async () => {
    const f = await userFixture();
    const port = await allocatePort();
    await booted(f, port, { factories: { createUserServices: realUserServices(f.root) } });
    const code = await mintedCode(f);
    const first = await postExchange(port, code);
    const cookie = first.headers['set-cookie']?.split(';')[0] ?? '';
    expect(first.status).toBe(200);
    expect((await postExchange(port, code)).status).toBe(401);
    expect((await postWith(port, routes.authLogout.path, cookie)).status).toBe(200);
    expect((await getWith(port, routes.terminalState.path, { Cookie: cookie })).status).toBe(401);
  });
});

/** The first `control` frame of the event feed of the app. */
function controlFrameOf(port: number, cookie: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path: routes.terminalEvents.path, headers: { Cookie: cookie }, agent: false },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          text += chunk;
          const data = /^event: control\ndata: (.*)\n\n/m.exec(text)?.[1];
          if (data === undefined) return;
          req.destroy();
          resolve(JSON.parse(data));
        });
      },
    );
    req.setTimeout(10_000, () => req.destroy(new Error('no control frame')));
    req.on('error', reject);
    req.end();
  });
}

/** A booted user instance with one terminal of the person, control on and a grant that may watch it. */
async function grantedInstance() {
  const f = await userFixture();
  const port = await allocatePort();
  const server = await booted(f, port, { factories: { createUserServices: realUserServices(f.root) } });
  const cookie = await signIn(f, port);
  const created = await postWith(port, routes.terminalCreateSession.path, cookie, { path: f.work });
  const { name } = routes.terminalCreateSession.response.parse(JSON.parse(created.body)).session;
  const state = async () =>
    routes.controlState.response.parse(
      JSON.parse((await getWith(port, routes.controlState.path, { Cookie: cookie })).body),
    );
  const grant = async (): Promise<string> => {
    expect((await postWith(port, routes.controlSetMode.path, cookie, { mode: 'on' })).status).toBe(200);
    const made = await postWith(port, routes.controlCreateGrant.path, cookie, {
      label: 'script',
      verbs: ['observe'],
      folders: [],
      named: [name],
      ttlSeconds: 3600,
      budgets: { maxChildren: 0, maxLive: 0, maxPrompts: 0, promptsPerMinute: 1 },
      allowUnpromptedChildren: false,
    });
    expect(made.status, made.body).toBe(200);
    return routes.controlCreateGrant.response.parse(JSON.parse(made.body)).bearer;
  };
  const asAgent = (bearer: string, urlPath: string) =>
    httpRequest(port, urlPath, { headers: { Authorization: `Bearer ${bearer}` }, timeoutMs: 30_000 });
  return { f, port, server, cookie, name, state, grant, asAgent };
}

const channelOp = (f: Fixture, op: 'control-status' | 'control-pause') =>
  requestControl(controlAddress(f.id), { v: 1, op, instanceId: f.id, token: tokenOf(f) }, { timeoutMs: 10_000 });

describe('TC-CTL-89 the user instance wires agent control (CAW-100, design 6.4)', () => {
  it('serves the control routes, the control frame and the two channel ops, off until a person turns it on', async () => {
    const s = await grantedInstance();
    expect((await s.state()).mode).toBe('off');
    expect(await controlFrameOf(s.port, s.cookie)).toMatchObject({ mode: 'off', grants: [] });
    expect((await s.asAgent(`cawg_${'A'.repeat(43)}`, routes.controlWhoami.path)).status).toBe(403);
    expect(await channelOp(s.f, 'control-status')).toMatchObject({ ok: true, mode: 'off', grants: 0 });

    const bearer = await s.grant();
    const me = await s.asAgent(bearer, routes.controlWhoami.path);
    expect(me.status, me.body).toBe(200);
    const listed = await s.asAgent(bearer, routes.controlSessions.path);
    expect(routes.controlSessions.response.parse(JSON.parse(listed.body)).sessions).toMatchObject([
      { name: s.name, role: 'named' },
    ]);
    expect(await channelOp(s.f, 'control-status')).toMatchObject({ ok: true, mode: 'on', grants: 1 });
    // the access code that signed this page in is a line of the audit, also though control was off then
    const audit = await getWith(s.port, routes.controlAudit.path, { Cookie: s.cookie });
    expect(routes.controlAudit.response.parse(JSON.parse(audit.body)).lines.map((line) => line.verb)).toContain(
      'access_code',
    );

    expect(await channelOp(s.f, 'control-pause')).toEqual({ v: 1, ok: true, op: 'control-pause', mode: 'paused' });
    expect(await s.state()).toMatchObject({ mode: 'paused', grants: [] });
    expect((await s.asAgent(bearer, routes.controlWhoami.path)).status).toBe(403);
  });

  it('answers a wait that is under way before the server closes, at a shutdown', async () => {
    const s = await grantedInstance();
    const bearer = await s.grant();
    const waiting = s.asAgent(
      bearer,
      `${routes.controlWait.path.replace(':name', s.name)}?until=ended&timeoutMs=60000`,
    );
    await waitFor(async () => ((await s.state()).grants[0]?.used.uses ?? 0) >= 1, {
      what: 'the wait to be admitted',
    });
    s.server.requestShutdown('stop');
    const reply = await waiting;
    expect(reply.status, reply.body).toBe(403);
    expect(JSON.parse(reply.body)).toMatchObject({ error: { code: 'control_disabled' } });
    expect((await s.server.closed).deadlineExceededAtStep).toBeNull();
    await assertPortClosed(s.port);
  });

  it('mounts nothing of agent control on a task instance: every control path is 404 (TC-SEC-98)', async () => {
    const task = await fixture();
    const port = await allocatePort();
    await booted(task, port);
    const control = Object.values(routes).filter((route) => /^\/api\/v3\/(terminal\/)?control\//.test(route.path));
    expect(control).toHaveLength(17);
    for (const route of control) {
      const url = route.path.replace(':id', 'g_0123456789ab').replace(':name', 'demo-1');
      const reply = await httpRequest(port, url, {
        method: route.method,
        headers: { ...writeHeaders(), Authorization: `Bearer cawg_${'A'.repeat(43)}` },
        ...(route.method === 'POST' ? { body: '{}' } : {}),
      });
      expect(reply.status, `${route.method} ${url}`).toBe(404);
      expect(JSON.parse(reply.body), url).toMatchObject({ error: { code: 'route_not_found' } });
    }
    for (const op of ['control-status', 'control-pause'] as const) {
      expect(await channelOp(task, op)).toEqual({ v: 1, ok: false, error: 'UNSUPPORTED' });
    }
  });
});
