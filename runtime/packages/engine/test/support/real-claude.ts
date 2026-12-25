// The helper of the real-claude spikes (CAW-77, docs/design/spike-results.md). The live files of `test/spikes/` use it to drive the
// installed `claude` through the real terminal service (the node-pty backend of the product) in a throw-away folder. No vitest
// project includes a `*.live.test.ts` file: a person runs them by hand.
//
// It refuses to run unless `CAW_REAL_CLAUDE=1` and `CLAUDE_CONFIG_DIR` names a folder that is not the real Claude home, does not
// lie in it and does not hold it. It marks the throw-away folder as trusted in that config folder, so that no probe has to answer a
// startup question blind. Two ways to run:
//  * with a config folder that the owner has logged in: the real API answers, so a few tokens are billed. Today's live files all
//    need the stand-in (it scripts the tool calls and shows what was sent) and say so when it is missing.
//  * with `ANTHROPIC_BASE_URL=http://127.0.0.1:<18000-18999>` as well: the helper serves a small stand-in for the Messages API on
//    that port. The config folder must then lie in the temp folder. No account, no token and no network is used (a proxy that
//    refuses everything is set for the child), and the stand-in sees exactly what a model would have received.
//
// What a probe reports is ONE line, `CAW_SPIKE {json}`: key names, single words, the listed phrases of the client, version numbers,
// booleans and millisecond or item counts. `reportSpike` refuses anything else, so a sentence, an id, a folder or terminal bytes
// cannot get into it. One word of letters does pass: no probe puts a prompt or a piece of the screen into a field, and a value that
// the client wrote goes through `reportWord`.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { TerminalSectionSchema } from '@mcs/shared';
import { makeTempDir, waitFor } from '@mcs/testkit';

import { listRegistryEntries } from '../../src/external/registry.ts';
import { projectFolderName } from '../../src/ingest/transcripts/discovery.ts';
import { pathKey } from '../../src/platform/paths.ts';
import { forceKillTree, listDescendantPids, pidAlive } from '../../src/platform/process.ts';
import type { EnvSource } from '../../src/terminal/env.ts';
import { createDefaultTerminalService, type TerminalService } from '../../src/terminal/index.ts';

export type RefusalReason =
  'not-enabled' | 'config-dir-unset' | 'config-dir-is-real-home' | 'config-dir-not-temporary' | 'stub-port';

/** The reason is a fixed word: the message never holds a folder or a value of the environment. */
export class RealClaudeRefused extends Error {
  readonly reason: RefusalReason;
  constructor(reason: RefusalReason) {
    super(`the real claude is refused: ${reason}`);
    this.name = 'RealClaudeRefused';
    this.reason = reason;
  }
}

export interface Gate {
  readonly configDir: string;
  /** The port of the local stand-in API, or null when the API of the config folder answers. */
  readonly stubPort: number | null;
}

function holds(outer: string, inner: string): boolean {
  const relative = path.relative(pathKey(outer), pathKey(inner));
  // A child may be named `..x`: only the step `..` itself leaves the folder.
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

const LOOPBACK = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?$/;

export function realClaudeGate(env: EnvSource): Gate {
  if (env['CAW_REAL_CLAUDE'] !== '1') throw new RealClaudeRefused('not-enabled');
  const configDir = env['CLAUDE_CONFIG_DIR'];
  if (configDir === undefined || configDir === '') throw new RealClaudeRefused('config-dir-unset');
  const realHome = path.join(os.homedir(), '.claude');
  if (holds(realHome, configDir) || holds(configDir, realHome)) {
    throw new RealClaudeRefused('config-dir-is-real-home');
  }
  const loopback = LOOPBACK.exec(env['ANTHROPIC_BASE_URL'] ?? '');
  if (loopback === null) return { configDir: path.resolve(configDir), stubPort: null };
  const stubPort = Number(loopback[1]);
  if (stubPort < 18_000 || stubPort > 18_999) throw new RealClaudeRefused('stub-port');
  if (!holds(os.tmpdir(), configDir)) throw new RealClaudeRefused('config-dir-not-temporary');
  return { configDir: path.resolve(configDir), stubPort };
}

// ---- the report line -----------------------------------------------------------------------------------------------------

const REPORT_KEY = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
/** One enumerated word (no space, digit, path separator or control character) or a version number. */
const REPORT_WORD = /^(?:[A-Za-z][A-Za-z_-]{0,39}|\d{1,4}\.\d{1,4}\.\d{1,4})$/;
/** The phrases of the client that hold a space and that a probe reports. No other text with a space is a word. */
const CLIENT_PHRASES: ReadonlySet<string> = new Set(['permission prompt', 'dialog open']);
/** A number is a time or a count; a bare number could be a process id. */
const REPORT_NUMBER_KEY = /(?:Ms|Count)$/;

function isReportWord(text: string): boolean {
  return CLIENT_PHRASES.has(text) || REPORT_WORD.test(text);
}

/** A value the client wrote, as a field of the report: `unlisted` for a text that is not a word, null for no text. */
export function reportWord(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return isReportWord(value) ? value : 'unlisted';
}

function reportable(value: unknown, key: string): boolean {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value) && REPORT_NUMBER_KEY.test(key);
  if (typeof value === 'string') return isReportWord(value);
  if (Array.isArray(value)) return value.every((item) => reportable(item, key));
  if (typeof value !== 'object') return false;
  return Object.entries(value).every(([name, item]) => REPORT_KEY.test(name) && reportable(item, name));
}

export function reportSpike(
  spike: 'B' | 'C' | 'D',
  data: Readonly<Record<string, unknown>>,
  write: (text: string) => void = (text) => void process.stdout.write(text),
): void {
  for (const [name, value] of Object.entries(data)) {
    // Neither the key nor the value of a refused field is repeated: either could be the thing to keep out.
    if (!REPORT_KEY.test(name) || !reportable(value, name)) {
      throw new Error('a field of the spike report is not reportable');
    }
  }
  write(`CAW_SPIKE ${JSON.stringify({ spike, ...data })}\n`);
}

/** Lets a fixed time pass: for what gives no signal, such as a dialog that is drawn but not yet taking keys. */
export async function pause(ms: number): Promise<void> {
  const from = Date.now();
  await waitFor(() => Date.now() - from >= ms, { what: 'the pause to end', timeoutMs: ms + 30_000, intervalMs: 50 });
}

// ---- the local stand-in of the Messages API -------------------------------------------------------------------------------

/** One request of the agent loop, as the model would have read it. */
export interface Turn {
  /** The text blocks of the last user message. */
  readonly texts: readonly string[];
  /** The last message carries a tool result: the loop goes on after a tool. */
  readonly afterTool: boolean;
  /** The request is one of a sub-agent. */
  readonly agent: boolean;
}

export type Answer =
  | { readonly text: string; readonly delayMs?: number }
  | {
      readonly tool: { readonly name: string; readonly input: Readonly<Record<string, unknown>> };
      readonly delayMs?: number;
    }
  /** Never answered: keeps a sub-agent running until the stub closes. */
  | { readonly hold: true };

export interface Stub {
  /** The script of the model; the default answers `ok`. */
  answer(script: (turn: Turn) => Answer): void;
  turns(): readonly Turn[];
  /** Requests for another host that the proxy refused. */
  blocked(): number;
  close(): Promise<void>;
}

function record(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textsOf(content: unknown): { texts: string[]; afterTool: boolean } {
  if (typeof content === 'string') return { texts: [content], afterTool: false };
  const blocks = Array.isArray(content) ? content.filter(record) : [];
  return {
    texts: blocks.flatMap((block) => (typeof block['text'] === 'string' ? [block['text']] : [])),
    afterTool: blocks.some((block) => block['type'] === 'tool_result'),
  };
}

/** A sub-agent has its own system prompt and never the tool that starts agents. */
function turnOf(body: Readonly<Record<string, unknown>>): Turn | null {
  const tools = Array.isArray(body['tools']) ? body['tools'].filter(record) : [];
  const messages = Array.isArray(body['messages']) ? body['messages'].filter(record) : [];
  // Side requests of the client (a title, a summary) carry no tools: they are not turns of the loop.
  if (tools.length === 0 || messages.length === 0) return null;
  const users = messages.filter((message) => message['role'] === 'user');
  const last = users.at(-1);
  if (last === undefined) return null;
  const agent = !tools.some((tool) => tool['name'] === 'Agent' || tool['name'] === 'Task');
  return { ...textsOf(last['content']), agent };
}

let sequence = 0;

function send(response: ServerResponse, body: Readonly<Record<string, unknown>>, answer: Answer): void {
  if ('hold' in answer) return;
  sequence += 1;
  const tool = 'tool' in answer ? answer.tool : null;
  const block = tool === null ? { type: 'text', text: '' } : { type: 'tool_use', id: '', name: tool.name, input: {} };
  if (tool !== null) block.id = `toolu_stub_${String(sequence)}`;
  const stop = tool === null ? 'end_turn' : 'tool_use';
  const usage = { input_tokens: 1, output_tokens: 1 };
  const message = {
    id: `msg_stub_${String(sequence)}`,
    type: 'message',
    role: 'assistant',
    model: typeof body['model'] === 'string' ? body['model'] : 'stub',
    stop_sequence: null,
    usage,
  };
  if (body['stream'] !== true) {
    const content = tool === null ? { type: 'text', text: 'ok' } : { ...block, input: tool.input };
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ...message, content: [content], stop_reason: stop }));
    return;
  }
  const delta =
    tool === null
      ? { type: 'text_delta', text: 'text' in answer ? answer.text : 'ok' }
      : { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) };
  const events: Readonly<Record<string, unknown>>[] = [
    { type: 'message_start', message: { ...message, content: [], stop_reason: null } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  response.end(events.map((event) => `event: ${String(event['type'])}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
}

async function bodyOf(request: IncomingMessage): Promise<Readonly<Record<string, unknown>>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) if (Buffer.isBuffer(chunk)) chunks.push(chunk);
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return record(value) ? value : {};
  } catch {
    return {};
  }
}

async function startStub(port: number): Promise<Stub> {
  let script: (turn: Turn) => Answer = () => ({ text: 'ok' });
  const turns: Turn[] = [];
  let blocked = 0;
  const serve = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = request.url ?? '';
    const body = await bodyOf(request);
    // An absolute URL is a request through the proxy setting: it is for another host, and nothing leaves this machine.
    if (!url.startsWith('/')) {
      blocked += 1;
      response.writeHead(403).end();
      return;
    }
    if (request.method !== 'POST' || !url.startsWith('/v1/messages')) {
      response.writeHead(404, { 'content-type': 'application/json' }).end('{}');
      return;
    }
    if (url.startsWith('/v1/messages/count_tokens')) {
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}');
      return;
    }
    const turn = turnOf(body);
    if (turn !== null) turns.push(turn);
    const answer = turn === null ? { text: 'ok' } : script(turn);
    const delayMs = 'delayMs' in answer ? (answer.delayMs ?? 0) : 0;
    if (delayMs > 0) await pause(delayMs);
    send(response, body, answer);
  };
  const server: Server = createServer((request, response) => {
    serve(request, response).catch(() => response.destroy());
  });
  server.on('connect', (_request, socket) => {
    blocked += 1;
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host: '127.0.0.1', exclusive: true }, resolve);
  });
  return {
    answer: (next) => {
      script = next;
    },
    turns: () => turns,
    blocked: () => blocked,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}

// ---- the sessions ---------------------------------------------------------------------------------------------------------

const noLog = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

/** What the child must not inherit from the shell that runs the probe (it may itself be a Claude Code session). */
function childEnv(source: EnvSource, gate: Gate): Record<string, string | undefined> {
  const stub = gate.stubPort !== null;
  const env: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(source)) {
    const upper = name.toUpperCase();
    if (upper.startsWith('CLAUDE') || (stub && (upper.startsWith('ANTHROPIC_') || upper.endsWith('_PROXY')))) continue;
    env[name] = value;
  }
  env['CLAUDE_CONFIG_DIR'] = gate.configDir;
  if (gate.stubPort === null) return env;
  const local = `http://127.0.0.1:${String(gate.stubPort)}`;
  return {
    ...env,
    ANTHROPIC_BASE_URL: local,
    ANTHROPIC_AUTH_TOKEN: 'stub-token',
    HTTP_PROXY: local,
    HTTPS_PROXY: local,
    NO_PROXY: '127.0.0.1,localhost',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
}

function readJson(file: string): Readonly<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return record(value) ? value : {};
  } catch {
    return {};
  }
}

/** No first-run screens, and the throw-away folder counts as trusted. A value the config folder already has stays. */
function seedConfig(configDir: string, folder: string): void {
  mkdirSync(configDir, { recursive: true });
  const file = path.join(configDir, '.claude.json');
  const config = readJson(file);
  const projects = record(config['projects']) ? config['projects'] : {};
  const trusted = { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true };
  writeFileSync(
    file,
    JSON.stringify({
      theme: 'dark',
      hasCompletedOnboarding: true,
      ...config,
      projects: { ...projects, [folder.replaceAll('\\', '/')]: trusted, [folder]: trusted },
    }),
  );
}

export interface RegistryView {
  readonly status: 'busy' | 'idle' | 'waiting' | null;
  readonly waitingFor: string | null;
  readonly sessionId: string;
  readonly statusUpdatedAtMs: number | null;
  /** The word of the file itself: `status` is null for a word the product does not know. */
  readonly statusWord: string | null;
  /** The key names of the raw file. */
  readonly keys: readonly string[];
}

export interface LiveSession {
  readonly spawnedAtMs: number;
  /** All output so far, as text. Never report it. */
  output(): string;
  write(text: string): void;
  /** Waits until the output has not changed for `ms`. */
  quiet(ms?: number): Promise<void>;
  /** The registry entry of this session, or null while there is none. */
  registry(): Promise<RegistryView | null>;
  /** Waits for the registry to say `status`; false after `timeoutMs`. */
  reaches(status: RegistryView['status'], timeoutMs?: number): Promise<boolean>;
  /** Waits for the input box: the registry says idle and the output is quiet. Returns the ms since the spawn. */
  ready(): Promise<number>;
}

export interface RealClaude {
  /** The throw-away working folder. */
  readonly folder: string;
  readonly configDir: string;
  readonly stub: Stub | null;
  /** `holdSettings`: the start of a session of a grant, which keeps the settings it started with (ADR 0137). */
  start(args?: readonly string[], options?: { readonly holdSettings?: boolean }): Promise<LiveSession>;
  /** Ends every session, closes the stub and removes the folder. */
  close(): Promise<void>;
}

export async function openRealClaude(source: EnvSource): Promise<RealClaude> {
  const gate = realClaudeGate(source);
  // First: a taken port must not leave a folder behind.
  const stub = gate.stubPort === null ? null : await startStub(gate.stubPort);
  const temp = makeTempDir('real-claude');
  // The long spelling: the client asks before it writes to a path with a Windows short name (`NAME~1`).
  const folder = path.join(realpathSync.native(temp.path), 'work');
  mkdirSync(folder, { recursive: true });
  seedConfig(gate.configDir, folder);
  const env = childEnv(source, gate);
  const services: TerminalService[] = [];
  const roots: number[] = [];

  const start = async (
    args: readonly string[] = [],
    options: { readonly holdSettings?: boolean } = {},
  ): Promise<LiveSession> => {
    const service = createDefaultTerminalService({
      config: {
        ...TerminalSectionSchema.parse(undefined),
        args: [...args],
        envKeep: ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'],
      },
      logger: noLog,
      mcsHome: path.join(temp.path, 'mcs-home'),
      env: () => env,
    });
    services.push(service);
    const chunks: Buffer[] = [];
    let changedAt = Date.now();
    const spawnedAtMs = Date.now();
    const info = await service.create({ folder, holdSettings: options.holdSettings === true });
    roots.push(info.pid);
    service.get(info.name)?.attach(
      {
        send: (chunk) => {
          chunks.push(Buffer.from(chunk));
          changedAt = Date.now();
        },
        end: () => undefined,
      },
      { replay: true },
    );
    const output = (): string => Buffer.concat(chunks).toString('utf8');

    const registry = async (): Promise<RegistryView | null> => {
      const listing = await listRegistryEntries({ claudeHome: gate.configDir, pidAlive });
      const pids = await service.claudePids(info.name);
      const entry = listing.entries.find((candidate) => candidate.alive && pids.includes(candidate.pid));
      if (entry === undefined) return null;
      const raw = readJson(path.join(gate.configDir, 'sessions', `${String(entry.pid)}.json`));
      const stamp = raw['statusUpdatedAt'];
      return {
        status: entry.status,
        waitingFor: entry.waitingFor,
        sessionId: entry.sessionId,
        statusUpdatedAtMs: typeof stamp === 'number' ? stamp : null,
        statusWord: typeof raw['status'] === 'string' ? raw['status'] : null,
        keys: Object.keys(raw).sort(),
      };
    };
    const reaches = (status: RegistryView['status'], timeoutMs = 30_000): Promise<boolean> =>
      waitFor(async () => (await registry())?.status === status, { timeoutMs, intervalMs: 100 }).then(
        () => true,
        () => false,
      );
    const quiet = async (ms = 500): Promise<void> => {
      const from = Date.now();
      await waitFor(() => Date.now() - changedAt >= ms && Date.now() - from >= ms, {
        what: 'the output to settle',
        timeoutMs: 30_000,
        intervalMs: 50,
      });
    };

    return {
      spawnedAtMs,
      output,
      write: (text) => {
        service.get(info.name)?.write(text);
      },
      quiet,
      registry,
      reaches,
      async ready() {
        if (!(await reaches('idle', 60_000))) throw new Error('claude did not become idle');
        const readyMs = Date.now() - spawnedAtMs;
        await quiet(1000);
        return readyMs;
      },
    };
  };

  return {
    folder,
    configDir: gate.configDir,
    stub,
    start,
    async close() {
      // A background command of the session may outlive its terminal and hold the folder: note the tree before it ends.
      const started: number[] = [];
      for (const root of roots.splice(0)) started.push(...((await listDescendantPids(root)) ?? []));
      for (const service of services.splice(0)) await service.shutdown();
      for (const pid of started) if (pidAlive(pid)) await forceKillTree(pid);
      await stub?.close();
      // The transcripts of the probe: the name of the project folder is derived from the throw-away folder, so only it goes.
      const transcripts = path.join(gate.configDir, 'projects', projectFolderName(folder).name);
      if (existsSync(transcripts)) rmSync(transcripts, { recursive: true, force: true });
      // Windows lets go of the working folder of an ended process a little later.
      await waitFor(
        () => {
          temp.remove();
          return true;
        },
        { what: 'the throw-away folder to be free', timeoutMs: 20_000, intervalMs: 200 },
      );
    },
  };
}

export async function withRealClaude<T>(env: EnvSource, body: (claude: RealClaude) => Promise<T>): Promise<T> {
  const claude = await openRealClaude(env);
  try {
    return await body(claude);
  } finally {
    await claude.close();
  }
}
