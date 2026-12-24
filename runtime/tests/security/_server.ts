// Shared setup of the security suite (05 section 5.6): real servers (the built CLI and server, the user instance, the
// committed bundle), raw HTTP over a socket for requests that no client library will send, and the checks every file repeats.
// Every instance lives in a temp root with the hermetic environment (`MCS_HOME`, `CLAUDE_CONFIG_DIR` and `HOME` in the temp
// root, hooks off) on a port of the test range; nothing reads or writes a real workspace or a real Claude home.
//
// A file that uses it calls `afterAll(closeAll)`: every instance is stopped, what is left is killed and the temp roots are
// removed.
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { StateFileSchema, type ErrorCode } from '@mcs/shared';
import {
  allocatePort,
  assertPortClosed,
  buildRepo,
  createUserSandbox,
  hermeticEnv,
  httpRequest,
  killAllTracked,
  makeTempDir,
  runCli,
  startInstance,
  waitFor,
  type TempDir,
  type UserInstance,
  type UserSandbox,
} from '@mcs/testkit';
import { expect } from 'vitest';

const run = promisify(execFile);

/** `<runtime>/`: this file sits in `tests/security`, two levels below it. */
const RUNTIME_DIR = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]$/, '');
/** The skill folder of the checkout, with the committed bundle. */
const SKILL_DIR = join(RUNTIME_DIR, '..', 'skills', 'monitoring-claude-sessions');

/** A start on a loaded machine; the hooks of the security files use it. */
export const START_TIMEOUT_MS = 120_000;

const SLUG = 'demo';

const temps: TempDir[] = [];
const stops: (() => Promise<void>)[] = [];

/** A temp root that `closeAll` removes. */
export function tempRoot(purpose: string): string {
  const temp = makeTempDir(purpose);
  temps.push(temp);
  return temp.path;
}

/** Stops what this file started, kills what is left, removes the temp roots. A failed stop is reported after the rest ran. */
export async function closeAll(): Promise<void> {
  const failures: unknown[] = [];
  for (const stop of stops.splice(0).reverse()) {
    try {
      await stop();
    } catch (error) {
      failures.push(error);
    }
  }
  try {
    await killAllTracked();
  } catch (error) {
    failures.push(error);
  }
  for (const temp of temps.splice(0)) {
    try {
      temp.remove();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, 'closeAll: the teardown of the security suite failed');
}

// ---- instances ---------------------------------------------------------------------------------------------------------------------

export interface TaskHome {
  readonly root: string;
  readonly repo: string;
  /** `<repo>/.claude/monitor/tasks/demo`. */
  readonly ws: string;
  readonly env: Record<string, string>;
  readonly mcsHome: string;
  readonly claudeHome: string;
  /** The port of the next start; after `startTask` the one the server listens on. */
  port: number;
  readonly instanceId: string;
  /** `mcs <args> --repo <repo>` with the hermetic environment. */
  mcs(args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }>;
}

function instanceIdOf(workspace: string): string {
  const parsed: unknown = JSON.parse(readFileSync(join(workspace, 'instance.json'), 'utf8'));
  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    'instanceId' in parsed &&
    typeof parsed.instanceId === 'string'
  ) {
    return parsed.instanceId;
  }
  throw new Error('instance.json has no instanceId');
}

/**
 * One initialised workspace that is not started. `prepare` runs before `init`: it writes what the first command should find
 * and may add to the environment of every later one.
 */
export async function initTask(
  purpose: string,
  prepare?: (root: string, env: Record<string, string>) => void,
): Promise<TaskHome> {
  const root = tempRoot(purpose);
  const env = hermeticEnv(root);
  const mcsHome = env['MCS_HOME'] ?? '';
  const claudeHome = env['CLAUDE_CONFIG_DIR'] ?? '';
  mkdirSync(env['HOME'] ?? '', { recursive: true });
  const { repo } = buildRepo(join(root, 'repo'));
  prepare?.(root, env);
  const port = await allocatePort();
  const mcs: TaskHome['mcs'] = (args) => runCli([...args, '--repo', repo], { mcsHome, env, cwd: root });
  const made = await mcs(['init', '--name', 'FIXTURE security', '--slug', SLUG, '--port', String(port)]);
  if (made.code !== 0) throw new Error(`init exited ${String(made.code)}: ${made.stderr || made.stdout}`);
  const scan = await mcs(NO_PORT_SCAN);
  if (scan.code !== 0) throw new Error(`configure exited ${String(scan.code)}: ${scan.stderr || scan.stdout}`);
  const ws = join(repo, '.claude', 'monitor', 'tasks', SLUG);
  return { root, repo, ws, env, mcsHome, claudeHome, port, instanceId: instanceIdOf(ws), mcs };
}

/** A server takes its port or fails: without this it would bind the next free one, where no check expects it. */
const NO_PORT_SCAN = ['configure', '--task', SLUG, '--set', 'server.portScan=0', '--reason', 'security suite'];

/** Other test runs share the machine, so a port can be taken between its allocation and the start. */
const START_ATTEMPTS = 5;

/** True when a start failed because its port could not be bound: then another port is worth a try. */
function portWasTaken(attempt: number, error: unknown): boolean {
  return attempt < START_ATTEMPTS && String(error).includes('PORT_EXHAUSTED');
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * The failure of a stop, thrown again unless it is only about the port: a port that is in use although the server process
 * of this file is gone belongs to another test run of this machine. `pid` undefined (no start succeeded): always thrown.
 */
function rethrowStopFailure(error: unknown, pid: number | undefined): void {
  if (!String(error).includes('is still in use') || pid === undefined || alive(pid)) throw error;
}

/** `mcs start` of the workspace, health 200; `closeAll` stops it. `task.port` is the port it listens on afterwards. */
export async function startTask(task: TaskHome): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const handle = await startInstance({ repo: task.repo, slug: SLUG, env: task.env }, { port: task.port });
      stops.push(async () => {
        try {
          await handle.stop();
        } catch (error) {
          rethrowStopFailure(error, handle.pid);
        }
      });
      return;
    } catch (error) {
      if (!portWasTaken(attempt, error)) throw error;
      task.port = await allocatePort();
    }
  }
}

/**
 * A started user instance of a sandbox of its own (the harness stops it at the end). `prepare` writes what the instance
 * should find when it starts; `env` is added for the start, and so for the server.
 */
export async function startUser(
  purpose: string,
  prepare?: (sandbox: UserSandbox) => void,
  env?: Readonly<Record<string, string>>,
): Promise<UserInstance> {
  for (let attempt = 1; ; attempt += 1) {
    const sandbox = await createUserSandbox({ purpose });
    prepare?.(sandbox);
    try {
      return await sandbox.start(env === undefined ? {} : { env });
    } catch (error) {
      if (!portWasTaken(attempt, error)) throw error;
      // its cleanup reports the port of the other run as still in use
      await sandbox.destroy().catch(() => undefined);
    }
  }
}

export interface BundledServer {
  readonly port: number;
  /** The copy of the skill folder the server runs from. */
  readonly skillDir: string;
  readonly env: Record<string, string>;
}

/**
 * The server a user gets: the committed skill folder copied to a temp root and started through its own launcher
 * (`scripts/mcs.mjs`, bundle mode). Nothing of the checkout's `dist/` runs in that process.
 */
export async function startBundled(): Promise<BundledServer> {
  const root = tempRoot('sec-bundle');
  const env = hermeticEnv(root);
  mkdirSync(env['HOME'] ?? '', { recursive: true });
  const skillDir = join(root, 'skill');
  cpSync(SKILL_DIR, skillDir, { recursive: true });
  const { repo } = buildRepo(join(root, 'repo'));
  let port = await allocatePort();
  const mcs = (args: readonly string[]) =>
    run(process.execPath, [join(skillDir, 'scripts', 'mcs.mjs'), ...args, '--repo', repo], {
      cwd: root,
      env,
      windowsHide: true,
      timeout: 90_000,
    });
  await mcs(['init', '--name', 'FIXTURE bundled', '--slug', SLUG, '--port', String(port)]);
  await mcs(NO_PORT_SCAN);
  const server: { pid?: number } = {};
  stops.push(async () => {
    await mcs(['stop', '--task', SLUG]);
    try {
      await assertPortClosed(port);
    } catch (error) {
      rethrowStopFailure(error, server.pid);
    }
  });
  for (let attempt = 1; ; attempt += 1) {
    try {
      await mcs(['start', '--task', SLUG, '--port', String(port)]);
      break;
    } catch (error) {
      if (!portWasTaken(attempt, error)) throw error;
      port = await allocatePort();
    }
  }
  // read now: the stop removes state.json
  server.pid = readState(join(repo, '.claude', 'monitor', 'tasks', SLUG)).pid;
  await waitFor(async () => (await httpRequest(port, '/api/v3/health')).status === 200, {
    what: `health of the bundled server on port ${String(port)}`,
    timeoutMs: 30_000,
    intervalMs: 100,
  });
  return { port, skillDir, env };
}

function readState(workspace: string) {
  return StateFileSchema.parse(JSON.parse(readFileSync(join(workspace, 'state.json'), 'utf8')));
}

/** `state.json` of a started task. */
export function stateOf(task: Pick<TaskHome, 'ws'>): { port: number; url: string } {
  const state = readState(task.ws);
  return { port: state.port, url: state.url };
}

// ---- raw HTTP ------------------------------------------------------------------------------------------------------------------------

export interface RawReply {
  /** 0 when the server closed the connection without an answer. */
  readonly status: number;
  /** Lower-case names; repeated headers are joined with ", ". */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

function decodeChunked(text: string): string {
  let rest = text;
  let out = '';
  for (;;) {
    const end = rest.indexOf('\r\n');
    if (end < 0) return out;
    const size = Number.parseInt(rest.slice(0, end), 16);
    if (!Number.isFinite(size) || size <= 0) return out;
    out += rest.slice(end + 2, end + 2 + size);
    rest = rest.slice(end + 2 + size + 2);
  }
}

function parseReply(text: string): RawReply {
  const split = text.indexOf('\r\n\r\n');
  if (split < 0) return { status: 0, headers: {}, body: text };
  const [first = '', ...lines] = text.slice(0, split).split('\r\n');
  const headers: Record<string, string> = {};
  for (const line of lines) {
    const colon = line.indexOf(':');
    const name = line.slice(0, colon).toLowerCase();
    const value = line.slice(colon + 1).trim();
    headers[name] = headers[name] === undefined ? value : `${headers[name]}, ${value}`;
  }
  const body = text.slice(split + 4);
  return {
    status: Number(first.split(' ')[1] ?? '0'),
    headers,
    body: headers['transfer-encoding'] === 'chunked' ? decodeChunked(body) : body,
  };
}

/** Writes `bytes` on a new connection and reads until the server closes it. */
export function rawExchange(port: number, bytes: string, timeoutMs = 20_000): Promise<RawReply> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    // a reset after the answer (the server closed with a part of the request unread) still has the answer
    socket.on('error', () => undefined);
    socket.once('close', () => {
      resolve(parseReply(Buffer.concat(chunks).toString('utf8')));
    });
    // an idle limit: a server that never closes fails the test instead of hanging it
    socket.setTimeout(timeoutMs, () => {
      reject(new Error(`rawExchange: the server did not close within ${String(timeoutMs)} ms`));
      socket.destroy();
    });
    socket.once('connect', () => {
      socket.write(bytes);
    });
  });
}

export interface RawRequest {
  readonly method?: string;
  readonly path: string;
  /** The `Host` value; `null`: no `Host` line. Default `127.0.0.1:<port>`. */
  readonly host?: string | null;
  /** Sent in this order, names as written, a name may repeat. */
  readonly headers?: readonly (readonly [string, string])[];
  readonly body?: string;
  readonly version?: '1.0' | '1.1';
}

/** One request written byte for byte: nothing is normalised, added (but `Connection: close`) or merged. */
export function rawRequest(port: number, request: RawRequest): Promise<RawReply> {
  const lines = [`${request.method ?? 'GET'} ${request.path} HTTP/${request.version ?? '1.1'}`];
  if (request.host !== null) lines.push(`Host: ${request.host ?? `127.0.0.1:${String(port)}`}`);
  for (const [name, value] of request.headers ?? []) lines.push(`${name}: ${value}`);
  const sized = (request.headers ?? []).some(([name]) => /^(content-length|transfer-encoding)$/i.test(name));
  if (request.body !== undefined && !sized) lines.push(`Content-Length: ${String(Buffer.byteLength(request.body))}`);
  lines.push('Connection: close', '', request.body ?? '');
  return rawExchange(port, lines.join('\r\n'));
}

// ---- the envelope --------------------------------------------------------------------------------------------------------------------

/**
 * The reply is the uniform error envelope (03 5.2): the status, the code, exactly `code`, `message`, `requestId` and an
 * optional `details`, and no stack. Returns the message.
 */
export function expectRefusal(reply: { status: number; body: string }, status: number, code: ErrorCode): string {
  expect(reply.status, reply.body).toBe(status);
  const parsed: unknown = JSON.parse(reply.body);
  expect(Object.keys(parsed as object)).toEqual(['error']);
  const { error } = parsed as { error: Record<string, unknown> };
  expect(Object.keys(error).filter((key) => key !== 'details')).toEqual(['code', 'message', 'requestId']);
  expect(error['code']).toBe(code);
  expect(reply.body).not.toMatch(/\n\s+at |node:internal|[.]ts:[0-9]|[.]js:[0-9]/);
  return String(error['message']);
}

/** No `Access-Control-*` header: a page of another origin can never read an answer or pass a preflight. */
export function expectNoCors(reply: { headers: Readonly<Record<string, string>> }): void {
  expect(Object.keys(reply.headers).filter((name) => name.startsWith('access-control-'))).toEqual([]);
}

// ---- the listen address ----------------------------------------------------------------------------------------------------------------

/** True when a TCP connection to `host:port` is accepted. */
export function connects(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 2000 });
    const end = (accepted: boolean): void => {
      socket.destroy();
      resolve(accepted);
    };
    socket.once('connect', () => {
      end(true);
    });
    socket.once('timeout', () => {
      end(false);
    });
    socket.once('error', () => {
      end(false);
    });
  });
}

/**
 * The addresses of this machine that are not `127.0.0.1`: the second loopback address (Windows and Linux route all of
 * 127/8, so a wildcard bind answers there even without a network), `::1` and every address of a network interface.
 */
export function otherAddresses(): string[] {
  const found = ['::1'];
  if (process.platform === 'win32' || process.platform === 'linux') found.push('127.0.0.2');
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      // a link-local IPv6 address needs a zone and is not reachable by this form
      if (!address.internal && !address.address.toLowerCase().startsWith('fe80:')) found.push(address.address);
    }
  }
  return found;
}
