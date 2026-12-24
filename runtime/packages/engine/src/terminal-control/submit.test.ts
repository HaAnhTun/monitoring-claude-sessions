import { FIXTURE_EPOCH_MS, FakeClock } from '@mcs/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakePty } from '../terminal/fake-pty.ts';
import { LEASE_MAX_MS, Session } from '../terminal/session.ts';
import { ControlError } from './errors.ts';
import { VERIFIED_PROMPT_PROFILE, type PromptProfile } from './prompt-profile.ts';
import { submitPrompt } from './submit.ts';
import { STALL_TIMEOUT_MS } from './timing.ts';

const ESC = '\u001b';
const PASTED = (text: string): string => `${ESC}[200~${text}${ESC}[201~`;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

interface Rig {
  readonly pty: FakePty;
  readonly session: Session;
  readonly clock: FakeClock;
  /** The registry word the next read gives. */
  status: string | null;
  turn: boolean;
  submit(text?: string, profile?: PromptProfile): ReturnType<typeof submitPrompt>;
}

function rig(o: { pasteMode?: boolean } = {}): Rig {
  const pty = new FakePty({ pid: 9 });
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  const session = new Session({
    name: 'proj-1',
    cwd: 'D:\\work\\proj',
    pty,
    startedAt: FIXTURE_EPOCH_MS,
    cols: 120,
    rows: 30,
    replayBytes: 4096,
    maxInputBytes: 65_536,
    killTimeoutMs: 3000,
    clock,
    killTree: () => Promise.resolve(),
    onUpdated: () => undefined,
    onEnded: () => undefined,
  });
  if (o.pasteMode ?? true) pty.emitData(`${ESC}[?2004h`);
  const state: Rig = {
    pty,
    session,
    clock,
    status: 'idle',
    turn: false,
    submit: (text = 'fix the test', profile = VERIFIED_PROMPT_PROFILE) =>
      submitPrompt({
        target: session,
        text,
        profile,
        clock,
        registryStatus: () => state.status,
        turnStarted: () => state.turn,
      }),
  };
  return state;
}

/** Runs the submission to its end over fake time; the result or the error it gave. */
async function outcome(work: Promise<unknown>, ms = STALL_TIMEOUT_MS + 1000): Promise<unknown> {
  const settled = work.then(
    (value) => value,
    (error: unknown) => error,
  );
  await vi.advanceTimersByTimeAsync(ms);
  return settled;
}

const refusal = (code: string, issue?: string): unknown =>
  expect.objectContaining({
    name: 'ControlError',
    code,
    ...(issue === undefined ? {} : { details: [{ path: 'text', issue }] }),
  });

describe('TC-CTL-13 submitPrompt: the profile gate', () => {
  it('types nothing while the profile is not verified', async () => {
    const t = rig();
    const profile = { ...VERIFIED_PROMPT_PROFILE, verifiedAt: null };
    await expect(t.submit('hello', profile)).rejects.toEqual(refusal('prompt_unverified'));
    expect(t.pty.written).toEqual([]);
    expect(t.session.beginControlWrite()).not.toBeNull();
  });
});

describe('TC-CTL-14 submitPrompt: the sequence', () => {
  it('pastes, waits, sends one CR and resolves once the turn started', async () => {
    const t = rig();
    const work = t.submit('one\ntwo');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.pty.writtenText).toBe(PASTED('one\ntwo'));
    await vi.advanceTimersByTimeAsync(VERIFIED_PROMPT_PROFILE.submitDelayMs - 1);
    expect(t.pty.writtenText).toBe(PASTED('one\ntwo'));
    await vi.advanceTimersByTimeAsync(1);
    expect(t.pty.writtenText).toBe(`${PASTED('one\ntwo')}\r`);
    t.status = 'busy';
    expect(await outcome(work)).toEqual({ text: 'one\ntwo', bytes: 7, lineCount: 2, mode: 'paste' });
    expect(t.pty.written).toHaveLength(2);
  });

  it('types a single line without markers when the application did not ask for bracketed paste', async () => {
    const t = rig({ pasteMode: false });
    t.turn = true;
    expect(await outcome(t.submit('h\u00e9llo'))).toMatchObject({ mode: 'typed', bytes: 6 });
    expect(t.pty.writtenText).toBe('h\u00e9llo\r');
  });

  it('writes the boundary key of the profile before CR', async () => {
    const t = rig();
    t.turn = true;
    await outcome(t.submit('x', { ...VERIFIED_PROMPT_PROFILE, extraBoundaryKey: ' ' }));
    expect(t.pty.written.map(String)).toEqual([PASTED('x'), ' ', '\r']);
  });

  it('takes a permission dialog as the start of the turn', async () => {
    const t = rig();
    const work = t.submit();
    await vi.advanceTimersByTimeAsync(VERIFIED_PROMPT_PROFILE.submitDelayMs);
    t.status = 'waiting';
    expect(await outcome(work)).toMatchObject({ mode: 'paste' });
  });

  it('accepts other evidence of a short turn that is idle again', async () => {
    const t = rig();
    const work = t.submit();
    await vi.advanceTimersByTimeAsync(VERIFIED_PROMPT_PROFILE.submitDelayMs);
    t.turn = true;
    expect(await outcome(work)).toMatchObject({ mode: 'paste' });
  });

  it('keeps the keys a person presses during the sequence until the CR is out', async () => {
    const t = rig();
    t.turn = true;
    const work = t.submit('prompt');
    await vi.advanceTimersByTimeAsync(100);
    t.session.write('person');
    await outcome(work);
    expect(t.pty.writtenText).toBe(`${PASTED('prompt')}\rperson`);
  });

  it('reports a stall when no turn starts after the CR, and releases the lease', async () => {
    const t = rig();
    const result = await outcome(t.submit());
    expect(result).toEqual(refusal('prompt_stalled', 'no_turn'));
    expect(t.pty.writtenText).toBe(`${PASTED('fix the test')}\r`);
    expect(t.session.beginControlWrite()).not.toBeNull();
  });

  it('refuses a second prompt for the same terminal until the first one is settled', async () => {
    const t = rig();
    const first = outcome(t.submit('first'), 0);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(t.submit('second')).rejects.toEqual(refusal('session_busy'));
    t.status = 'busy';
    await vi.advanceTimersByTimeAsync(1000);
    await first;
    t.status = 'idle';
    t.turn = true;
    expect(await outcome(t.submit('third'))).toMatchObject({ mode: 'paste' });
    expect(t.pty.writtenText).not.toContain('second');
  });

  it('refuses while another writer holds the lease', async () => {
    const t = rig();
    const lease = t.session.beginControlWrite();
    await expect(t.submit()).rejects.toEqual(refusal('session_busy'));
    expect(t.pty.written).toEqual([]);
    lease?.end();
  });
});

describe('TC-CTL-14 submitPrompt: never types outside idle', () => {
  it.each([
    ['busy', 'session_busy'],
    ['waiting', 'session_blocked'],
    ['shell', 'not_observable'],
    [null, 'not_observable'],
  ] as const)('writes nothing while the registry says %s', async (status, code) => {
    const t = rig();
    t.status = status;
    await expect(t.submit()).rejects.toEqual(refusal(code));
    expect(t.pty.written).toEqual([]);
    expect(t.session.beginControlWrite()).not.toBeNull();
  });

  it('sends no CR when a dialog opened after the paste: a blind CR would answer it', async () => {
    const t = rig();
    const work = t.submit('prompt');
    await vi.advanceTimersByTimeAsync(10);
    t.status = 'waiting';
    expect(await outcome(work)).toEqual(refusal('prompt_stalled', 'not_idle_before_submit'));
    expect(t.pty.writtenText).toBe(PASTED('prompt'));
  });

  it('sends no CR once the lease ran out: the queued keys of a person are already in the box', async () => {
    const t = rig();
    const slow = { ...VERIFIED_PROMPT_PROFILE, submitDelayMs: LEASE_MAX_MS + 1 };
    const work = t.submit('prompt', slow);
    await vi.advanceTimersByTimeAsync(10);
    t.session.write('mine');
    expect(await outcome(work, LEASE_MAX_MS + 100)).toEqual(refusal('prompt_stalled', 'lease_lost'));
    expect(t.pty.writtenText).toBe(`${PASTED('prompt')}mine`);
  });

  it('says that nothing was typed when the first look outlasts the lease', async () => {
    const t = rig();
    let answer: (status: string) => void = () => undefined;
    const work = submitPrompt({
      target: t.session,
      text: 'prompt',
      profile: VERIFIED_PROMPT_PROFILE,
      clock: t.clock,
      registryStatus: () =>
        new Promise<string>((resolve) => {
          answer = resolve;
        }),
      turnStarted: () => false,
    });
    const result = outcome(work, 0);
    t.session.write('mine');
    await vi.advanceTimersByTimeAsync(LEASE_MAX_MS + 1);
    answer('idle');
    expect(await result).toEqual(refusal('session_busy'));
    // Only what the person typed reached the terminal: not the prompt and no CR.
    expect(t.pty.writtenText).toBe('mine');
    expect(t.session.beginControlWrite()).not.toBeNull();
  });

  it('reads an asynchronous registry probe under the lease', async () => {
    const t = rig();
    const heldAtRead: boolean[] = [];
    const work = submitPrompt({
      target: t.session,
      text: 'x',
      profile: VERIFIED_PROMPT_PROFILE,
      clock: t.clock,
      registryStatus: () => {
        const lease = t.session.beginControlWrite();
        heldAtRead.push(lease === null);
        lease?.end();
        return Promise.resolve('idle');
      },
      turnStarted: () => true,
    });
    expect(await outcome(work)).toMatchObject({ mode: 'paste' });
    // The two looks before the CR happen under the lease; the look for the started turn does not need it.
    expect(heldAtRead).toEqual([true, true, false]);
  });

  it.each([
    [0, 'not_observable', undefined, ''],
    [1, 'prompt_stalled', 'not_idle_before_submit', PASTED('x')],
  ] as const)('takes a probe that fails at read %i as not idle', async (failing, code, issue, typed) => {
    const t = rig();
    let reads = 0;
    const work = submitPrompt({
      target: t.session,
      text: 'x',
      profile: VERIFIED_PROMPT_PROFILE,
      clock: t.clock,
      registryStatus: () => (reads++ === failing ? Promise.reject(new Error('unreadable')) : 'idle'),
      turnStarted: () => false,
    });
    expect(await outcome(work)).toEqual(refusal(code, issue));
    expect(t.pty.writtenText).toBe(typed);
  });

  it('writes nothing while a person typed less than 8 seconds ago', async () => {
    const t = rig();
    t.session.write('draft');
    t.clock.advance(7999);
    await expect(t.submit()).rejects.toEqual(refusal('human_active'));
    expect(t.pty.writtenText).toBe('draft');
    t.clock.advance(1);
    t.turn = true;
    expect(await outcome(t.submit())).toMatchObject({ mode: 'paste' });
  });
});

describe('TC-CTL-14 submitPrompt: hostile starts and hostile text never reach the terminal', () => {
  it.each(['!node x.mjs', '  !node x.mjs', '\n!node x.mjs', '/clear', '  /permissions', '\u200b!x', '# note', '& bg'])(
    'refuses %j',
    async (text) => {
      for (const pasteMode of [true, false]) {
        const t = rig({ pasteMode });
        await expect(t.submit(text)).rejects.toEqual(refusal('prompt_invalid', 'leading_mode'));
        expect(t.pty.written).toEqual([]);
      }
    },
  );

  it('refuses a paste breakout', async () => {
    const t = rig();
    await expect(t.submit(`a${ESC}[201~\r!x`)).rejects.toEqual(refusal('prompt_invalid', 'control_character'));
    expect(t.pty.written).toEqual([]);
  });

  it('puts neither the text nor a path into an error', async () => {
    const t = rig();
    const error: unknown = await t.submit('!secret-canary').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ControlError);
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain('secret-canary');
  });

  it('hands on the end of the session', async () => {
    const t = rig();
    const work = t.submit();
    await vi.advanceTimersByTimeAsync(10);
    t.pty.emitExit(0);
    expect(await outcome(work)).toEqual(expect.objectContaining({ code: 'SESSION_ENDED' }));
  });
});
