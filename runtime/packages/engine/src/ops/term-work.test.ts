// TC-CTL-98..99: the operations that work on a session (`term new`, `prompt`, `wait`, `result`, `interrupt`, `kill`, `note`,
// ADR 0119): the checks before anything is sent, the wait loop of calls of at most 240 s up to `--timeout`, and what a wait
// and a prompt after a spawn become. The app is scripted and the clock is moved by the scripted answers.
import path from 'node:path';

import type { ControlWaitOutcome } from '@mcs/shared';
import { useTempDirs } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import type { ControlHttpAttempt, ControlHttpCall } from '../terminal-control/client.ts';
import { userOpContext } from '../user-instance/paths.ts';
import type { ProbeResult } from './probe.ts';
import {
  interruptSession,
  killSession,
  newSession,
  noteSession,
  promptSession,
  sessionResult,
  waitSession,
} from './term-work.ts';
import type { TermDeps } from './term.ts';
import type { OpContext } from './workspace.ts';

const makeTemp = useTempDirs();
const BEARER = `cawg_${'b'.repeat(43)}`;
const TOKEN = 'pt_1_0123456789ab';
const AT = '2026-12-25T10:00:00.000Z';
const STATE = {
  readiness: 'ready',
  reason: null,
  lifecycle: 'turn_ended',
  rule: 'S-8b',
  basis: null,
  confidence: null,
};

function harness(answer: (call: ControlHttpCall, clock: { advance(ms: number): void }) => ControlHttpAttempt) {
  const home = makeTemp('term-work').path;
  let now = 1_000_000;
  const clock = { now: () => now, advance: (ms: number) => void (now += ms) };
  const calls: ControlHttpCall[] = [];
  const ctx: OpContext = userOpContext({
    skillDir: path.join(home, 'skill'),
    runtimeDir: path.join(home, 'runtime'),
    launcherPath: 'launcher',
    env: { MCS_HOME: home, CAW_GRANT: BEARER },
    clock: { now: clock.now },
    log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined } as never,
  });
  const deps: TermDeps = {
    probe: () =>
      Promise.resolve({
        state: 'running',
        url: 'http://127.0.0.1:18111',
        identity: { instanceId: '0f8fad5b-d9cb-469f-a165-70867728950e' },
      } as ProbeResult),
    transport: (call) => {
      calls.push(call);
      return Promise.resolve(answer(call, clock));
    },
  };
  return { ctx, deps, calls };
}

const ok = (body: unknown): ControlHttpAttempt => ({ ok: true, status: 200, body: JSON.stringify(body) });
const refusal = (status: number, code: string): ControlHttpAttempt => ({
  ok: true,
  status,
  body: JSON.stringify({ error: { code, message: 'A sentence.', requestId: 'r-000000000000' } }),
});
const waited = (outcome: ControlWaitOutcome, elapsedMs = 0) => ({
  outcome,
  state: STATE,
  turn: null,
  evidence: [],
  elapsedMs,
});
const timeoutOf = (call: ControlHttpCall): number =>
  Number(new URL(call.path, 'http://x').searchParams.get('timeoutMs'));

describe('TC-CTL-98 the wait loop', () => {
  it('asks in calls of at most 240 s until --timeout, and answers the timeout with the whole time', async () => {
    const app = harness((call, clock) => {
      clock.advance(timeoutOf(call));
      return ok(waited('timeout', timeoutOf(call)));
    });
    const answer = await waitSession(app.ctx, { name: 'api-1', timeoutMs: 600_000 }, app.deps);
    expect(app.calls.map(timeoutOf)).toEqual([240_000, 240_000, 120_000]);
    expect(answer).toMatchObject({ name: 'api-1', outcome: 'timeout', elapsedMs: 600_000 });
  });

  it('ends with the first outcome that is not a timeout, and keeps the token and the conditions in every call', async () => {
    let n = 0;
    const app = harness((_call, clock) => {
      clock.advance(240_000);
      n += 1;
      return ok(waited(n < 3 ? 'timeout' : 'blocked'));
    });
    const answer = await waitSession(
      app.ctx,
      { name: 'api-1', after: TOKEN, until: ['ready', 'blocked'], timeoutMs: 1_800_000 },
      app.deps,
    );
    expect(answer.outcome).toBe('blocked');
    expect(app.calls).toHaveLength(3);
    for (const call of app.calls) expect(call.path).toContain(`after=${TOKEN}&until=ready%2Cblocked&`);
  });

  it('looks once for --timeout 0, with the shortest wait of the server', async () => {
    const app = harness((_call, clock) => {
      clock.advance(1000);
      return ok(waited('timeout'));
    });
    await waitSession(app.ctx, { name: 'api-1', timeoutMs: 0 }, app.deps);
    expect(app.calls.map(timeoutOf)).toEqual([1000]);
  });

  it('answers ended when a session that was there leaves the scope between two calls', async () => {
    let n = 0;
    const app = harness((_call, clock) => {
      clock.advance(240_000);
      n += 1;
      return n === 1 ? ok(waited('timeout')) : refusal(404, 'terminal_not_found');
    });
    const answer = await waitSession(app.ctx, { name: 'api-1', timeoutMs: 600_000 }, app.deps);
    expect(answer).toMatchObject({ outcome: 'ended', state: { readiness: 'ended' } });
  });

  it('keeps terminal_not_found a refusal for a session that it never saw', async () => {
    const app = harness(() => refusal(404, 'terminal_not_found'));
    await expect(waitSession(app.ctx, { name: 'nope', timeoutMs: 1000 }, app.deps)).rejects.toMatchObject({
      code: 'CTL_SCOPE',
    });
  });
});

describe('TC-CTL-99 what is checked before anything is sent, and what a spawn and a prompt answer', () => {
  it('refuses a name, a key or a token that has not its shape, as a usage error with nothing sent', async () => {
    const app = harness(() => ok({}));
    const bad = [
      promptSession(app.ctx, { name: '../x', text: 'a', wait: false, timeoutMs: 1 }, app.deps),
      promptSession(app.ctx, { name: 'api-1', text: 'a', key: 'a b', wait: false, timeoutMs: 1 }, app.deps),
      waitSession(app.ctx, { name: 'api-1', after: 'pt_x', timeoutMs: 1 }, app.deps),
      sessionResult(app.ctx, { name: 'api-1', turn: 'first' }, app.deps),
      killSession(app.ctx, { name: 'a/b' }, app.deps),
      interruptSession(app.ctx, { name: '' }, app.deps),
      noteSession(app.ctx, { name: 'a.b', text: 'x' }, app.deps),
    ];
    for (const call of bad) await expect(call).rejects.toMatchObject({ code: 'USAGE' });
    expect(app.calls).toEqual([]);
  });

  it('prompts, and with --wait waits for the turn of that prompt', async () => {
    const app = harness((call) =>
      call.method === 'POST'
        ? ok({ token: TOKEN, submittedAt: AT, state: STATE, duplicate: false })
        : ok(waited('ready')),
    );
    const data = await promptSession(app.ctx, { name: 'api-1', text: 'a', wait: true, timeoutMs: 1000 }, app.deps);
    expect(data).toMatchObject({
      data: { name: 'api-1', token: TOKEN, wait: { outcome: 'ready' } },
      warnings: [],
      waitError: null,
    });
    expect(app.calls[1]?.path).toContain(`/wait?after=${TOKEN}&`);
    const without = await promptSession(app.ctx, { name: 'api-1', text: 'a', wait: false, timeoutMs: 1000 }, app.deps);
    expect(without.data.wait).toBeNull();
  });

  const spawned = (startedReady: boolean, prompt: unknown) =>
    ok({ name: 'app-1', folder: 'app', state: STATE, startedReady, prompt });

  it('starts a session, and with a prompt and --wait waits after its token', async () => {
    const app = harness((call) =>
      call.method === 'POST' ? spawned(true, { token: TOKEN, submittedAt: AT }) : ok(waited('ready')),
    );
    const answer = await newSession(app.ctx, { prompt: 'a', wait: true, timeoutMs: 1000 }, app.deps);
    expect(answer.data).toMatchObject({ name: 'app-1', wait: { outcome: 'ready' } });
    expect(answer.notTyped).toBe(false);
    expect(answer.warnings).toEqual([]);
    expect(app.calls[1]?.path).toContain(`/wait?after=${TOKEN}&`);
  });

  it('says that a prompt was not typed, names the session that stays, and does not wait for it', async () => {
    const app = harness(() => spawned(false, null));
    const answer = await newSession(app.ctx, { prompt: 'a', wait: true, timeoutMs: 1000 }, app.deps);
    expect(answer.notTyped).toBe(true);
    expect(answer.data.wait).toBeNull();
    expect(answer.warnings.join(' ')).toContain('app-1');
    expect(app.calls).toHaveLength(1);
  });

  it('with --wait and no prompt waits until the new session is ready', async () => {
    const app = harness((call) => (call.method === 'POST' ? spawned(false, null) : ok(waited('ready'))));
    const answer = await newSession(app.ctx, { wait: true, timeoutMs: 1000 }, app.deps);
    expect(answer.notTyped).toBe(false);
    expect(answer.data.wait?.outcome).toBe('ready');
    expect(app.calls[1]?.path).not.toContain('after=');
  });
});

describe('TC-CTL-99 a wait that fails after the session was started or the prompt typed', () => {
  const spawned = (prompt: unknown) => ok({ name: 'app-1', folder: 'app', state: STATE, startedReady: true, prompt });
  const sent = ok({ token: TOKEN, submittedAt: AT, state: STATE, duplicate: false });

  it.each([
    [403, 'grant_scope', 'CTL_SCOPE'],
    [429, 'control_budget', 'CTL_SCOPE'],
    [409, 'control_disabled', 'CTL_DENIED'],
  ])('after a spawn keeps the name and the token when the wait answers %i %s', async (status, reason, code) => {
    const app = harness((call) =>
      call.method === 'POST' ? spawned({ token: TOKEN, submittedAt: AT }) : refusal(status, reason),
    );
    const answer = await newSession(app.ctx, { prompt: 'a', wait: true, timeoutMs: 1000 }, app.deps);
    expect(answer.data).toMatchObject({ name: 'app-1', prompt: { token: TOKEN }, wait: null });
    expect(answer.notTyped).toBe(false);
    expect(answer.waitError).toMatchObject({ code, details: { reason } });
    expect(answer.warnings).toHaveLength(1);
    expect(answer.warnings[0]).toContain('WAS sent');
    expect(answer.warnings[0]).toContain(reason);
    expect(answer.warnings[0]).toContain(`term wait app-1 --after ${TOKEN}`);
  });

  it('after a spawn without a prompt names the session and claims no prompt', async () => {
    const app = harness((call) => (call.method === 'POST' ? spawned(null) : refusal(403, 'grant_scope')));
    const answer = await newSession(app.ctx, { wait: true, timeoutMs: 1000 }, app.deps);
    expect(answer.data).toMatchObject({ name: 'app-1', wait: null });
    expect(answer.waitError?.code).toBe('CTL_SCOPE');
    expect(answer.warnings[0]).toContain('term wait app-1`');
    expect(answer.warnings[0]).not.toContain('sent');
  });

  it('after a prompt keeps the token when the wait answers grant_scope', async () => {
    const app = harness((call) => (call.method === 'POST' ? sent : refusal(403, 'grant_scope')));
    const answer = await promptSession(app.ctx, { name: 'api-1', text: 'a', wait: true, timeoutMs: 1000 }, app.deps);
    expect(answer.data).toMatchObject({ name: 'api-1', token: TOKEN, wait: null });
    expect(answer.waitError?.code).toBe('CTL_SCOPE');
    expect(answer.warnings[0]).toContain('WAS sent');
    expect(answer.warnings[0]).toContain(`term wait api-1 --after ${TOKEN}`);
  });

  it('keeps the token when the app stops during the wait, and does not say that nothing was sent', async () => {
    const app = harness((call) => (call.method === 'POST' ? sent : { ok: false, reason: 'refused' }));
    const answer = await promptSession(app.ctx, { name: 'api-1', text: 'a', wait: true, timeoutMs: 1000 }, app.deps);
    expect(answer.data.token).toBe(TOKEN);
    expect(answer.waitError?.code).toBe('INSTANCE_NOT_RUNNING');
    expect(answer.warnings[0]).not.toContain('nothing was sent');
  });
});
