// Hook evidence that arrives in the wrong order (02 4.5, 7.3), through the real runtime. The envelopes are the real
// handler's; the test chooses their `received_at` and their order in the spool, so that nothing depends on how long a
// handler process took. A terminal state is left only together with a reconciliation record.
import { describe, expect, it } from 'vitest';

import {
  appendSpool,
  boot,
  captureLines,
  count,
  createRig,
  restamp,
  rows,
  type Booted,
  type HookStep,
  type Rig,
} from './_rig.ts';

const SESSION = 'a0000000-0000-4000-8000-000000000005';

interface State {
  readonly state: string;
  readonly presence: string;
  readonly open: number;
}

const sessionState = (run: Booted): State => {
  const [row] = rows<State>(run.ctx.db, 'SELECT state, presence, open_tool_count AS open FROM sessions');
  if (row === undefined) throw new Error('no session was ingested');
  return { ...row };
};

const toolCalls = (run: Booted): { outcome: string | null; ended: number; started: number }[] =>
  rows<{ outcome: string | null; ended: number; started: number }>(
    run.ctx.db,
    'SELECT outcome, ended_at IS NOT NULL AS ended, started_at IS NOT NULL AS started FROM tool_calls',
  ).map((r) => ({ ...r }));

const activityAfterEnd = (run: Booted): number =>
  count(run.ctx.db, "SELECT count(*) AS n FROM reconciliations WHERE kind = 'activity_after_end'");

/** The captured lines of `steps`, stamped `offsetsMs[i]` after a common base one minute ago. */
async function stamped(rig: Rig, steps: readonly HookStep[], offsetsMs: readonly number[]): Promise<string[]> {
  const base = Date.now() - 60_000;
  const lines = await captureLines(rig, SESSION, steps);
  return lines.map((line, i) => restamp(line, base + (offsetsMs[i] ?? 0)));
}

/** A runtime over a spool that holds `lines` in exactly this order. */
async function ingest(rig: Rig, lines: readonly string[]): Promise<Booted> {
  appendSpool(rig, lines);
  return boot(rig);
}

async function deliver(rig: Rig, run: Booted, lines: readonly string[]): Promise<void> {
  appendSpool(rig, lines);
  run.runtime.nudge();
  await run.idle();
}

describe('PostToolUse before PreToolUse', () => {
  it.each([
    ['delivered first', [0, 1000, 2000, 2500, 3000]],
    // two asynchronous handlers: the end of the call is also stamped a few milliseconds before its start
    ['delivered and stamped first', [0, 1000, 2030, 2000, 3000]],
  ] as const)(
    '%s ends the call, and the session does not wait for it',
    async (_name, offsets) => {
      const rig = await createRig('order-tools', { hooks: true });
      const [start = '', prompt = '', pre = '', post = '', stop = ''] = await stamped(
        rig,
        [['SessionStart'], ['UserPromptSubmit'], ['PreToolUse'], ['PostToolUse'], ['Stop']],
        offsets,
      );
      const run = await ingest(rig, [start, prompt, post]);
      await deliver(rig, run, [pre, stop]);
      expect(toolCalls(run)).toEqual([{ outcome: 'ok', ended: 1, started: 1 }]);
      expect(sessionState(run)).toEqual({ state: 'turn_ended', presence: 'open', open: 0 });
    },
    120_000,
  );
});

describe('evidence that arrives after the end of the session', () => {
  it('a SessionEnd delivered before its Stop leaves the session completed', async () => {
    const rig = await createRig('order-end-stop', { hooks: true });
    const [start = '', prompt = '', end = '', stop = ''] = await stamped(
      rig,
      [['SessionStart'], ['UserPromptSubmit'], ['SessionEnd'], ['Stop']],
      [0, 1000, 5000, 5040],
    );
    const run = await ingest(rig, [start, prompt, end]);
    expect(sessionState(run)).toMatchObject({ state: 'completed', presence: 'ended' });
    await deliver(rig, run, [stop]);
    expect(sessionState(run)).toMatchObject({ state: 'completed', presence: 'ended' });
    expect(activityAfterEnd(run)).toBe(0);
  }, 120_000);

  it("a SubagentStop after the parent's SessionEnd ends the agent and keeps the session completed", async () => {
    const rig = await createRig('order-subagent', { hooks: true });
    const [start = '', prompt = '', agent = '', end = '', stopped = ''] = await stamped(
      rig,
      [['SessionStart'], ['UserPromptSubmit'], ['SubagentStart'], ['SessionEnd'], ['SubagentStop']],
      [0, 1000, 2000, 5000, 5500],
    );
    const run = await ingest(rig, [start, prompt, agent, end]);
    await deliver(rig, run, [stopped]);
    expect(sessionState(run)).toMatchObject({ state: 'completed', presence: 'ended' });
    expect(rows(run.ctx.db, "SELECT state FROM agents WHERE agent_uid <> 'main'")).toEqual([{ state: 'completed' }]);
    expect(activityAfterEnd(run)).toBe(0);
  }, 120_000);

  it('never takes the terminal state back without a reconciliation record', async () => {
    const rig = await createRig('order-regression', { hooks: true });
    const [start = '', prompt = '', end = '', oldTool = '', newPrompt = ''] = await stamped(
      rig,
      [['SessionStart'], ['UserPromptSubmit'], ['SessionEnd'], ['PreToolUse'], ['UserPromptSubmit']],
      [0, 1000, 5000, 2000, 15_000],
    );
    const run = await ingest(rig, [start, prompt, end]);
    expect(sessionState(run)).toMatchObject({ state: 'completed' });

    // late, but older than the end: the end stands
    await deliver(rig, run, [oldTool]);
    expect(sessionState(run)).toMatchObject({ state: 'completed', presence: 'ended' });
    expect(activityAfterEnd(run)).toBe(0);

    // ten seconds after the end: the session is alive again, and that is on record, once
    await deliver(rig, run, [newPrompt]);
    expect(sessionState(run).state).not.toBe('completed');
    expect(sessionState(run).presence).not.toBe('ended');
    expect(activityAfterEnd(run)).toBe(1);
  }, 120_000);
});
