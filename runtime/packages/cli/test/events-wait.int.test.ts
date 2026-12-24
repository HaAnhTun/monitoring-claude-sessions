// `events` and `wait` through the real built CLI against a real app instance (ADR 0108, TC-EVW-09): the `hello` line, the
// replay of the change log, the reset of a cursor more than 2000 changes behind, the exit codes of a wait (0 met, 4 timeout,
// 6 no such session), the conditions `needs_you` (a registry entry that waits), `turn_ended` and `completed` (an attempt row of a
// chain log), a change that arrives while both commands are following the stream, the poll of a wait when every stream is
// taken, and what a stopped instance answers. The two commands are called without a selector, so they also prove their default
// scope (the app). The sandbox is the one of the testkit (`createUserSandbox`): temp folders only, a port of the test range, no
// claude on the PATH; the sessions are the synthetic ones of the testkit. No output may hold transcript text.
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { request, type ClientRequest } from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import {
  CLI_NAME,
  CliEnvelopeSchema,
  CliEventSchema,
  WaitResultSchema,
  routes,
  type CliEvent,
  type WaitResult,
} from '@mcs/shared';
import {
  TranscriptBuilder,
  buildDemo,
  createUserSandbox,
  killAllTracked,
  removeRegistryEntry,
  waitFor,
  writeRegistryEntry,
  type DemoResult,
  type UserInstance,
  type UserSandbox,
} from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const LIVE_ID = '5b0c2f7e-1d34-4a8b-9c61-3e2f4a5b6c7d';
const NEEDS_ID = '5b0c2f7e-1d34-4a8b-9c61-3e2f4a5b6c01';
const ATTEMPT_ID = '5b0c2f7e-1d34-4a8b-9c61-3e2f4a5b6c02';
const LIMIT_ID = '5b0c2f7e-1d34-4a8b-9c61-3e2f4a5b6c03';
/** The stream slots of an instance (`hub.ts`). */
const MONITOR_STREAMS = 16;
/** A cursor further behind than this is not replayed (`hub.ts`). */
const MAX_REPLAY = 2000;
/** Enough small sessions that their import writes more than `MAX_REPLAY` rows into the change log. */
const BULK_SESSIONS = 700;
const LF = String.fromCharCode(10);

let app: UserInstance;
let demo: DemoResult;
let chainLog: string;
const streaming = new Set<ChildProcess>();

/** The event lines of a `--json` output, each held to the `caw.event/1` schema. */
function eventsOf(stdout: string): CliEvent[] {
  return stdout
    .split(LF)
    .filter((line) => line !== '')
    .map((line) => CliEventSchema.parse(JSON.parse(line)));
}

/** The result of a `wait --json` call, with the exit code of the envelope checked against the one of the process. */
function waitResultOf(run: { readonly code: number; readonly stdout: string }): WaitResult {
  const envelope = CliEnvelopeSchema.parse(JSON.parse(run.stdout));
  expect(envelope.exitCode).toBe(run.code);
  return WaitResultSchema.parse(envelope.data);
}

/** The number of open change streams, from the health report. */
async function openStreams(): Promise<number> {
  const reply = await app.api().get(routes.health.path);
  return routes.health.response.parse(reply.json).runtime.sseClients;
}

/** `caw events <args>` as a process that stays: its lines as they arrive. */
function followEvents(args: readonly string[]): { readonly lines: string[] } {
  const child = spawn(process.execPath, [CLI, 'events', ...args], {
    cwd: app.root,
    env: { ...app.env },
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  streaming.add(child);
  const lines: string[] = [];
  createInterface({ input: child.stdout }).on('line', (line) => lines.push(line));
  return { lines };
}

async function stopStreaming(): Promise<void> {
  for (const child of streaming) {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await gone;
    }
    streaming.delete(child);
  }
}

/** A session that did not exist before: `start` writes its prompt, `finish` appends the end of its turn. */
function syntheticSession(id: string, prompt = 'FIXTURE answer with one word'): { start(): void; finish(): void } {
  const file = join(demo.projectDir, `${id}.jsonl`);
  const builder = new TranscriptBuilder({ sessionId: id, cwd: demo.repo, startMs: Date.now() - 5000 });
  builder.user(prompt);
  const started = builder.lines().length;
  return {
    start: () => {
      builder.write(file);
    },
    finish: () => {
      builder.assistant({ messageId: `msg_final_${id.slice(-4)}`, text: 'FIXTURE done', stop: 'end_turn' });
      builder.appendTo(file, started);
    },
  };
}

/** Waits until the app has imported the session. */
async function imported(id: string): Promise<void> {
  await waitFor(async () => (await app.api().get(`/api/v3/sessions/${id}`)).status === 200, {
    what: 'the session to be imported',
    timeoutMs: 30_000,
    intervalMs: 100,
  });
}

/** Waits until at least `count` change streams are open: a `wait` opens its stream after its first read of the session. */
async function streamsOpen(count: number): Promise<void> {
  await waitFor(async () => (await openStreams()) >= count, {
    what: `${String(count)} open change streams`,
    timeoutMs: 30_000,
    intervalMs: 100,
  });
}

/** Waits until the server has noticed the end of every stream of the tests before. */
async function noStreams(): Promise<void> {
  await waitFor(async () => (await openStreams()) === 0, {
    what: 'no open change stream',
    timeoutMs: 30_000,
    intervalMs: 100,
  });
}

/** One change stream of the test that stays open and reads what it is sent. */
function holdStream(): Promise<ClientRequest> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: app.port,
        path: routes.stream.path,
        headers: { Accept: 'text/event-stream' },
        agent: false,
      },
      (response) => {
        response.resume();
        response.on('error', () => undefined);
        if (response.statusCode === 200) resolve(req);
        else reject(new Error(`the stream was refused with status ${String(response.statusCode)}`));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/** How many stream requests the server refused, read from its log (a 503 is logged as an error with its route id). */
function refusedStreams(): number {
  return readdirSync(app.paths.logsDir)
    .flatMap((name) => readFileSync(join(app.paths.logsDir, name), 'utf8').split(LF))
    .filter((line) => line.includes('http_request') && line.includes(routes.stream.id) && line.includes('503')).length;
}

/** The newest seq of the change log, from the `hello` line. */
async function headSeq(): Promise<number> {
  const run = await app.runCli(['events', '--json']);
  expect(run.code, run.stdout).toBe(0);
  const hello = eventsOf(run.stdout)[0];
  if (hello?.type !== 'hello') throw new Error('no hello line');
  return hello.headSeq;
}

/** A time of the chain log, in the format the configuration below names (UTC). */
const chainTime = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19)}Z`;

/** Session rules and a chain log, so that a session labelled `build step Q` can be completed by an attempt row. */
async function configureAttempts(sandbox: UserSandbox): Promise<void> {
  chainLog = join(sandbox.root, 'chain.log');
  writeFileSync(chainLog, '');
  const sets: Readonly<Record<string, unknown>> = {
    session_rules: [{ match: 'STEP=([A-Z]):', label: 'build step {1}' }],
    chain_log: chainLog,
    attempts: {
      label_prefix: 'build step ',
      time_format: '%Y-%m-%dT%H:%M:%S%z',
      start: String.raw`^(?<time>\S+) STEP (?<part>[A-Z]) START attempt (?<n>[0-9]+)`,
      end: String.raw`^(?<time>\S+) STEP (?<part>[A-Z]) END exit=(?<exit>[0-9]+) status=(?<status>[A-Z]+)`,
    },
  };
  const args = Object.entries(sets).flatMap(([key, value]) => ['--set', `${key}=${JSON.stringify(value)}`]);
  const run = await sandbox.runCli(['configure', '--user', ...args, '--reason', 'test harness']);
  expect(run.code, run.stdout + run.stderr).toBe(0);
}

/** The changes of the new session that the follower has printed so far. */
function liveChanges(lines: readonly string[]): Extract<CliEvent, { type: 'change' }>[] {
  return eventsOf(lines.join(LF)).flatMap((line) =>
    line.type === 'change' && line.sessionId === LIVE_ID ? [line] : [],
  );
}

describe('TC-EVW-09 events and wait against a real app instance', { timeout: 180_000 }, () => {
  beforeAll(async () => {
    const sandbox = await createUserSandbox({ purpose: 'events-wait', fakeClaude: null });
    // the demo writes its Claude home where the sandbox expects one: `<root>/claude-home`
    demo = await buildDemo({ root: sandbox.root, nowMs: Date.now() - 60_000, letters: ['C', 'D'] });
    expect(demo.claudeHome).toBe(sandbox.paths.claudeHome);
    await configureAttempts(sandbox);
    app = await sandbox.start();
    await waitFor(
      async () => {
        for (const id of [demo.sessions.C.sessionId, demo.sessions.D.sessionId]) {
          if ((await app.api().get(`/api/v3/sessions/${id}`)).status !== 200) return false;
        }
        return true;
      },
      { what: 'the two demo sessions to be imported', timeoutMs: 90_000, intervalMs: 250 },
    );
  }, 240_000);

  afterAll(async () => {
    await stopStreaming();
    await killAllTracked();
  }, 120_000);

  it('events prints the hello line alone and ends, with nothing on stderr', async () => {
    const json = await app.runCli(['events', '--json']);
    expect(json.code, json.stderr).toBe(0);
    expect(json.stderr).toBe('');
    const [hello, ...rest] = eventsOf(json.stdout);
    expect(rest).toEqual([]);
    expect(hello?.type).toBe('hello');

    const text = await app.runCli(['events']);
    expect(text.code, text.stderr).toBe(0);
    // the program is mcs here: the note about the old default must not show for a command that never had it
    expect(text.stderr).toBe('');
    expect(text.stdout).toMatch(/^\S+ hello instance [0-9a-f-]{8} epoch \S+ head #[0-9]+\n$/);
  });

  it('events --since 0 replays the change log up to the head and says how many lines that were', async () => {
    const run = await app.runCli(['events', '--since', '0', '--json']);
    expect(run.code, run.stderr).toBe(0);
    const lines = eventsOf(run.stdout);
    const hello = lines[0];
    const end = lines[lines.length - 1];
    if (hello?.type !== 'hello' || end?.type !== 'end') throw new Error('the replay has no hello or no end line');
    const changes = lines.slice(1, -1).map((line) => {
      if (line.type !== 'change') throw new Error(`a ${line.type} line inside the replay`);
      return line;
    });
    expect(end).toMatchObject({ headSeq: hello.headSeq, count: changes.length });
    expect(changes.every((change) => change.kind === 'session')).toBe(true);
    const ids = new Set(changes.map((change) => change.sessionId));
    expect(ids).toContain(demo.sessions.C.sessionId);
    expect(ids).toContain(demo.sessions.D.sessionId);
    expect(run.stdout).not.toContain('FIXTURE');
  });

  it('wait on a condition that already holds exits 0', async () => {
    const run = await app.runCli(['wait', '--session', demo.sessions.D.sessionId, '--until', 'turn_ended', '--json']);
    expect(run.code, run.stdout).toBe(0);
    expect(run.stderr).toBe('');
    expect(waitResultOf(run)).toMatchObject({ outcome: 'met', alreadyTrue: true });
  });

  it('wait for a session that does not exist exits 6', async () => {
    const run = await app.runCli(['wait', '--session', UNKNOWN_ID, '--until', 'turn_ended', '--appear', '1', '--json']);
    expect(run.code, run.stdout).toBe(6);
    expect(waitResultOf(run)).toMatchObject({ outcome: 'missing', state: null });
  });

  it('wait for a condition that does not come exits 4 after the timeout', async () => {
    const run = await app.runCli([
      'wait',
      '--session',
      demo.sessions.C.sessionId,
      '--until',
      'turn_ended',
      '--timeout',
      '2',
      '--json',
    ]);
    expect(run.code, run.stdout).toBe(4);
    const result = waitResultOf(run);
    expect(result.outcome).toBe('timeout');
    expect(result.waitedMs).toBeGreaterThanOrEqual(2000);
  });

  it('--until completed is never concluded from a finished turn: it times out and says what is missing', async () => {
    const run = await app.runCli([
      'wait',
      '--session',
      demo.sessions.D.sessionId,
      '--until',
      'completed',
      '--timeout',
      '2',
    ]);
    expect(run.code, run.stdout).toBe(4);
    expect(run.stdout).toContain('completion not_terminal');
    expect(run.stdout).toContain('--until turn_ended');
  });

  it('changes that arrive while both commands follow the stream are lines, and they end the wait', async () => {
    const before = await openStreams();
    const follower = followEvents(['--follow', '--json']);
    // the timeout ends the process by itself, also when an assertion below fails first
    const waiting = app.runCli([
      'wait',
      '--session',
      LIVE_ID,
      '--until',
      'turn_ended',
      '--appear',
      '60',
      '--timeout',
      '60',
      '--json',
    ]);
    // both commands hold their stream before the session exists, so what they learn about it came over the stream
    await waitFor(async () => (await openStreams()) >= before + 2, {
      what: 'the two streams to be open',
      timeoutMs: 30_000,
      intervalMs: 100,
    });
    const session = syntheticSession(LIVE_ID);
    session.start();
    const first = await waitFor(() => liveChanges(follower.lines)[0] ?? null, {
      what: 'a change line of the new session',
      timeoutMs: 30_000,
      intervalMs: 100,
    });
    expect(first).toMatchObject({ kind: 'session', op: 'upsert' });
    expect(first.session?.state).not.toBe('turn_ended');
    session.finish();

    const run = await waiting;
    expect(run.code, run.stdout).toBe(0);
    // the condition was seen false (the turn ran) before it was seen true
    expect(waitResultOf(run)).toMatchObject({ outcome: 'met', alreadyTrue: false, state: { state: 'turn_ended' } });
    await waitFor(() => liveChanges(follower.lines).find((line) => line.session?.state === 'turn_ended') ?? null, {
      what: 'the change line of the finished turn',
      timeoutMs: 30_000,
      intervalMs: 100,
    });
    expect(follower.lines.join(LF)).not.toContain('FIXTURE');
    await stopStreaming();
  });

  it('needs_you: a registry entry that waits for a permission ends the wait once it has held', async () => {
    syntheticSession(NEEDS_ID).start();
    await imported(NEEDS_ID);
    await noStreams();
    const waiting = app.runCli(['wait', '--session', NEEDS_ID, '--until', 'needs_you', '--timeout', '60', '--json']);
    await streamsOpen(1);
    // A live process of this test stands for the claude of the session. Without hooks an unchanged registry entry counts as
    // fresh for two polls after it was read (and again when the reader repeats it a minute later): the default hold of 3 s
    // fits inside that, a much longer one would not.
    writeRegistryEntry(app.paths.claudeHome, {
      pid: process.pid,
      sessionId: NEEDS_ID,
      status: 'waiting',
      waitingFor: 'permission to use a tool',
      cwd: demo.repo,
      startedAt: Date.now(),
    });
    try {
      const run = await waiting;
      expect(run.code, run.stdout).toBe(0);
      const result = waitResultOf(run);
      expect(result).toMatchObject({
        outcome: 'met',
        alreadyTrue: false,
        state: { state: 'waiting_input', rule: 'S-6b', waitReason: 'permission' },
        attention: { posture: 'needs_you', reason: 'permission' },
      });
      // the default hold of needs_you
      expect(result.waitedMs).toBeGreaterThanOrEqual(3000);
    } finally {
      removeRegistryEntry(app.paths.claudeHome, process.pid);
    }
  });

  it('completed is met by the attempt row of the chain log, never by the finished turn before it', async () => {
    const session = syntheticSession(ATTEMPT_ID, 'FIXTURE Run STEP=Q: deploy to staging');
    appendFileSync(chainLog, `${chainTime(Date.now() - 6000)} STEP Q START attempt 1${LF}`);
    session.start();
    session.finish();
    await imported(ATTEMPT_ID);
    await noStreams();
    const waiting = app.runCli(['wait', '--session', ATTEMPT_ID, '--until', 'completed', '--timeout', '90', '--json']);
    await streamsOpen(1);
    appendFileSync(chainLog, `${chainTime(Date.now())} STEP Q END exit=0 status=PASS${LF}`);

    const run = await waiting;
    expect(run.code, run.stdout).toBe(0);
    expect(waitResultOf(run)).toMatchObject({
      outcome: 'met',
      alreadyTrue: false,
      state: { state: 'completed', rule: 'S-1' },
      attention: { posture: 'ended', reason: 'session_done' },
      completion: { outcome: 'completed' },
    });
  });

  it('stream_limit: with every stream taken events refuses and a wait reads the session on a timer instead', async () => {
    const session = syntheticSession(LIMIT_ID);
    session.start();
    await imported(LIMIT_ID);
    await noStreams();
    const held: ClientRequest[] = [];
    try {
      while (held.length < MONITOR_STREAMS) held.push(await holdStream());

      const events = await app.runCli(['events', '--json']);
      expect(events.code, events.stdout).toBe(1);
      const envelope = CliEnvelopeSchema.parse(JSON.parse(events.stdout));
      expect(envelope.error).toMatchObject({ code: 'API_ERROR', hint: 'close a monitor tab or another follower' });

      const refused = refusedStreams();
      const waiting = app.runCli(['wait', '--session', LIMIT_ID, '--until', 'turn_ended', '--timeout', '60', '--json']);
      // the wait read the session (its turn goes on) and then found no free stream
      await waitFor(() => refusedStreams() > refused, {
        what: 'the stream request of the wait to be refused',
        timeoutMs: 30_000,
        intervalMs: 100,
      });
      session.finish();

      const run = await waiting;
      expect(run.code, run.stdout).toBe(0);
      // seen false first, then true, and every stream was still taken: only the poll can have seen it
      expect(waitResultOf(run)).toMatchObject({ outcome: 'met', alreadyTrue: false, state: { state: 'turn_ended' } });
      expect(await openStreams()).toBe(MONITOR_STREAMS);
    } finally {
      for (const stream of held) stream.destroy();
    }
  });

  it('reset: a cursor more than 2000 changes behind gets one reset line, and the replay ends there', async () => {
    const cursor = await headSeq();
    const bulk = join(app.paths.claudeHome, 'projects', 'FIXTURE-bulk');
    mkdirSync(bulk, { recursive: true });
    for (let i = 0; i < BULK_SESSIONS; i += 1) {
      const id = `6b0c2f7e-1d34-4a8b-9c61-${String(i).padStart(12, '0')}`;
      const builder = new TranscriptBuilder({ sessionId: id, cwd: 'FIXTURE/bulk', startMs: Date.now() - 5000 });
      builder.user('FIXTURE bulk prompt');
      builder.assistant({ messageId: `msg_bulk_${String(i)}`, text: 'FIXTURE bulk answer', stop: 'end_turn' });
      builder.write(join(bulk, `${id}.jsonl`));
    }
    await waitFor(async () => (await headSeq()) - cursor > MAX_REPLAY, {
      what: 'more than 2000 changes after the cursor',
      timeoutMs: 180_000,
      intervalMs: 500,
    });

    const run = await app.runCli(['events', '--since', String(cursor), '--json']);
    expect(run.code, run.stderr).toBe(0);
    const [hello, reset, end, ...rest] = eventsOf(run.stdout);
    expect(rest).toEqual([]);
    expect(hello?.type).toBe('hello');
    expect(reset).toMatchObject({ type: 'reset', reason: 'cursor_too_old' });
    if (reset?.type !== 'reset') throw new Error('no reset line');
    expect(reset.headSeq - cursor).toBeGreaterThan(MAX_REPLAY);
    expect(end).toMatchObject({ type: 'end', headSeq: reset.headSeq, count: 0 });
  }, 300_000);

  it('a stopped instance: events refuses and names the command of the app, a wait with timeout 0 still answers', async () => {
    const stopped = await app.runCli(['stop', '--json']);
    expect(stopped.code, stopped.stdout).toBe(0);

    const events = await app.runCli(['events', '--json']);
    expect(events.code).toBe(1);
    const envelope = CliEnvelopeSchema.parse(JSON.parse(events.stdout));
    expect(envelope.error?.code).toBe('INSTANCE_NOT_RUNNING');
    expect(envelope.error?.hint).toContain(`\`${CLI_NAME} start\``);
    expect(envelope.error?.hint).not.toContain('--task');

    const once = await app.runCli([
      'wait',
      '--session',
      demo.sessions.D.sessionId,
      '--until',
      'turn_ended',
      '--timeout',
      '0',
      '--json',
    ]);
    expect(once.code, once.stdout).toBe(0);
    expect(waitResultOf(once).outcome).toBe('met');
  });
});
