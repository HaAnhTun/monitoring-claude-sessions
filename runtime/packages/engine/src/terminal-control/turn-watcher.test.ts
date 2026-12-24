// The turn watcher over fake ports (design 5.10): the identity pin, what counts as the turn of a prompt, the wake-ups and
// the ways a wait ends. The clock and the timers are fakes, so nothing waits in real time.
import type { ControlWaitResponse, TerminalLink } from '@mcs/shared';
import { FIXTURE_EPOCH_MS, FakeClock } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { FakePty } from '../terminal/fake-pty.ts';
import { ControlError } from './errors.ts';
import { VERIFIED_PROMPT_PROFILE } from './prompt-profile.ts';
import { FakeMonitor, FakeTerminals, createFakeTimers, type FakeMonitorSession } from './testing.ts';
import { createTurnWatcher, type SubmittedTurn, type TurnWatcher, type WaitSpec } from './turn-watcher.ts';

const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const TOKEN = 'pt_1_0123456789ab';

interface Rig {
  readonly clock: FakeClock;
  readonly monitor: FakeMonitor;
  readonly terminals: FakeTerminals<FakePty>;
  readonly watcher: TurnWatcher;
  readonly name: string;
  advance(ms: number): Promise<void>;
  pending(): number;
  iso(offsetMs?: number): string;
  link(patch: Partial<TerminalLink>): void;
  /** The monitor row of the linked session, since `since` (default: ten seconds ago). */
  row(row: FakeMonitorSession, sessionId?: string): void;
  /** The session is at its prompt after a turn: registry idle, rule S-8b. */
  idle(since?: string, lastActivityAt?: string): void;
  /** A turn runs: registry busy, rule S-7e. */
  working(): void;
  /** A prompt was typed now. */
  submit(): SubmittedTurn;
  wait(over?: Partial<WaitSpec>, signal?: AbortSignal): { outcome: ControlWaitResponse | null; error: unknown };
}

async function rig(): Promise<Rig> {
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  const timers = createFakeTimers(clock);
  const monitor = new FakeMonitor();
  const terminals = new FakeTerminals({ clock, createPty: (pid) => new FakePty({ pid }) });
  const watcher = createTurnWatcher({
    clock,
    timers,
    monitor,
    linker: terminals.links,
    terminals,
    profile: VERIFIED_PROMPT_PROFILE,
  });
  const { name } = await terminals.create({ folder: 'D:\\work\\proj' });
  const iso = (offsetMs = 0): string => new Date(clock.now() + offsetMs).toISOString();
  const r: Rig = {
    clock,
    monitor,
    terminals,
    watcher,
    name,
    advance: (ms) => timers.advance(ms),
    pending: () => timers.pending(),
    iso,
    link: (patch) => {
      terminals.links.set(name, patch);
    },
    row: (row, sessionId = S1) => {
      monitor.setSession(sessionId, { ...row, state: { since: iso(-10_000), ...row.state } });
    },
    idle: (since, lastActivityAt) => {
      r.row({ state: { rule: 'S-8b', state: 'waiting_input', since: since ?? iso(-10_000) }, lastActivityAt });
      r.link({ registryStatus: 'idle' });
    },
    working: () => {
      r.row({ state: { rule: 'S-7e', state: 'working' }, lastActivityAt: iso() });
      r.link({ registryStatus: 'busy' });
    },
    submit: () => {
      const turn: SubmittedTurn = {
        token: TOKEN,
        submittedAt: clock.now(),
        fingerprint: '0123456789ab',
        baseline: watcher.baseline(name),
      };
      watcher.noteSubmitted(name, turn);
      return turn;
    },
    wait: (over = {}, signal = new AbortController().signal) => {
      const result: { outcome: ControlWaitResponse | null; error: unknown } = { outcome: null, error: null };
      watcher.waitFor({ name, timeoutMs: 120_000, ...over }, signal).then(
        (outcome) => {
          result.outcome = outcome;
        },
        (error: unknown) => {
          result.error = error;
        },
      );
      return result;
    },
  };
  terminals.links.set(name, {
    status: 'linked',
    sessionId: S1,
    basis: 'registry-pid',
    confidence: 'high',
    since: iso(-30_000),
    claudePid: 5001,
    transcript: 'tracked',
    registryStatus: 'idle',
  });
  r.idle(undefined, iso(-10_000));
  return r;
}

describe('TC-CTL-45 the identity pin', () => {
  it('evaluates a ready session at once', async () => {
    const r = await rig();
    expect(r.watcher.evaluate(r.name).brief).toMatchObject({ readiness: 'ready', rule: 'S-8b' });
    const done = r.wait();
    await r.advance(0);
    expect(done.outcome).toMatchObject({ outcome: 'ready', turn: null, elapsedMs: 0 });
    expect(r.pending()).toBe(0);
  });

  it('ends a wait with `replaced` when the session id of the link changes, whatever the new one looks like', async () => {
    const r = await rig();
    r.working();
    const done = r.wait();
    await r.advance(10);
    expect(done.outcome).toBeNull();
    // `/clear`: a new session id that is ready
    r.row({ state: { rule: 'S-8b', state: 'waiting_input' } }, S2);
    r.link({ sessionId: S2, previousSessionIds: [S1], registryStatus: 'idle' });
    await r.advance(0);
    expect(done.outcome?.outcome).toBe('replaced');
  });

  it('ends a wait with `replaced` when the same name runs another process', async () => {
    const r = await rig();
    r.working();
    const done = r.wait();
    await r.advance(10);
    r.terminals.restart(r.name);
    r.idle();
    await r.advance(1000);
    expect(done.outcome?.outcome).toBe('replaced');
  });

  it('a wait after a prompt is pinned to the session of the prompt, not to the one it finds', async () => {
    const r = await rig();
    r.submit();
    r.row({ state: { rule: 'S-8b', state: 'waiting_input' } }, S2);
    r.link({ sessionId: S2 });
    const done = r.wait({ after: TOKEN });
    await r.advance(0);
    expect(done.outcome?.outcome).toBe('replaced');
  });

  it('adopts the first session id of a terminal that had none', async () => {
    const r = await rig();
    r.link({ status: 'pending', sessionId: null, registryStatus: null, transcript: 'none' });
    const done = r.wait();
    await r.advance(10);
    r.link({ status: 'linked', sessionId: S1, registryStatus: 'idle', transcript: 'tracked' });
    await r.advance(1000);
    expect(done.outcome?.outcome).toBe('ready');
  });
});

describe('TC-CTL-46 blocked and ended', () => {
  it('a dialog ends the wait with `blocked`, the evidence being the phrases of the monitor', async () => {
    const r = await rig();
    r.working();
    const done = r.wait();
    await r.advance(10);
    const evidence = ['a', 'b', 'c', 'd'].map((text) => ({ kind: 'registry:registry_status', at: null, text }));
    r.row({ state: { rule: 'S-6a', state: 'waiting_input', waitReason: 'permission', evidence } });
    r.link({ registryStatus: 'waiting', waitingFor: 'permission prompt' });
    await r.advance(0);
    expect(done.outcome).toMatchObject({
      outcome: 'blocked',
      state: { readiness: 'blocked', reason: 'permission' },
      evidence: ['a', 'b', 'c'],
    });
  });

  it('a terminal that ends gives `ended`, also when the wait did not ask for it', async () => {
    const r = await rig();
    r.working();
    const done = r.wait({ until: ['ready'] });
    await r.advance(10);
    await r.terminals.kill(r.name);
    await r.advance(0);
    expect(done.outcome?.outcome).toBe('ended');
    expect(done.outcome?.state.readiness).toBe('ended');
    const later = r.wait();
    await r.advance(0);
    expect(later.outcome?.outcome).toBe('ended');
  });

  it('`until` leaves out what was not asked for', async () => {
    const r = await rig();
    const done = r.wait({ until: ['blocked'], timeoutMs: 5000 });
    await r.advance(4999);
    expect(done.outcome).toBeNull();
    await r.advance(1);
    expect(done.outcome).toMatchObject({ outcome: 'timeout', elapsedMs: 5000 });
    expect(r.pending()).toBe(0);
  });
});

describe('TC-CTL-47 the turn of a prompt', () => {
  it('the ready state of before the prompt does not end a wait after it', async () => {
    const r = await rig();
    r.submit();
    const done = r.wait({ after: TOKEN, timeoutMs: 3000 });
    await r.advance(3000);
    expect(done.outcome).toMatchObject({ outcome: 'timeout', turn: TOKEN });
  });

  it('is ready when the turn was seen to start and the monitor saw it end', async () => {
    const r = await rig();
    r.submit();
    const done = r.wait({ after: TOKEN });
    await r.advance(100);
    r.working();
    await r.advance(2000);
    expect(done.outcome).toBeNull();
    r.idle(r.iso(), r.iso());
    await r.advance(VERIFIED_PROMPT_PROFILE.readySettleMs + 1000);
    expect(done.outcome).toMatchObject({ outcome: 'ready', turn: TOKEN });
  });

  it('a registry that is idle again while the monitor still shows the old turn is not the end', async () => {
    const r = await rig();
    r.submit();
    const done = r.wait({ after: TOKEN });
    r.link({ registryStatus: 'busy' });
    await r.advance(200);
    r.link({ registryStatus: 'idle' });
    await r.advance(3000);
    expect(done.outcome).toBeNull();
    // the importer arrives: the records of the new turn; the registry stamp of S-8b is still the old one
    r.idle(r.iso(-60_000), r.iso(-2000));
    r.monitor.changed();
    await r.advance(100);
    expect(done.outcome?.outcome).toBe('ready');
  });

  it('a registry stamp of S-8b after the prompt is not the end while the monitor still shows the old turn', async () => {
    const r = await rig();
    r.submit();
    const done = r.wait({ after: TOKEN });
    await r.advance(100);
    r.link({ registryStatus: 'busy' });
    await r.advance(200);
    // `since` of S-8b is the time the registry was last observed: every change and every repeat stamps a new one
    r.idle(r.iso(), r.iso(-60_000));
    r.monitor.changed();
    await r.advance(3000);
    expect(done.outcome).toBeNull();
    r.idle(r.iso(), r.iso(-63_000));
    r.monitor.changed();
    await r.advance(3000);
    expect(done.outcome).toBeNull();
    // the importer arrives with the records of the turn
    r.idle(r.iso(), r.iso(-2000));
    r.monitor.changed();
    await r.advance(VERIFIED_PROMPT_PROFILE.readySettleMs + 1000);
    expect(done.outcome?.outcome).toBe('ready');
  });

  it('a new registry stamp of S-8b does not put a ready session back to settling', async () => {
    const r = await rig();
    r.idle(r.iso(), r.iso(-60_000));
    expect(r.watcher.evaluate(r.name).readiness).toMatchObject({ readiness: 'ready', via: 'turn_ended' });
  });

  it('a turn shorter than every poll counts by the transcript: activity, a larger tool count or usage', async () => {
    for (const grown of [{ lastActivityAt: 'now' as const }, { toolCallCount: 1 }, { usageTotal: 120 }]) {
      const r = await rig();
      const turn = r.submit();
      expect(r.watcher.turnStarted(r.name, turn)).toBe(false);
      await r.advance(200);
      r.row({
        state: { rule: 'S-8e', state: 'turn_ended', turnOutcome: 'ok', since: r.iso() },
        lastActivityAt: 'lastActivityAt' in grown ? r.iso() : r.iso(-60_000),
        toolCallCount: 'toolCallCount' in grown ? grown.toolCallCount : 0,
        usageTotal: 'usageTotal' in grown ? grown.usageTotal : 0,
      });
      expect(r.watcher.turnStarted(r.name, turn), Object.keys(grown)[0]).toBe(true);
      const done = r.wait({ after: TOKEN });
      await r.advance(VERIFIED_PROMPT_PROFILE.readySettleMs + 1000);
      expect(done.outcome?.outcome, Object.keys(grown)[0]).toBe('ready');
    }
  });

  it('a fresh child is not done with its first prompt before the monitor has its transcript', async () => {
    const r = await rig();
    r.monitor.removeSession(S1);
    r.link({ transcript: 'none' });
    expect(r.watcher.evaluate(r.name).readiness).toMatchObject({ readiness: 'ready', via: 'registry_only' });
    r.submit();
    const done = r.wait({ after: TOKEN });
    r.link({ registryStatus: 'busy' });
    await r.advance(500);
    r.link({ registryStatus: 'idle' });
    await r.advance(3000);
    expect(done.outcome).toBeNull();
    r.row({ state: { rule: 'S-8e', state: 'turn_ended', turnOutcome: 'ok', since: r.iso() }, lastActivityAt: r.iso() });
    r.link({ transcript: 'tracked' });
    await r.advance(VERIFIED_PROMPT_PROFILE.readySettleMs + 1000);
    expect(done.outcome?.outcome).toBe('ready');
  });

  it('a dialog of the new turn ends the wait after a prompt', async () => {
    const r = await rig();
    r.submit();
    const done = r.wait({ after: TOKEN });
    r.link({ registryStatus: 'waiting', waitingFor: 'permission prompt' });
    await r.advance(0);
    expect(done.outcome?.outcome).toBe('blocked');
  });

  it('keeps the turns of a terminal, the last 32 of them, and refuses a token it does not know', async () => {
    const r = await rig();
    const turn = r.submit();
    expect(r.watcher.turn(r.name, TOKEN)).toEqual(turn);
    expect(r.watcher.lastTurn(r.name)).toEqual(turn);
    for (let i = 2; i <= 33; i += 1) r.watcher.noteSubmitted(r.name, { ...turn, token: `pt_${String(i)}_x` });
    expect(r.watcher.turn(r.name, TOKEN)).toBeNull();
    const done = r.wait({ after: TOKEN });
    await r.advance(0);
    expect(done.error).toBeInstanceOf(ControlError);
    expect(done.error).toMatchObject({ code: 'prompt_invalid', details: [{ path: 'after', issue: 'unknown_turn' }] });
    await r.terminals.kill(r.name);
    expect(r.watcher.lastTurn(r.name)).toBeNull();
  });

  it('the baseline is the session, the activity, the usage and the tool count of before the prompt', async () => {
    const r = await rig();
    r.row({
      state: { rule: 'S-8b', state: 'waiting_input' },
      lastActivityAt: '2026-01-01T00:00:00.000Z',
      toolCallCount: 4,
      usageTotal: 90,
    });
    expect(r.watcher.baseline(r.name)).toEqual({
      sessionId: S1,
      lastActivityAt: '2026-01-01T00:00:00.000Z',
      toolCallCount: 4,
      usageTotal: 90,
    });
    r.monitor.broken = true;
    expect(r.watcher.baseline(r.name)).toEqual({
      sessionId: S1,
      lastActivityAt: null,
      toolCallCount: 0,
      usageTotal: null,
    });
    // a monitor that fails is no evidence
    expect(r.watcher.evaluate(r.name).readiness.readiness).toBe('not_observable');
  });
});

describe('TC-CTL-48 the other ends of a wait', () => {
  it('take over, pause and revoke cancel the waits of a name, or all of them', async () => {
    const r = await rig();
    r.working();
    const taken = r.wait();
    r.watcher.cancelFor('another-1', new ControlError('taken_over'));
    await r.advance(0);
    expect(taken.error).toBeNull();
    r.watcher.cancelFor(r.name, new ControlError('taken_over'));
    await r.advance(0);
    expect(taken.error).toMatchObject({ code: 'taken_over' });
    const paused = r.wait();
    r.watcher.cancelAll(new ControlError('control_disabled'));
    await r.advance(0);
    expect(paused.error).toMatchObject({ code: 'control_disabled' });
    expect(r.pending()).toBe(0);
  });

  it('an aborted signal rejects with its reason, before and during the wait', async () => {
    const r = await rig();
    r.working();
    const during = new AbortController();
    const first = r.wait({}, during.signal);
    during.abort(new ControlError('grant_required'));
    const before = new AbortController();
    before.abort(new ControlError('grant_required'));
    const second = r.wait({}, before.signal);
    await r.advance(0);
    expect(first.error).toMatchObject({ code: 'grant_required' });
    expect(second.error).toMatchObject({ code: 'grant_required' });
    expect(r.pending()).toBe(0);
  });

  it('dispose ends every wait, takes the listeners off and refuses new ones', async () => {
    const r = await rig();
    r.working();
    const done = r.wait();
    expect(r.monitor.listeners).toBe(1);
    r.watcher.dispose();
    r.watcher.dispose();
    const after = r.wait();
    await r.advance(0);
    expect(done.error).toMatchObject({ code: 'control_disabled' });
    expect(after.error).toMatchObject({ code: 'control_disabled' });
    expect(r.monitor.listeners).toBe(0);
    expect(r.pending()).toBe(0);
  });
});

describe('TC-CTL-49 the wake-ups', () => {
  it('coalesces the commits of the monitor for 100 ms', async () => {
    const r = await rig();
    r.working();
    const done = r.wait();
    await r.advance(10);
    r.row({ state: { rule: 'S-8b', state: 'waiting_input' } });
    r.link({ registryStatus: 'busy' });
    r.row({ state: { rule: 'S-6a', state: 'waiting_input', waitReason: 'permission' } });
    r.monitor.changed();
    r.monitor.changed();
    await r.advance(99);
    expect(done.outcome).toBeNull();
    await r.advance(1);
    expect(done.outcome?.outcome).toBe('blocked');
  });

  it('polls every second while a wait is open, and holds no timer otherwise', async () => {
    const r = await rig();
    expect(r.pending()).toBe(0);
    r.working();
    const done = r.wait({ timeoutMs: 60_000 });
    // no listener tells of this change: the poll finds it
    r.monitor.setSession(S1, { state: { rule: 'S-6a', state: 'waiting_input', waitReason: 'permission' } });
    await r.advance(999);
    expect(done.outcome).toBeNull();
    await r.advance(1);
    expect(done.outcome?.outcome).toBe('blocked');
    expect(r.pending()).toBe(0);
  });
});
