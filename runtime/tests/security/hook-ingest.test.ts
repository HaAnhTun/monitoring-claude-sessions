// SEC-10, SEC-11 and SEC-25 (05 section 5.6, S-ING) with the real hook handler: what it sends is a data-free nudge, a nudge
// only makes the server read its own spool, the handler never gets in the way of Claude Code (exit 0, silent, fast) and
// secrets are gone before a line reaches the spool.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingHttpHeaders } from 'node:http';
import { createServer as createTcpServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';

import { routeKey, type HookRouteV1 } from '@mcs/shared/protocol';
import {
  CANARY,
  allocatePort,
  buildRepo,
  buildTaskWorkspace,
  hookPayload,
  httpRequest,
  runHookHandler,
  scanFilesFor,
  snapshotTree,
  waitFor,
  type HookEventName,
} from '@mcs/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { START_TIMEOUT_MS, closeAll, initTask, rawRequest, startTask, tempRoot, type TaskHome } from './_server.ts';

const PERF = Number(process.env['MCS_PERF_FACTOR'] ?? '1') || 1;
const INSTANCE = '6a0f3c1e-1b2c-4d3e-8f40-0123456789ab';
const SESSION = '11111111-2222-4333-8444-555555555555';

const forward = (path: string): string => path.replaceAll('\\', '/');

afterAll(closeAll, START_TIMEOUT_MS);

interface Routed {
  readonly root: string;
  readonly mcsHome: string;
  readonly workspace: string;
  /** Runs the real handler for one event of the routed session. */
  fire(
    event: HookEventName,
    extra?: Record<string, unknown>,
    env?: Record<string, string>,
  ): ReturnType<typeof runHookHandler>;
  /** The bytes of every spool segment, as text. */
  spool(): string;
}

/** A temp `MCS_HOME` with one running route whose monitor, by its `state.json`, listens on `port`. */
function routed(port: number): Routed {
  const root = tempRoot('sec-hook');
  const { repo } = buildRepo(join(root, 'repo'));
  const workspace = forward(
    buildTaskWorkspace(repo, { slug: 'task-a', config: {}, instance: { instanceId: INSTANCE } }),
  );
  writeFileSync(join(workspace, 'state.json'), JSON.stringify({ instanceId: INSTANCE, engine: 'node', port }));
  const transcripts = forward(join(root, 'claude', 'projects', 'proj'));
  mkdirSync(transcripts, { recursive: true });
  const mcsHome = join(root, 'mcs-home');
  mkdirSync(join(mcsHome, 'routes'), { recursive: true });
  const route: HookRouteV1 = {
    v: 1,
    instanceId: INSTANCE,
    workspace,
    spoolDir: `${workspace}/data/spool`,
    stateFile: `${workspace}/state.json`,
    enabled: true,
    match: { transcriptsDirs: [routeKey(transcripts)], sessionIds: [] },
    stoppedAt: null,
    spoolUntil: null,
    updatedAt: Date.now(),
  };
  writeFileSync(join(mcsHome, 'routes', `${INSTANCE}.json`), JSON.stringify(route));
  const base = { sessionId: SESSION, cwd: forward(repo), transcriptPath: `${transcripts}/${SESSION}.jsonl` };
  return {
    root,
    mcsHome,
    workspace,
    fire: (event, extra = {}, env = {}) =>
      runHookHandler(hookPayload(event, base, extra), { mcsHome, direct: true, env }),
    spool: () => {
      const dir = `${workspace}/data/spool`;
      if (!existsSync(dir)) return '';
      return readdirSync(dir)
        .sort()
        .map((name) => readFileSync(join(dir, name), 'utf8'))
        .join('');
    },
  };
}

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

const listeners: { server: Server; sockets: Set<Socket> }[] = [];

afterEach(async () => {
  for (const { server, sockets } of listeners.splice(0)) {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

async function listen(server: Server): Promise<number> {
  const sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
  });
  const port = await allocatePort();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve();
    });
  });
  listeners.push({ server, sockets });
  return port;
}

/** A stand-in for the monitor that keeps every request the handler sends. */
async function recorder(): Promise<{ port: number; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createHttpServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (text: string) => {
      body += text;
    });
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      res.writeHead(204).end();
    });
  });
  return { port: await listen(server), seen };
}

describe('the nudge of the handler (SEC-10)', () => {
  it('SEC-10 sends the instance id and nothing of the event', async () => {
    const monitor = await recorder();
    const hook = routed(monitor.port);
    for (const [event, extra] of [
      ['UserPromptSubmit', { prompt: CANARY.prompt }],
      ['PreToolUse', { tool_input: { command: `echo ${CANARY.toolResult}` } }],
      ['Notification', { title: CANARY.thinking, message: CANARY.attachment }],
    ] as const) {
      expect((await hook.fire(event, extra)).code).toBe(0);
    }
    await waitFor(() => monitor.seen.length >= 3, { what: 'three nudges', timeoutMs: 5000, intervalMs: 20 });
    for (const request of monitor.seen) {
      expect(request.method).toBe('POST');
      expect(request.url).toBe('/api/v3/ingest/nudge');
      expect(request.body).toBe(JSON.stringify({ instanceId: INSTANCE }));
      expect(request.headers.origin).toBeUndefined();
      expect(request.headers.authorization).toBeUndefined();
      expect(request.headers.cookie).toBeUndefined();
      expect(JSON.stringify(request.headers)).not.toContain('FIXTURE');
      expect(JSON.stringify(request.headers)).not.toContain(SESSION);
    }
  }, 60_000);
});

describe('a nudge on a real server (SEC-10, SEC-11)', () => {
  let task: TaskHome;
  let transcripts = '';

  beforeAll(async () => {
    task = await initTask('sec-hook-server');
    transcripts = join(task.claudeHome, 'projects', 'FIXTURE-hooks');
    mkdirSync(transcripts, { recursive: true });
    const set = await task.mcs([
      'configure',
      '--task',
      'demo',
      '--set',
      `transcripts_dir=${JSON.stringify(transcripts)}`,
      '--reason',
      'security suite',
    ]);
    expect(set.code, set.stderr).toBe(0);
    const file = join(task.ws, 'instance.json');
    const instance = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, `${JSON.stringify({ ...instance, hooks: { enabled: true } }, null, 2)}\n`);
    await startTask(task);
  }, START_TIMEOUT_MS);

  const nudge = (body: unknown, headers: readonly (readonly [string, string])[] = []) =>
    rawRequest(task.port, {
      method: 'POST',
      path: '/api/v3/ingest/nudge',
      headers: [['Content-Type', 'application/json'], ...headers],
      body: JSON.stringify(body),
    });

  const sessions = async (): Promise<string> =>
    (await httpRequest(task.port, '/api/v3/sessions?includeUnmatched=1')).body;

  it('SEC-10 takes no event from a forged nudge: it only reads its own spool', async () => {
    const forged = { event: 'UserPromptSubmit', session_id: SESSION, prompt: CANARY.prompt };
    expect((await nudge({ instanceId: task.instanceId, ...forged })).status).toBe(400);
    expect((await nudge(forged)).status).toBe(400);
    expect((await nudge({ instanceId: task.instanceId }, [['X-Event', CANARY.prompt]])).status).toBe(204);
    expect(await sessions()).not.toContain(SESSION);

    // the same event through the handler, the one input channel: it arrives
    const base = {
      sessionId: SESSION,
      cwd: forward(task.repo),
      transcriptPath: `${forward(transcripts)}/${SESSION}.jsonl`,
    };
    const done = await runHookHandler(hookPayload('SessionStart', base), { mcsHome: task.mcsHome, direct: true });
    expect({ code: done.code, stdout: done.stdout }).toEqual({ code: 0, stdout: '' });
    await waitFor(async () => (await sessions()).includes(SESSION), {
      what: 'the session of the spooled event',
      timeoutMs: 30_000,
      intervalMs: 200,
    });
    expect(scanFilesFor([task.ws, task.mcsHome], [CANARY.prompt])).toEqual([]);
  }, 60_000);

  // there is no ingest token, because the POST carries no data (05 S-ING-2). The one secret of a task instance is the token
  // of its control channel
  it('SEC-11 has no ingest token and no route that takes event data, and shows its control token nowhere', async () => {
    expect(existsSync(join(task.ws, 'data', 'ingest.token'))).toBe(false);
    for (const path of ['/api/v3/ingest', '/api/v3/ingest/events', '/api/v3/events']) {
      const reply = await rawRequest(task.port, {
        method: 'POST',
        path,
        // the headers every POST route but the nudge asks for: with them a route that exists answers itself, not with 403
        headers: [
          ['Content-Type', 'application/json'],
          ['X-MCS-Request', '1'],
        ],
        body: '{}',
      });
      expect([404, 405], `${path} answered ${String(reply.status)}`).toContain(reply.status);
    }
    const token = readFileSync(join(task.ws, 'run', 'control.token'), 'utf8').trim();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const status = await task.mcs(['status', '--task', 'demo', '--json']);
    expect(status.code).toBe(0);
    const replies = await Promise.all(
      ['/api/v3/health', '/api/v3/health/ingest', '/api/v3/meta'].map((path) => httpRequest(task.port, path)),
    );
    for (const text of [status.stdout, status.stderr, ...replies.map((reply) => reply.body)]) {
      expect(text).not.toContain(token);
    }
    for (const name of ['state.json', 'logs']) expect(scanFilesFor([join(task.ws, name)], [token])).toEqual([]);
  }, 60_000);
});

/** The fastest of three runs, each checked: a single slow start of Node on a loaded machine says nothing of the handler. */
async function fastestSilentRun(hook: Routed): Promise<number> {
  const times: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    const done = await hook.fire('Stop');
    expect({ code: done.code, stdout: done.stdout, stderr: done.stderr }).toEqual({ code: 0, stdout: '', stderr: '' });
    times.push(done.durationMs);
  }
  return Math.min(...times);
}

describe('the handler never gets in the way (SEC-25)', () => {
  it('SEC-25 exits 0, silent and within a second, with no server on the port, and still spools the event', async () => {
    const hook = routed(await allocatePort());
    expect(await fastestSilentRun(hook)).toBeLessThan(1000 * PERF);
    expect(
      hook
        .spool()
        .split('\n')
        .filter((line) => line !== ''),
    ).toHaveLength(3);
  }, 60_000);

  it('SEC-25 does the same when the server accepts the connection and never answers', async () => {
    const hook = routed(await listen(createTcpServer()));
    expect(await fastestSilentRun(hook)).toBeLessThan(1000 * PERF);
  }, 60_000);

  it('SEC-25 writes and sends nothing with MCS_HOOK_DISABLE=1', async () => {
    const monitor = await recorder();
    const hook = routed(monitor.port);
    const before = snapshotTree(hook.root);
    const done = await hook.fire('UserPromptSubmit', { prompt: CANARY.prompt }, { MCS_HOOK_DISABLE: '1' });
    expect({ code: done.code, stdout: done.stdout, stderr: done.stderr }).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(snapshotTree(hook.root)).toBe(before);
    expect(monitor.seen).toEqual([]);
    // the control: without the variable the same call writes
    await hook.fire('UserPromptSubmit', { prompt: CANARY.prompt });
    expect(snapshotTree(hook.root)).not.toBe(before);
  }, 60_000);

  it('SEC-25 redacts the secrets of a tool input and keeps no prompt, before anything is spooled', async () => {
    const hook = routed(await allocatePort());
    // built here so that no token-shaped text stands in the repository
    const secrets = {
      apiKey: ['sk', 'ant', 'api03', 'Fx'.repeat(14)].join('-'),
      forge: ['ghp', 'Qz7'.repeat(12)].join('_'),
      assigned: `pw-${'Lm4'.repeat(5)}`,
      flag: `fl-${'Rt9'.repeat(5)}`,
      bearer: `br-${'Vb2'.repeat(6)}`,
      inUrl: `ur-${'Nk5'.repeat(5)}`,
    };
    const commands = [
      `echo ${secrets.apiKey}`,
      `git push ${secrets.forge}`,
      `DB_PASSWORD=${secrets.assigned} ./run`,
      `deploy --token ${secrets.flag}`,
      `curl -H "Authorization: Bearer ${secrets.bearer}" http://127.0.0.1`,
      `git clone https://user:${secrets.inUrl}@example.invalid/repo`,
    ];
    for (const command of commands) {
      expect((await hook.fire('PreToolUse', { tool_input: { command } })).code).toBe(0);
    }
    await hook.fire('Notification', { message: `token=${secrets.assigned}`, title: secrets.apiKey });
    await hook.fire('UserPromptSubmit', { prompt: `${CANARY.prompt} ${secrets.apiKey}` });
    const spooled = hook.spool();
    expect(spooled.split('\n').filter((line) => line !== '')).toHaveLength(commands.length + 2);
    for (const [name, secret] of Object.entries(secrets)) expect(spooled, name).not.toContain(secret);
    expect(spooled).not.toContain(CANARY.prompt);
    expect(spooled).toContain('[redacted]');
  }, 90_000);
});
