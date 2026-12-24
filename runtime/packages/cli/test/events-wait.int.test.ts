// `events` and `wait` through the real built CLI against a real app instance (ADR 0108): the `hello` line, the replay of the
// change log, the exit codes of a wait (0 met, 4 timeout, 6 no such session), a change that arrives while both commands are
// following the stream, and what a stopped instance answers. The two commands are called without a selector, so they also prove
// their default scope (the app). The sandbox is the one of the testkit (`createUserSandbox`): temp folders only, a port of the
// test range, no claude on the PATH; the sessions are the synthetic ones of the testkit demo. No output may hold transcript text.
import { spawn, type ChildProcess } from 'node:child_process';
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
  waitFor,
  type DemoResult,
  type UserInstance,
} from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const LIVE_ID = '5b0c2f7e-1d34-4a8b-9c61-3e2f4a5b6c7d';
const LF = String.fromCharCode(10);

let app: UserInstance;
let demo: DemoResult;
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
function liveSession(): { start(): void; finish(): void } {
  const file = join(demo.projectDir, `${LIVE_ID}.jsonl`);
  const builder = new TranscriptBuilder({ sessionId: LIVE_ID, cwd: demo.repo, startMs: Date.now() - 5000 });
  builder.user('FIXTURE answer with one word');
  const started = builder.lines().length;
  return {
    start: () => {
      builder.write(file);
    },
    finish: () => {
      builder.assistant({ messageId: 'msg_live_final', text: 'FIXTURE done', stop: 'end_turn' });
      builder.appendTo(file, started);
    },
  };
}

/** The changes of the new session that the follower has printed so far. */
function liveChanges(lines: readonly string[]): Extract<CliEvent, { type: 'change' }>[] {
  return eventsOf(lines.join(LF)).flatMap((line) =>
    line.type === 'change' && line.sessionId === LIVE_ID ? [line] : [],
  );
}

describe('events and wait against a real app instance', { timeout: 180_000 }, () => {
  beforeAll(async () => {
    const sandbox = await createUserSandbox({ purpose: 'events-wait', fakeClaude: null });
    // the demo writes its Claude home where the sandbox expects one: `<root>/claude-home`
    demo = await buildDemo({ root: sandbox.root, nowMs: Date.now() - 60_000, letters: ['C', 'D'] });
    expect(demo.claudeHome).toBe(sandbox.paths.claudeHome);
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
    const session = liveSession();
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
