// The stack of the control tests (CAW-100): the production app and guards with the control server and the terminal server as
// the boot code builds them, over the REAL control plane of the engine (`createControlPlane`: grants, budgets, readiness, the
// prompt encoder and its submit sequence, the turn watcher, the audit file), on a real workspace, database and HTTP server.
// Scripted are only what the plane looks at: its terminals (real `Session` objects over the fake pseudo terminal, so nothing
// is spawned and every byte that would be typed can be read), their links, the monitor and the registry word. Real timers.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';

import {
  buildInstanceContext,
  createAccessService,
  createControlPlane,
  createLogger,
  defaultSkillDir,
  initWorkspace,
  type ControlPlane,
  type ControlPlaneDeps,
} from '@mcs/engine';
import { FakeMonitor, FakePty, FakeTerminals } from '@mcs/engine/testing';
import { RUNTIME_VERSION, routes, systemClock, type Clock, type ControlVerb, type RouteId } from '@mcs/shared';
import { allocatePort, assertPortClosed, httpRequest, makeTempDir } from '@mcs/testkit';

import { createApp, createHttpServer } from '../../../src/app.ts';
import { createControlServer, type ControlServer } from '../../../src/control/index.ts';
import { createAccessVerifier } from '../../../src/http/access-guard.ts';
import type { RouteModule } from '../../../src/route-adapter.ts';
import { createTerminalServer } from '../../../src/terminal/index.ts';
import { mintAndExchange, pageOrigin, writeHeaders } from './auth.ts';

type FakeEntry = Parameters<FakeMonitor['setTranscript']>[1][number];

const ESC = '\u001b';
export const FOLDER_KEY = 'd--fixture-app';
const ASKING = '{"permissions":{"defaultMode":"manual"}}\n';
export const ALL_VERBS: readonly ControlVerb[] = ['observe', 'spawn', 'prompt', 'interrupt', 'kill', 'note'];
/** The control token of the stack, of the shape boot writes; invented. It opens the `reader` routes and nothing else. */
export const CONTROL_TOKEN = 'c0ffee'.repeat(10) + 'abcd';

/** The registry word of a terminal as a test sets it; `undefined` follows the keys (idle, busy after a CR, idle after ESC). */
export type Word = 'busy' | 'idle' | 'waiting' | null | undefined;

export interface ControlReply {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly json: unknown;
}

export interface ControlCall {
  /** The `:id` or `:name` of the path. */
  readonly target?: string;
  readonly body?: unknown;
  /** The query string with its `?`. */
  readonly query?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface ControlStack {
  readonly port: number;
  readonly cookie: string;
  readonly plane: ControlPlane;
  readonly control: ControlServer;
  readonly terminals: FakeTerminals<FakePty>;
  readonly monitor: FakeMonitor;
  /** The folder that a grant of the tests covers. */
  readonly work: string;
  /** The Claude home of the plane: its `settings.json` names a mode that asks. */
  readonly claudeHome: string;
  /** The instance folder: the audit file and the state of the instance lie below it. */
  readonly instanceDir: string;
  /** The session id that the link of a terminal holds. */
  sessionIdOf(name: string): string;
  /** The entries of the transcript of a terminal, and the monitor told of them. */
  writeTranscript(name: string, entries: readonly FakeEntry[]): void;
  /** The failures of the server error ring. */
  errorRing(): number;
  /** The log of the instance so far. */
  readLog(): string;
  /** The bytes typed into a terminal, as text. */
  written(name: string): string;
  setWord(name: string, word: Word): void;
  /** The turn of the last prompt is over: the transcript holds it, the monitor says so and the registry says idle. */
  finishTurn(name: string, answer: string): void;
  /** A terminal that a person started (no grant owns it), linked and at its prompt. */
  startTerminal(): Promise<string>;
  /** A request of the app window: the cookie, and the headers and Origin of the page. */
  human(id: RouteId, call?: ControlCall): Promise<ControlReply>;
  /** A request of a program: the bearer and nothing a browser adds. */
  agent(bearer: string, id: RouteId, call?: ControlCall): Promise<ControlReply>;
  /** Turns control on and creates a grant over `work` with every verb; the bearer. */
  grant(over?: Readonly<Record<string, unknown>>): Promise<string>;
  close(): Promise<void>;
}

export interface ControlStackOptions {
  /** `server.requestTimeoutMs` of the HTTP server. */
  readonly requestTimeoutMs?: number;
  /** The clock of the plane and of its terminals (the HTTP side keeps the real one); a test that moves time gives its own. */
  readonly clock?: Clock;
  /** `terminal.args` of the instance. */
  readonly args?: readonly string[];
  /** Replaces the append of the audit file: a test makes it fail. */
  readonly appendAudit?: ControlPlaneDeps['appendAudit'];
  /** An instance where no terminal can run: the control side is built without a plane. */
  readonly noPlane?: boolean;
  /** Route modules mounted after those of the terminal and the control server. */
  readonly extraModules?: readonly RouteModule[];
}

const open: ControlStack[] = [];

export async function closeControlStacks(): Promise<void> {
  for (const stack of open.splice(0)) await stack.close();
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export async function startControlStack(options: ControlStackOptions = {}): Promise<ControlStack> {
  const temp = makeTempDir('control-stack');
  const root = temp.path;
  const skill = path.join(root, 'skill');
  const runtimeDir = path.join(skill, 'runtime');
  mkdirSync(path.join(skill, 'config'), { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });
  copyFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), path.join(skill, 'config', 'defaults.json'));
  writeFileSync(path.join(runtimeDir, 'defaults.json'), '{"schema_version": 1}\n');
  const repo = path.join(root, 'repo');
  mkdirSync(repo);
  const { ws } = await initWorkspace({ repo, name: 'Demo', slug: 'demo' });
  const work = path.join(root, 'work', 'app');
  mkdirSync(work, { recursive: true });
  const claudeHome = path.join(root, 'claude-home');
  mkdirSync(claudeHome);
  writeFileSync(path.join(claudeHome, 'settings.json'), ASKING);
  const logFile = path.join(root, 'runtime.log');
  const clock = options.clock ?? systemClock;
  const ctx = await buildInstanceContext({
    instanceDir: ws.dir,
    env: { MCS_HOME: path.join(root, 'mcs-home'), CLAUDE_CONFIG_DIR: claudeHome },
    cli: {},
    skillDir: skill,
    runtimeDir,
    build: { runtimeVersion: RUNTIME_VERSION, codeStamp: 'abcdef0123' },
    logger: createLogger({ file: logFile, level: 'debug', rotate: false, clock: systemClock }),
  });

  const terminals = new FakeTerminals({ clock, createPty: (pid) => new FakePty({ pid }) });
  const monitor = new FakeMonitor();
  const words = new Map<string, Word>();
  const turnsDone = new Map<string, number>();
  const transcripts = new Map<string, FakeEntry[]>();
  const sessionIdOf = (name: string): string =>
    `${(/(\d+)$/.exec(name)?.[1] ?? '0').padStart(8, '0')}-1111-4111-8111-111111111111`;
  const iso = (offsetMs = 0): string => new Date(clock.now() + offsetMs).toISOString();
  const written = (name: string): string => terminals.pty(name).writtenText;
  const crs = (name: string): number => written(name).split('\r').length - 1;
  /** A fresh session at its prompt: linked long enough ago to be settled, and the program asked for bracketed paste. */
  const fresh = (name: string): void => {
    terminals.links.set(name, {
      status: 'linked',
      sessionId: sessionIdOf(name),
      registryStatus: 'idle',
      claudePid: terminals.get(name)?.info().pid ?? null,
      since: iso(-2000),
    });
    terminals.pty(name).emitData(`${ESC}[?2004h`);
  };

  const deps: ControlPlaneDeps = {
    clock,
    logger: ctx.logger,
    instanceDir: ctx.instanceDir,
    claudeHome,
    terminals: {
      create: async (folder, options) => {
        const { name } = await terminals.create({ folder, ...options });
        fresh(name);
        return { name };
      },
      get: (name) => terminals.get(name),
      liveCount: () => terminals.liveCount(),
      kill: (name) => terminals.kill(name),
      onChange: (listener) => terminals.onChange(listener),
    },
    config: { maxSessions: 8, args: options.args ?? [] },
    ...(options.appendAudit === undefined ? {} : { appendAudit: options.appendAudit }),
    linker: terminals.links,
    monitor,
    folders: { find: (key) => Promise.resolve(key === FOLDER_KEY ? work : null) },
    registryStatus: (name) => {
      const word = words.get(name);
      if (word !== undefined) return Promise.resolve(word);
      const text = written(name);
      if (crs(name) <= (turnsDone.get(name) ?? 0)) return Promise.resolve('idle');
      return Promise.resolve(text.slice(text.lastIndexOf('\r') + 1).includes(ESC) ? 'idle' : 'busy');
    },
  };
  const plane = createControlPlane(deps);
  await plane.start();

  const access = createAccessService({ clock: systemClock, controlToken: CONTROL_TOKEN });
  const control = createControlServer({ plane: options.noPlane === true ? null : plane, now: () => systemClock.now() });
  const terminal = createTerminalServer({ ctx, ports: null, access, control: control.feed, logger: ctx.logger });
  const port = await allocatePort();
  const app = createApp({
    ctx,
    port: () => port,
    nudge: () => undefined,
    task: null,
    access: createAccessVerifier(access, ctx.instanceId, control.verifier),
    extraModules: [...terminal.modules, ...control.modules, ...(options.extraModules ?? [])],
  });
  const server: Server = createHttpServer(app, options.requestTimeoutMs ?? ctx.config.runtime.server.requestTimeoutMs, {
    checkIntervalMs: 100,
  });
  await new Promise<void>((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve();
    });
  });
  const cookie = await mintAndExchange(port, access);

  const send = async (
    id: RouteId,
    call: ControlCall,
    headers: Record<string, string>,
    origin: string | undefined,
  ): Promise<ControlReply> => {
    const { method, path: pattern } = routes[id];
    const url = `${pattern.replace(/:(id|name)/, call.target ?? '')}${call.query ?? ''}`;
    const reply = await httpRequest(port, url, {
      method,
      headers: { ...headers, ...call.headers },
      ...(origin === undefined ? {} : { origin }),
      ...(method === 'POST' ? { body: JSON.stringify(call.body ?? {}) } : {}),
      timeoutMs: 30_000,
    });
    return { status: reply.status, headers: reply.headers, body: reply.body, json: parseJson(reply.body) };
  };

  const human: ControlStack['human'] = (id, call = {}) =>
    routes[id].method === 'POST'
      ? send(id, call, writeHeaders(cookie), pageOrigin(port))
      : send(id, call, { Cookie: cookie }, undefined);

  const agent: ControlStack['agent'] = (bearer, id, call = {}) =>
    send(
      id,
      call,
      { Authorization: `Bearer ${bearer}`, ...(routes[id].method === 'POST' ? writeHeaders() : {}) },
      undefined,
    );

  let closing: Promise<void> | null = null;
  const shutDown = async (): Promise<void> => {
    await control.close();
    await terminal.close();
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => {
        resolve();
      });
    });
    await plane.stop();
    ctx.db.close();
    await ctx.logger.close();
    await assertPortClosed(port);
    temp.remove();
  };

  const stack: ControlStack = {
    port,
    cookie,
    plane,
    control,
    terminals,
    monitor,
    work,
    claudeHome,
    instanceDir: ctx.instanceDir,
    sessionIdOf,
    writeTranscript: (name, entries) => {
      transcripts.set(name, [...entries]);
      monitor.setTranscript(sessionIdOf(name), entries);
      monitor.changed();
    },
    errorRing: () => ctx.errors.list().length,
    readLog: () => readFileSync(logFile, 'utf8'),
    written,
    setWord: (name, word) => {
      words.set(name, word);
    },
    finishTurn: (name, answer) => {
      const typed = written(name).split(`${ESC}[200~`).at(-1)?.split(`${ESC}[201~`)[0] ?? '';
      const entries = transcripts.get(name) ?? [];
      entries.push({ t: iso(), k: 'prompt', text: typed }, { t: iso(), k: 'say', text: answer });
      transcripts.set(name, entries);
      monitor.setTranscript(sessionIdOf(name), entries);
      monitor.setSession(sessionIdOf(name), {
        state: { rule: 'S-8c', state: 'turn_ended', since: iso() },
        lastActivityAt: iso(),
      });
      turnsDone.set(name, crs(name));
      terminals.links.set(name, { registryStatus: 'idle' });
      monitor.changed();
    },
    startTerminal: async () => {
      const { name } = await terminals.create({ folder: work });
      fresh(name);
      return name;
    },
    human,
    agent,
    grant: async (over = {}) => {
      const on = await human('controlSetMode', { body: { mode: 'on' } });
      const made = await human('controlCreateGrant', {
        body: {
          label: 'script',
          verbs: ALL_VERBS,
          folders: [FOLDER_KEY],
          named: [],
          ttlSeconds: 3600,
          budgets: { maxChildren: 6, maxLive: 6, maxPrompts: 20, promptsPerMinute: 12 },
          allowUnpromptedChildren: false,
          ...over,
        },
      });
      if (on.status !== 200 || made.status !== 200) {
        throw new Error(`no grant: the answers were ${String(on.status)} and ${String(made.status)}`);
      }
      return routes.controlCreateGrant.response.parse(made.json).bearer;
    },
    close: () => {
      closing ??= shutDown();
      return closing;
    },
  };
  open.push(stack);
  return stack;
}
