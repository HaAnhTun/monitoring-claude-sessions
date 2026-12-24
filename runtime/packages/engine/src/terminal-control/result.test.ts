// What `result` answers of a turn (design 5.11): the answer of that turn and no other, bounded and labelled as untrusted, and
// a short wait for a transcript that trails the registry. The monitor, the clock and the timers are fakes.
import { createHmac } from 'node:crypto';

import { CONTROL_LIMITS, ControlResultResponseSchema, type ControlResultResponse } from '@mcs/shared';
import { FIXTURE_EPOCH_MS, FakeClock } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import type { DisplayEntry } from '../transcript/entries.ts';
import { ControlError } from './errors.ts';
import { RESULT_FLUSH_WAIT_MS, readResult, type ResultRequest } from './result.ts';
import { FakeMonitor, createFakeTimers, type FakeEntry, type FakeTimers } from './testing.ts';
import type { SubmittedTurn } from './turn-watcher.ts';

const SESSION = '11111111-1111-4111-8111-111111111111';
const SUBMITTED = FIXTURE_EPOCH_MS + 60_000;
const at = (offsetMs: number): string => new Date(SUBMITTED + offsetMs).toISOString();

/** The fingerprint of the audit: keyed, over the text with LF line breaks and no blanks at its ends. */
const fingerprint = (text: string): string =>
  createHmac('sha256', 'test').update(text.replace(/\r\n?/g, '\n').trim(), 'utf8').digest('hex').slice(0, 12);

const prompt = (text: string, ms = 100): DisplayEntry => ({ t: at(ms), k: 'prompt', text });
const say = (text: string, ms = 900): DisplayEntry => ({ t: at(ms), k: 'say', text });
const tool = (ms = 300): DisplayEntry => ({ t: at(ms), k: 'tool', name: 'Bash', summary: '', input: '{}' });
const result = (err: boolean, ms = 400): DisplayEntry => ({ t: at(ms), k: 'result', text: '', err });
const interrupted = (ms = 800): DisplayEntry => ({ t: at(ms), k: 'prompt', text: '[Request interrupted by user]' });
/** A `user` record that the client wrote itself: a loaded skill, the summary of a compaction. */
const injected = (ms: number): FakeEntry => ({ t: at(ms), k: 'prompt', text: 'FIXTURE injected', injected: true });

const TURN: SubmittedTurn = {
  token: 'pt_1_0123456789ab',
  submittedAt: SUBMITTED,
  fingerprint: fingerprint('do it'),
  baseline: { sessionId: SESSION, lastActivityAt: at(-5000), usageTotal: 100, toolCallCount: 0 },
};

/** The turn before the prompt. */
const BEFORE: readonly DisplayEntry[] = [prompt('earlier', -9000), say('earlier answer', -8000)];

interface Rig {
  readonly monitor: FakeMonitor;
  readonly clock: FakeClock;
  readonly timers: FakeTimers;
  transcript(entries: readonly FakeEntry[], o?: { from?: number; partial?: boolean }): void;
  read(over?: Partial<ResultRequest>): Promise<ControlResultResponse>;
  /** A read that is left open, to move the time under it. */
  start(over?: Partial<ResultRequest>): { done: ControlResultResponse | null; error: unknown };
}

function rig(entries?: readonly FakeEntry[]): Rig {
  const clock = new FakeClock(SUBMITTED + 5000);
  const timers = createFakeTimers(clock);
  const monitor = new FakeMonitor();
  monitor.setSession(SESSION, { state: { rule: 'S-8b', state: 'waiting_input' }, usageTotal: 220 });
  if (entries !== undefined) monitor.setTranscript(SESSION, entries);
  const read = (over: Partial<ResultRequest> = {}): Promise<ControlResultResponse> =>
    readResult({
      monitor,
      sessionId: SESSION,
      turn: TURN,
      turnEnded: () => true,
      fingerprint,
      clock,
      timers,
      signal: new AbortController().signal,
      ...over,
    });
  return {
    monitor,
    clock,
    timers,
    transcript: (next, o) => {
      monitor.setTranscript(SESSION, next, o);
    },
    read,
    start: (over) => {
      const state: { done: ControlResultResponse | null; error: unknown } = { done: null, error: null };
      read(over).then(
        (value) => {
          state.done = value;
        },
        (error: unknown) => {
          state.error = error;
        },
      );
      return state;
    },
  };
}

describe('TC-CTL-50 the answer of a turn', () => {
  it('is the last thing said after the prompt of the turn, with its counts, labelled untrusted', async () => {
    const r = rig([
      ...BEFORE,
      prompt('do it'),
      say('working on it', 200),
      tool(),
      result(true),
      tool(500),
      result(false, 600),
      say('done'),
    ]);
    const answer = await r.read();
    expect(answer).toEqual({
      trust: 'untrusted-transcript-text',
      turn: TURN.token,
      text: 'done',
      truncated: false,
      complete: true,
      toolCalls: 2,
      errors: 1,
      tokens: { delta: 120, lowerBound: false },
      matched: 'fingerprint',
      startedAt: at(100),
      endedAt: at(900),
    });
    expect(ControlResultResponseSchema.parse(answer)).toEqual(answer);
    expect(r.monitor.windows).toEqual([
      { sessionId: SESSION, agent: 'main', after: -1, limit: 400, textChars: 20_000, skipInjected: true },
    ]);
  });

  it('goes on past the records that the client injects into a turn: they are no prompt', async () => {
    const r = rig([
      ...BEFORE,
      prompt('do it'),
      say('loading a skill', 200),
      tool(),
      result(false),
      injected(450),
      tool(500),
      result(true, 600),
      say('the answer', 900),
      injected(950),
    ]);
    expect(await r.read()).toMatchObject({
      text: 'the answer',
      complete: true,
      truncated: false,
      toolCalls: 2,
      errors: 1,
      matched: 'fingerprint',
      endedAt: at(900),
    });
  });

  it('takes the prompt with the fingerprint, not one that a person typed after it', async () => {
    const r = rig([...BEFORE, prompt('do it'), say('the answer'), prompt('by hand', 1000), say('not this', 1100)]);
    expect(await r.read()).toMatchObject({ text: 'the answer', matched: 'fingerprint' });
  });

  it('answers an earlier turn with its own answer, also when a later prompt has the same text', async () => {
    const r = rig([
      ...BEFORE,
      prompt('do it'),
      say('first answer'),
      prompt('do it', 10_000),
      tool(10_100),
      say('second answer', 11_000),
    ]);
    expect(await r.read()).toMatchObject({
      text: 'first answer',
      matched: 'fingerprint',
      toolCalls: 0,
      startedAt: at(100),
    });
    const second: SubmittedTurn = {
      ...TURN,
      token: 'pt_2_0123456789ab',
      submittedAt: SUBMITTED + 9900,
      baseline: { ...TURN.baseline, lastActivityAt: at(900) },
    };
    expect(await r.read({ turn: second })).toMatchObject({ text: 'second answer', toolCalls: 1 });
  });

  it('answers an earlier turn with its own answer when no text is the same', async () => {
    const r = rig([
      ...BEFORE,
      prompt('rewritten by the client'),
      say('first answer'),
      prompt('by hand', 10_000),
      say('second answer', 11_000),
    ]);
    expect(await r.read()).toMatchObject({ text: 'first answer', matched: 'time', startedAt: at(100) });
  });

  it('takes a record that is stamped a little before the submission when there is none after it', async () => {
    const r = rig([...BEFORE, prompt('do it', -500), say('the answer', -400)]);
    expect(await r.read()).toMatchObject({ text: 'the answer', matched: 'fingerprint', startedAt: at(-500) });
  });

  it('matches by time when no text is the same, and never a prompt of before the submission', async () => {
    const r = rig([
      prompt('typed just before', -1000),
      say('old', -500),
      prompt('rewritten by the client'),
      say('new'),
    ]);
    expect(await r.read()).toMatchObject({ text: 'new', matched: 'time' });
    // the record of this turn is not there yet: a prompt that was already there when it was typed is not it
    const early = rig([prompt('typed just before', -1000), say('old', -500)]);
    const turn: SubmittedTurn = { ...TURN, baseline: { ...TURN.baseline, lastActivityAt: at(-500) } };
    const open = early.start({ turn });
    await early.timers.advance(RESULT_FLUSH_WAIT_MS);
    expect(open.done).toMatchObject({ text: '', matched: null, complete: false, startedAt: null });
  });

  it('counts an interrupted turn as complete, and its marker is not a next prompt', async () => {
    const r = rig([...BEFORE, prompt('do it'), say('half'), interrupted(950)]);
    expect(await r.read()).toMatchObject({ text: 'half', complete: true, matched: 'fingerprint' });
    const nothing = rig([...BEFORE, prompt('do it'), interrupted()]);
    expect(await nothing.read()).toMatchObject({ text: '', complete: true });
  });

  it('without a turn of the plane reads the last prompt, with no token, no match and no token count', async () => {
    const r = rig([...BEFORE, prompt('by hand'), say('here'), interrupted(950)]);
    expect(await r.read({ turn: null })).toMatchObject({
      turn: null,
      text: 'here',
      matched: null,
      tokens: { delta: null, lowerBound: false },
    });
  });

  it('refuses a turn of another session and a session without a transcript', async () => {
    const other: SubmittedTurn = { ...TURN, baseline: { ...TURN.baseline, sessionId: 'another' } };
    await expect(rig([...BEFORE]).read({ turn: other })).rejects.toMatchObject({ code: 'session_replaced' });
    await expect(rig().read({ turnEnded: () => false })).rejects.toThrow(ControlError);
    // a turn that ended may only lack the import of the transcript: it is waited for
    const r = rig();
    const pending = r.start();
    await r.timers.advance(RESULT_FLUSH_WAIT_MS - 1);
    expect(pending.error).toBeNull();
    await r.timers.advance(1);
    expect(pending.error).toMatchObject({ code: 'not_observable' });
  });
});

describe('TC-CTL-51 the bounds of the text', () => {
  it('cuts at 64 KiB of UTF-8 on a character boundary and says so', async () => {
    const long = `a${'é'.repeat(CONTROL_LIMITS.resultMaxBytes)}`;
    const answer = await rig([prompt('do it'), say(long)]).read();
    expect(answer.truncated).toBe(true);
    expect(Buffer.byteLength(answer.text, 'utf8')).toBe(CONTROL_LIMITS.resultMaxBytes - 1);
    expect(long.startsWith(answer.text)).toBe(true);
    expect(ControlResultResponseSchema.safeParse(answer).success).toBe(true);
    const small = await rig([prompt('do it'), say('0123456789')]).read({ maxBytes: 4 });
    expect(small).toMatchObject({ text: '0123', truncated: true });
  });

  it('says so when the window of the transcript had cut the entry', async () => {
    const r = rig([prompt('do it'), say('long ... [truncated 12 chars]')]);
    expect((await r.read()).truncated).toBe(true);
  });

  it('reads a turn longer than the window as the tail of that turn, and says it is cut', async () => {
    const r = rig();
    r.transcript([tool(), result(false), say('the end')], { from: 900 });
    expect(await r.read()).toMatchObject({ text: 'the end', truncated: true, toolCalls: 1, matched: 'time' });
    // the same tail of before the submission is not this turn
    const old = rig();
    old.transcript([say('the end', -100_000)], { from: 900 });
    const pending = old.start();
    await old.timers.advance(RESULT_FLUSH_WAIT_MS);
    expect(pending.done).toMatchObject({ text: '', complete: false, truncated: false });
  });
});

describe('TC-CTL-52 the flush wait', () => {
  it('waits for the answer that the transcript does not hold yet, and no longer than 3 s', async () => {
    const r = rig([...BEFORE, prompt('do it'), say('before the tool', 200), tool(), result(false)]);
    const pending = r.start();
    await r.timers.advance(1000);
    expect(pending.done).toBeNull();
    r.transcript([...BEFORE, prompt('do it'), say('before the tool', 200), tool(), result(false), say('final')]);
    r.monitor.changed();
    await r.timers.advance(0);
    expect(pending.done).toMatchObject({ text: 'final', complete: true });
    expect(r.timers.pending()).toBe(0);
    expect(r.monitor.listeners).toBe(0);
  });

  it('answers what there is, marked incomplete, when nothing more comes', async () => {
    const r = rig([...BEFORE, prompt('do it')]);
    const pending = r.start();
    await r.timers.advance(RESULT_FLUSH_WAIT_MS - 1);
    expect(pending.done).toBeNull();
    await r.timers.advance(1);
    expect(pending.done).toMatchObject({ text: '', complete: false, endedAt: null, startedAt: at(100) });
    expect(r.monitor.listeners).toBe(0);
  });

  it('does not wait while the turn runs', async () => {
    const r = rig([...BEFORE, prompt('do it'), say('so far')]);
    const answer = await r.read({ turnEnded: () => false });
    expect(answer).toMatchObject({ text: 'so far', complete: false, endedAt: null });
    expect(r.timers.pending()).toBe(0);
  });

  it('says the token count is a lower bound while the import lags', async () => {
    const r = rig();
    r.transcript([prompt('do it'), say('x')], { partial: true });
    expect((await r.read()).tokens).toEqual({ delta: 120, lowerBound: true });
  });

  it('stops waiting when the caller is gone', async () => {
    const r = rig([...BEFORE, prompt('do it')]);
    const abort = new AbortController();
    const pending = r.start({ signal: abort.signal });
    await r.timers.advance(10);
    abort.abort(new ControlError('grant_required'));
    await r.timers.advance(0);
    expect(pending.error).toMatchObject({ code: 'grant_required' });
    expect(r.timers.pending()).toBe(0);
  });
});
