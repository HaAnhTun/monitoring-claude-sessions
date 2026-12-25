// TC-CTL-100..104 (ADR 0116, 0119): `term` from a shell against an app in this process. The server is booted as `serve` boots
// it, over the real user services, control plane, importer and loopback HTTP; the program in each terminal is the fake claude
// of the testkit, over pipes, so no terminal addon is needed. A person's steps (turn control on, create the grant) go over HTTP
// as the app window does them; everything else is the CLI's own `main`, with the grant in `CAW_GRANT`.
//
// The chain: status, new, prompt, wait, result, and each way a wait or a prompt can end with its exit code: blocked 20, stalled
// 29, replaced 23, timeout 4, ended 5, busy 25, refused 28, out of scope 27, denied 26. A prompt that starts with `!` or `/`
// is never typed, and nothing is typed while the session is not idle (spike B).
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';

import {
  controlAddressOf,
  createDaMemoryReader,
  createUserServices,
  defaultSkillDir,
  initWorkspace,
  requestControl,
  userRootOf,
} from '@mcs/engine';
import { RUNTIME_VERSION, routes, type RouteId } from '@mcs/shared';
import { allocatePort, fakeClaudeInvocation, hermeticEnv, httpRequest, useTempDirs } from '@mcs/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { main, type MainPaths } from '../src/main.ts';

const makeTemp = useTempDirs();
const TEST_MS = 240_000;
/** How long the fake claude takes to answer a prompt. */
const REPLY_MS = 500;
/** A turn that only an interrupt or the end of the session ends. */
const NEVER_MS = 600_000;

// The engine does not export the types of its pseudo terminal: they are read off the option that takes a backend.
type ServicesOptions = NonNullable<Parameters<typeof createUserServices>[2]>;
type PtyBackend = NonNullable<NonNullable<ServicesOptions['terminal']>['backend']>;
type Pty = ReturnType<PtyBackend['spawn']>;
type PtyExit = Parameters<Parameters<Pty['onExit']>[0]>[0];

// ---- the app --------------------------------------------------------------------------------------------------------------------

/** The fake claude as the process of a terminal, over pipes. */
class ChildPty implements Pty {
  readonly pid: number;
  readonly spawnedPid: number;
  readonly started: Promise<{ readonly pid: number }>;
  readonly exited: Promise<void>;
  readonly #child: ChildProcessByStdio<Writable, Readable, null>;
  readonly #data = new Set<(chunk: Buffer) => void>();
  readonly #exits = new Set<(exit: PtyExit) => void>();
  #held: Buffer[] = [];

  constructor(cwd: string, env: Record<string, string>) {
    const { file, args } = fakeClaudeInvocation();
    this.#child = spawn(file, args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.pid = this.#child.pid ?? 0;
    this.spawnedPid = this.pid;
    this.started = Promise.resolve({ pid: this.pid });
    this.#child.stdin.on('error', () => undefined);
    this.#child.stdout.on('data', (chunk: Buffer) => {
      if (this.#data.size === 0) this.#held.push(chunk);
      for (const listener of this.#data) listener(chunk);
    });
    this.exited = new Promise((resolve) => {
      this.#child.once('close', (code) => {
        for (const listener of this.#exits) listener({ code });
        resolve();
      });
    });
  }

  onData(listener: (chunk: Buffer) => void) {
    this.#data.add(listener);
    for (const chunk of this.#held.splice(0)) listener(chunk);
    return () => {
      this.#data.delete(listener);
    };
  }

  onExit(listener: (exit: PtyExit) => void) {
    this.#exits.add(listener);
    return () => {
      this.#exits.delete(listener);
    };
  }

  write(data: string | Uint8Array): void {
    this.#child.stdin.write(data);
  }

  resize(): void {
    // Pipes have no size.
  }

  kill(): void {
    this.#child.kill('SIGKILL');
  }
}

interface RunningServer {
  readonly closed: Promise<unknown>;
  requestShutdown(reason: 'stop'): void;
}

type Boot = (input: {
  argv: readonly string[];
  env: Readonly<Record<string, string>>;
  runtimeDir: string;
  stderr: (text: string) => void;
  factories: {
    createUserServices: (
      ctx: Parameters<typeof createUserServices>[0],
      services: Parameters<typeof createUserServices>[1],
    ) => ReturnType<typeof createUserServices>;
  };
}) => Promise<{ ok: true; server: RunningServer } | { ok: false; message: string }>;

/** The boot of the server, loaded from its sources; the CLI package does not depend on the server. */
async function bootOfTheServer(): Promise<Boot> {
  const module: unknown = await import(new URL('../../server/src/boot.ts', import.meta.url).href);
  return (module as { bootServer: Boot }).bootServer;
}

const servers: RunningServer[] = [];
const ptys: ChildPty[] = [];
let writes: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.requestShutdown('stop');
    await server.closed;
  }
  for (const pty of ptys.splice(0)) {
    pty.kill();
    await pty.exited;
  }
});

beforeEach(() => {
  writes = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    writes.push(String(chunk));
    return true;
  });
});

interface Answer {
  readonly code: number;
  readonly data: Record<string, unknown>;
  readonly error: { readonly code: string; readonly message: string } | null;
}

async function startApp(options: { autoturn?: boolean } = {}) {
  const root = makeTemp('term-control').path;
  const skillDir = path.join(root, 'skill');
  const runtimeDir = path.join(skillDir, 'runtime');
  mkdirSync(path.join(skillDir, 'config'), { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });
  copyFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), path.join(skillDir, 'config', 'defaults.json'));
  writeFileSync(
    path.join(runtimeDir, 'defaults.json'),
    `${JSON.stringify({ schema_version: 1, import: { discoveryIntervalMs: 1000 }, lifecycle: { registryPollMs: 1000 } })}\n`,
  );
  writeFileSync(
    path.join(runtimeDir, '.mcs-build.json'),
    JSON.stringify({
      schemaVersion: 1,
      runtimeVersion: RUNTIME_VERSION,
      buildStamp: 'f'.repeat(64),
      codeStamp: 'abcdef0123',
    }),
  );
  const env = hermeticEnv(root);
  const claudeHome = env['CLAUDE_CONFIG_DIR'] ?? '';
  // the app and the shell below are one process here: both get the hermetic homes, before the server boots
  // both spellings: a `CAW_HOME` of the machine would win over the `MCS_HOME` of the test (ADR 0105)
  const home = env['CAW_HOME'] ?? '';
  const shell = { CAW_HOME: home, MCS_HOME: home, CLAUDE_CONFIG_DIR: claudeHome, HOME: env['HOME'] ?? '' };
  for (const [name, value] of Object.entries({ ...shell, USERPROFILE: shell.HOME, CAW_TERMINAL: '', CAW_GRANT: '' })) {
    vi.stubEnv(name, value);
  }
  mkdirSync(path.join(claudeHome, 'projects'), { recursive: true });
  writeFileSync(path.join(claudeHome, 'settings.json'), '{"permissions":{"defaultMode":"manual"}}\n');
  const userRoot = userRootOf(env);
  mkdirSync(userRoot, { recursive: true });
  const instanceId = randomUUID();
  const { ws } = await initWorkspace({
    repo: userRoot,
    root: userRoot,
    name: 'Claude Agent Workspace',
    slug: 'user',
    kind: 'user',
    newId: () => instanceId,
  });
  // the program that the terminal service resolves; the backend below runs the fake claude instead of it
  const command = path.join(root, process.platform === 'win32' ? 'claude.exe' : 'claude');
  writeFileSync(command, '');
  chmodSync(command, 0o755);
  writeFileSync(path.join(ws.dir, 'runtime.json'), JSON.stringify({ schema_version: 1, terminal: { command } }));
  const work = path.join(root, 'work', 'app');
  mkdirSync(work, { recursive: true });

  const fakeLog = path.join(root, 'fake-claude.log');
  const childEnv = {
    ...env,
    FAKE_CLAUDE_AUTOREGISTER: '1',
    FAKE_CLAUDE_LOG: fakeLog,
    ...(options.autoturn === false ? {} : { FAKE_CLAUDE_AUTOTURN: String(REPLY_MS) }),
  };
  const backend: PtyBackend = {
    name: 'fake',
    support: { supported: true },
    spawn: (_command, _args, cwd) => {
      // the fake derives its session id from the seed: two programs need two, as two real clients have
      const pty = new ChildPty(cwd, { ...childEnv, FAKE_CLAUDE_SEED: `FIXTURE-term-${String(ptys.length)}` });
      ptys.push(pty);
      return pty;
    },
  };
  const port = await allocatePort();
  const boot = await bootOfTheServer();
  const stderr: string[] = [];
  const booted = await boot({
    argv: ['serve', `--mcs-instance=${instanceId}`, `--instance-dir=${ws.dir}`, `--port=${String(port)}`],
    env,
    runtimeDir,
    stderr: (text) => stderr.push(text),
    factories: {
      createUserServices: (ctx, services) =>
        createUserServices(ctx, services, {
          terminal: { backend, env: () => ({}) },
          picker: null,
          native: null,
          folders: {
            daMemory: createDaMemoryReader({ dir: path.join(root, 'no-da-memory'), cacheMs: 0 }),
            homeDir: root,
          },
          tree: { descendants: () => Promise.resolve(new Set<number>()) },
        }),
    },
  });
  if (!booted.ok) throw new Error(`the server did not boot: ${booted.message} ${stderr.join('')}`);
  servers.push(booted.server);

  // ---- a person in the app window
  const origin = `http://127.0.0.1:${String(port)}`;
  const writeHeaders = { 'Content-Type': 'application/json', 'X-MCS-Request': '1' };
  const token = readFileSync(path.join(ws.dir, 'run', 'control.token'), 'utf8').trim();
  const minted = await requestControl(
    controlAddressOf(instanceId),
    { v: 1, op: 'access', instanceId, token },
    { timeoutMs: 10_000 },
  );
  if (minted.kind !== 'reply' || minted.response.op !== 'access') throw new Error('no access code');
  const exchanged = await httpRequest(port, routes.authExchange.path, {
    method: 'POST',
    headers: writeHeaders,
    origin,
    body: JSON.stringify({ code: minted.response.code }),
  });
  const cookie = exchanged.headers['set-cookie']?.split(';')[0] ?? '';
  const person = async (id: RouteId, body: unknown): Promise<unknown> => {
    const reply = await httpRequest(port, routes[id].path, {
      method: 'POST',
      headers: { ...writeHeaders, Cookie: cookie },
      origin,
      body: JSON.stringify(body),
    });
    if (reply.status !== 200) throw new Error(`${id} answered ${String(reply.status)}`);
    return JSON.parse(reply.body) as unknown;
  };

  // ---- the shell of a program
  const paths: MainPaths = { launcherPath: 'launcher', skillDir, runtimeDir, program: 'caw' };
  const term = async (...argv: string[]): Promise<Answer> => {
    const from = writes.length;
    const code = await main(['term', ...argv], paths);
    const command_ = `term ${argv[0] ?? ''}`;
    for (const chunk of writes.slice(from)) {
      const envelope = JSON.parse(chunk) as { command: string; data: unknown; error: Answer['error'] };
      if (envelope.command !== command_) continue;
      return { code, data: (envelope.data ?? {}) as Record<string, unknown>, error: envelope.error };
    }
    throw new Error(`no envelope of ${command_}`);
  };

  let bearer = '';
  /** Turns control on and creates a grant over `work`, by default with every verb; the shell gets its bearer. */
  const grant = async (verbs = ['observe', 'spawn', 'prompt', 'interrupt', 'kill', 'note']): Promise<void> => {
    const folder = (await person('addFolder', { path: work })) as { key: string };
    await person('controlSetMode', { mode: 'on' });
    const created = (await person('controlCreateGrant', {
      label: 'script',
      verbs,
      folders: [folder.key],
      named: [],
      ttlSeconds: 3600,
      budgets: { maxChildren: 4, maxLive: 4, maxPrompts: 20, promptsPerMinute: 12 },
      allowUnpromptedChildren: false,
    })) as { bearer: string };
    bearer = created.bearer;
    vi.stubEnv('CAW_GRANT', bearer);
  };

  const logged = (name: string): number =>
    existsSync(fakeLog)
      ? readFileSync(fakeLog, 'utf8')
          .split('\n')
          .filter((line) => line.includes(`"name":"${name}"`)).length
      : 0;

  /** Starts a session through `term new`; its name and its program. */
  const session = async (): Promise<{ name: string; pty: ChildPty }> => {
    const made = await term('new', work);
    expect(made.error).toBeNull();
    expect(made.data).toMatchObject({ startedReady: true, folder: 'app' });
    const pty = ptys.at(-1);
    if (pty === undefined) throw new Error('no program was started');
    return { name: String(made.data['name']), pty };
  };

  /** `term` as it is run, with what it wrote to stdout as it wrote it. */
  const printed = async (...argv: string[]): Promise<{ code: number; out: string }> => {
    const from = writes.length;
    const code = await main(['term', ...argv], paths);
    return { code, out: writes.slice(from).join('') };
  };

  return { term, printed, grant, session, work, root, logged, bearer: () => bearer, claudeHome, instanceDir: ws.dir };
}

const tokenOf = (answer: Answer): string => String(answer.data['token']);

// ---- the chain ------------------------------------------------------------------------------------------------------------------

describe('TC-CTL-100 new, prompt, wait and result from a shell', () => {
  it(
    'runs the chain: status, a session with its first prompt, a second prompt with a key, the answers and the audit',
    async () => {
      const app = await startApp();
      // control is off at every start, and that is an answer, not a failure
      expect(await app.term('status')).toMatchObject({ code: 0, data: { mode: 'off', grants: 0, whoami: null } });
      await app.grant();
      expect(await app.term('status')).toMatchObject({
        code: 0,
        data: { mode: 'on', grants: 1, whoami: { grant: { label: 'script' }, promptsEnabled: true } },
      });

      const made = await app.term('new', app.work, '--prompt', 'FIXTURE first task', '--wait', '--timeout', '2m');
      expect(made).toMatchObject({ code: 0, data: { startedReady: true, wait: { outcome: 'ready' } } });
      const name = String(made.data['name']);
      const token = (made.data['prompt'] as { token: string }).token;
      const first = await app.term('result', name, '--turn', token);
      expect(first.error).toBeNull();
      expect(first).toMatchObject({
        code: 0,
        data: {
          trust: 'untrusted-transcript-text',
          text: 'FIXTURE assistant reply 0',
          matched: 'fingerprint',
          complete: true,
        },
      });

      const file = path.join(app.root, 'prompt.txt');
      writeFileSync(file, 'FIXTURE second task\n');
      const second = await app.term('prompt', name, 'FIXTURE second task', '--key', 'k1', '--wait');
      expect(second).toMatchObject({ code: 0, data: { duplicate: false, wait: { outcome: 'ready' } } });
      const turns = app.logged('turn');
      expect(await app.term('prompt', name, 'FIXTURE second task', '--key', 'k1')).toMatchObject({
        code: 0,
        data: { duplicate: true, token: tokenOf(second) },
      });
      expect(app.logged('turn')).toBe(turns);

      expect(await app.term('note', 'FIXTURE building', '--name', name)).toMatchObject({ code: 0 });
      expect(await app.term('ls')).toMatchObject({
        code: 0,
        data: { sessions: [{ name, role: 'child', folder: 'app', note: 'FIXTURE building' }] },
      });
      expect(await app.term('interrupt', name)).toMatchObject({ code: 0, data: { sent: false, reason: 'idle' } });

      const audit = await app.term('audit', '--last', '200');
      expect(audit.code).toBe(0);
      const lines = audit.data['lines'] as { verb: string }[];
      expect(lines.map((line) => line.verb)).toEqual(
        expect.arrayContaining(['grant_create', 'spawn', 'prompt', 'note']),
      );
      expect(JSON.stringify(lines)).not.toContain('FIXTURE first task');
      // the log that the app wrote holds as a chain
      expect(audit.data['chain']).toMatchObject({ broken: 0, first: null });
      // the bearer is in no output of any command, in the audit or in the log of the app
      expect(writes.join('')).not.toContain(app.bearer());
      expect(JSON.stringify(lines)).not.toContain(app.bearer());
      expect(readFileSync(path.join(app.instanceDir, 'logs', 'runtime.log'), 'utf8')).not.toContain(app.bearer());

      // the stop, from a shell without a browser: the grant is gone
      expect(await app.term('pause')).toMatchObject({ code: 0, data: { mode: 'paused' } });
      expect(await app.term('ls')).toMatchObject({ code: 26, error: { code: 'CTL_DENIED' } });
      expect(await app.term('status')).toMatchObject({ code: 0, data: { mode: 'paused', grants: 0, whoami: null } });
    },
    TEST_MS,
  );
});

describe('TC-CTL-101 what is never typed (spike B)', () => {
  it(
    'refuses a prompt that the program would run instead of reading, for a session and for a new one',
    async () => {
      const app = await startApp();
      await app.grant();
      const { name } = await app.session();
      for (const text of ['!echo FIXTURE', '  !echo FIXTURE', '/exit', '\n/clear', '#FIXTURE', '&FIXTURE']) {
        expect(await app.term('prompt', name, text), JSON.stringify(text)).toMatchObject({
          code: 28,
          error: { code: 'CTL_REJECTED' },
        });
      }
      const file = path.join(app.root, 'bang.txt');
      writeFileSync(file, '!echo FIXTURE\n');
      expect(await app.term('new', app.work, '--prompt-file', file)).toMatchObject({ code: 28 });
      writeFileSync(file, 'x'.repeat(16_385));
      expect(await app.term('new', app.work, '--prompt-file', file)).toMatchObject({ code: 2 });
      expect(app.logged('paste')).toBe(0);
      expect(ptys).toHaveLength(1);
      // outside the grant
      expect(await app.term('new', app.root)).toMatchObject({ code: 27, error: { code: 'CTL_SCOPE' } });
      expect(await app.term('result', 'nothing-1')).toMatchObject({ code: 27, error: { code: 'CTL_SCOPE' } });
    },
    TEST_MS,
  );
});

describe('TC-CTL-102 a wait that does not end well', () => {
  it(
    'keeps the name and the token when the grant may type but may not wait, and exits 27',
    async () => {
      const app = await startApp();
      await app.grant(['spawn', 'prompt']);
      const made = await app.term('new', app.work, '--prompt', 'FIXTURE first task', '--wait');
      expect(made).toMatchObject({ code: 27, data: { folder: 'app', wait: null }, error: null });
      expect((made.data['prompt'] as { token: string }).token).toMatch(/^pt_/);
      const name = String(made.data['name']);
      expect(name).toMatch(/^app-/);
      // the session is ready again once its turn is over; a busy one is refused with nothing typed
      await vi.waitFor(
        async () => {
          const next = await app.term('prompt', name, 'FIXTURE second task', '--wait');
          expect(next).toMatchObject({ code: 27, data: { name, wait: null }, error: null });
          expect(tokenOf(next)).toMatch(/^pt_/);
        },
        { timeout: 60_000, interval: 500 },
      );
    },
    TEST_MS,
  );

  it(
    'exits 25 for a busy session, 4 at the timeout and 5 when the session ends',
    async () => {
      const app = await startApp();
      await app.grant();
      const { name, pty } = await app.session();
      // the turns of this session never end by themselves
      pty.write(`/autoturn on ${String(NEVER_MS)}\r`);
      const long = await app.term('prompt', name, 'FIXTURE long task');
      expect(long.code).toBe(0);
      const pastes = app.logged('paste');
      expect(await app.term('prompt', name, 'FIXTURE too early')).toMatchObject({
        code: 25,
        error: { code: 'CTL_BUSY' },
      });
      expect(app.logged('paste')).toBe(pastes);
      expect(await app.term('wait', name, '--after', tokenOf(long), '--timeout', '1s')).toMatchObject({
        code: 4,
        data: { outcome: 'timeout' },
        error: null,
      });
      expect(await app.term('interrupt', name)).toMatchObject({ code: 0, data: { sent: true } });
      expect(await app.term('wait', name, '--timeout', '1m')).toMatchObject({ code: 0, data: { outcome: 'ready' } });

      const again = await app.term('prompt', name, 'FIXTURE another long task');
      const waiting = app.term('wait', name, '--after', tokenOf(again), '--timeout', '1m');
      expect(await app.term('kill', name)).toMatchObject({ code: 0, data: { name } });
      expect(await waiting).toMatchObject({ code: 5, data: { outcome: 'ended' }, error: null });
    },
    TEST_MS,
  );
});

describe('TC-CTL-103 a session that asks a person, or that was cleared', () => {
  it(
    'exits 20 at a permission dialog, where nothing more is typed, and 23 when the session is replaced',
    async () => {
      const app = await startApp();
      await app.grant();
      const asking = await app.session();
      asking.pty.write('/autoturn perm\r');
      expect(await app.term('prompt', asking.name, 'FIXTURE needs a permission', '--wait')).toMatchObject({
        code: 20,
        data: { wait: { outcome: 'blocked' } },
      });
      const pastes = app.logged('paste');
      expect(await app.term('prompt', asking.name, 'FIXTURE at the dialog')).toMatchObject({
        code: 20,
        error: { code: 'CTL_BLOCKED' },
      });
      expect(await app.term('interrupt', asking.name)).toMatchObject({ code: 20 });
      expect(app.logged('paste')).toBe(pastes);

      const cleared = await app.session();
      cleared.pty.write(`/autoturn on ${String(NEVER_MS)}\r`);
      const sent = await app.term('prompt', cleared.name, 'FIXTURE before the clear');
      // what `/clear` does: the same program continues under another session id
      cleared.pty.write(`/rewrite-id ${randomUUID()}\r`);
      expect(await app.term('wait', cleared.name, '--after', tokenOf(sent), '--timeout', '1m')).toMatchObject({
        code: 23,
        data: { outcome: 'replaced' },
      });
    },
    TEST_MS,
  );
});

describe('TC-CTL-104 a prompt that starts no turn', () => {
  it(
    'exits 29, and nothing more is typed on top of what may still stand in the input box',
    async () => {
      const app = await startApp({ autoturn: false });
      await app.grant();
      const { name } = await app.session();
      expect(await app.term('prompt', name, 'FIXTURE into the void')).toMatchObject({
        code: 29,
        error: { code: 'CTL_STALLED' },
      });
      const pastes = app.logged('paste');
      expect(await app.term('prompt', name, 'FIXTURE again')).toMatchObject({ code: 25 });
      expect(app.logged('paste')).toBe(pastes);
    },
    TEST_MS,
  );
});

// ---- what comes back ------------------------------------------------------------------------------------------------------------

/** Adds one more answer to the last turn of the transcript that holds `after`: what a session can make its own answer say. */
function appendAnswer(claudeHome: string, after: string, text: string): void {
  const projects = path.join(claudeHome, 'projects');
  const file = readdirSync(projects, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => path.join(projects, name))
    .find((candidate) => readFileSync(candidate, 'utf8').includes(after));
  if (file === undefined) throw new Error('no transcript holds the answer');
  interface Answered {
    type: string;
    uuid: string;
    parentUuid: string | null;
    timestamp: string;
    requestId: string;
    message: { id: string; content: unknown };
  }
  const last = readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.includes(after))
    .map((line) => JSON.parse(line) as Answered)
    .findLast((entry) => entry.type === 'assistant');
  if (last === undefined) throw new Error('no answer record');
  const record: Answered = {
    ...last,
    uuid: randomUUID(),
    parentUuid: last.uuid,
    timestamp: new Date().toISOString(),
    requestId: 'req_fixture_hostile',
    message: { ...last.message, id: 'msg_fixture_hostile', content: [{ type: 'text', text }] },
  };
  appendFileSync(file, `${JSON.stringify(record)}\n`);
}

describe('TC-SEC-82 the answer of a child reaches a shell as text (I8, T6)', () => {
  const ESC = String.fromCharCode(0x1b);
  const BEL = String.fromCharCode(0x07);
  const OVERRIDE = String.fromCharCode(0x202e);
  const ISOLATE = String.fromCharCode(0x2066);

  it(
    'escapes a clipboard sequence and bidi controls in the text and in the JSON output of `term result`',
    async () => {
      const app = await startApp();
      await app.grant();
      const made = await app.term('new', app.work, '--prompt', 'FIXTURE task', '--wait', '--timeout', '2m');
      expect(made).toMatchObject({ code: 0, data: { wait: { outcome: 'ready' } } });
      const name = String(made.data['name']);
      const hostile = `${ESC}]52;c;RklYVFVSRQ==${BEL}${OVERRIDE}${ISOLATE} FIXTURE hostile`;
      appendAnswer(app.claudeHome, 'FIXTURE assistant reply 0', hostile);
      const read = async () => {
        expect((await app.term('result', name)).data['text']).toBe(hostile);
      };
      await vi.waitFor(read, {
        timeout: 60_000,
        interval: 500,
      });

      const json = await app.printed('result', name, '--json');
      // a person at a terminal: the same command prints lines of text
      const tty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
      let text: { code: number; out: string };
      try {
        text = await app.printed('result', name);
      } finally {
        if (tty === undefined) Reflect.deleteProperty(process.stdout, 'isTTY');
        else Object.defineProperty(process.stdout, 'isTTY', tty);
      }

      expect([json.code, text.code]).toEqual([0, 0]);
      for (const out of [json.out, text.out]) {
        for (const raw of [ESC, BEL, OVERRIDE, ISOLATE]) expect(out).not.toContain(raw);
      }
      // escaped, not dropped: the JSON parses back to the answer, and the text shows each character as its code
      expect(JSON.parse(json.out)).toMatchObject({ data: { text: hostile, trust: 'untrusted-transcript-text' } });
      expect(text.out).toContain('untrusted transcript text');
      for (const shown of ['001b', '0007', '202e', '2066']) expect(text.out).toContain(`\\u${shown}`);
    },
    TEST_MS,
  );
});
