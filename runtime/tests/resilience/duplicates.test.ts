// The same evidence delivered more than once (02 4.4 D-1, D-4, D-5 and 6.2), through the real runtime. A hook envelope has
// one way in, the spool: the "second delivery" is the same line again in its segment, in another segment and by a replay
// (`ingest-replay`); the nudge carries no event. A resume copy of a transcript and the streaming snapshots of one message id
// count once, each token field at its maximum.
import { describe, expect, it } from 'vitest';

import {
  appendSpool,
  boot,
  captureLines,
  count,
  createRig,
  rollupMismatches,
  rows,
  session,
  transcriptPath,
  turn,
  usageTotals,
  writtenTotals,
  type Booted,
  type Rig,
} from './_rig.ts';

const SESSION = 'a0000000-0000-4000-8000-000000000004';
const COPY = 'b0000000-0000-4000-8000-000000000004';
const HOUR_MS = 3_600_000;

const duplicatesSeen = (run: Booted): number =>
  count(
    run.ctx.db,
    "SELECT coalesce(sum(j.value), 0) AS n FROM ingest_health, json_each(ingest_health.counters_json, '$.duplicates') j",
  );

const stored = (run: Booted): Record<string, number> => ({
  events: count(run.ctx.db, 'SELECT count(*) AS n FROM events'),
  envelopes: count(run.ctx.db, 'SELECT count(*) AS n FROM events WHERE event_uid IS NOT NULL'),
  uids: count(run.ctx.db, 'SELECT count(DISTINCT event_uid) AS n FROM events WHERE event_uid IS NOT NULL'),
  toolCalls: count(run.ctx.db, 'SELECT count(*) AS n FROM tool_calls'),
});

describe('a hook envelope delivered twice', () => {
  it('in its segment, in another segment and by a replay of the spool gives one event row each', async () => {
    const rig = await createRig('duplicate-envelopes', { hooks: true });
    const lines = await captureLines(rig, SESSION, [
      ['SessionStart'],
      ['UserPromptSubmit'],
      ['PreToolUse'],
      ['PostToolUse'],
      ['Notification'],
      ['Stop'],
    ]);
    appendSpool(
      rig,
      lines.flatMap((line) => [line, line]),
    );
    appendSpool(rig, lines, Date.now() - HOUR_MS);

    const run = await boot(rig);
    const once = stored(run);
    expect(once).toMatchObject({ envelopes: lines.length, uids: lines.length, toolCalls: 1 });
    expect(duplicatesSeen(run)).toBeGreaterThanOrEqual(2 * lines.length);

    const before = duplicatesSeen(run);
    expect((await run.runtime.ingestReplay(null)).segments).toBeGreaterThan(0);
    run.runtime.nudge();
    await run.idle();
    expect(duplicatesSeen(run)).toBeGreaterThanOrEqual(before + 3 * lines.length);
    expect(stored(run)).toEqual(once);
  }, 120_000);
});

/** One streaming snapshot of the message `msg_fixture_snapshot`; `n` makes its record uuid. */
function snapshot(rig: Rig, sessionId: string, n: number, usage: Record<string, number>): Record<string, unknown> {
  return {
    type: 'assistant',
    uuid: `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    parentUuid: null,
    sessionId,
    cwd: rig.root,
    timestamp: new Date(Date.now() - 30_000 + n * 1000).toISOString(),
    message: {
      id: 'msg_fixture_snapshot',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-5',
      content: [{ type: 'text', text: 'FIXTURE snapshot' }],
      stop_reason: null,
      usage,
    },
  };
}

describe('one message in several records', () => {
  it('resume copies with the same uuids and message ids in two files count once', async () => {
    const rig = await createRig('duplicate-copy');
    const original = turn(turn(session(rig, SESSION), 'msg_fixture_a'), 'msg_fixture_b');
    original.write(transcriptPath(rig, SESSION));
    // the copy repeats the two turns under its own session id and then goes on
    const copy = session(rig, COPY, { uuidSeed: SESSION });
    turn(turn(turn(copy, 'msg_fixture_a'), 'msg_fixture_b'), 'msg_fixture_c');
    copy.write(transcriptPath(rig, COPY));

    const run = await boot(rig);
    expect(usageTotals(run.ctx.db)).toEqual(writtenTotals(original, copy));
    expect(usageTotals(run.ctx.db).messages).toBe(3);
    const perSession = rows<{ n: number }>(run.ctx.db, 'SELECT usage_messages AS n FROM sessions');
    expect(perSession).toHaveLength(2);
    expect(perSession.reduce((sum, r) => sum + r.n, 0)).toBe(3);
    expect(count(run.ctx.db, "SELECT count(*) AS n FROM reconciliations WHERE kind = 'copied_records'")).toBe(1);
    expect(rollupMismatches(run)).toEqual([]);
  }, 120_000);

  it('streaming snapshots of one message id keep the maximum of each field, in one file, later and in a second file', async () => {
    const rig = await createRig('duplicate-snapshots');
    const file = transcriptPath(rig, SESSION);
    const first = session(rig, SESSION).user('FIXTURE prompt');
    first.raw(snapshot(rig, SESSION, 1, { input_tokens: 50, output_tokens: 5 }));
    first.raw(snapshot(rig, SESSION, 2, { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 7 }));
    first.write(file);
    const run = await boot(rig);
    const max = { input: 50, output: 100, cacheRead: 7, cacheCreation: 0, messages: 1 };
    expect(usageTotals(run.ctx.db)).toEqual(max);

    // a later, smaller snapshot takes nothing away and adds only what is larger
    const written = first.lines().length;
    first.raw(snapshot(rig, SESSION, 3, { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 500 }));
    first.appendTo(file, written);
    await run.idle();
    expect(usageTotals(run.ctx.db)).toEqual({ ...max, cacheRead: 500 });

    const second = session(rig, COPY).user('FIXTURE prompt of the copy');
    second.raw(snapshot(rig, COPY, 4, { input_tokens: 2, output_tokens: 2, cache_creation_input_tokens: 900 }));
    second.write(transcriptPath(rig, COPY));
    await run.idle();
    expect(usageTotals(run.ctx.db)).toEqual({ ...max, cacheRead: 500, cacheCreation: 900 });
    expect(rollupMismatches(run)).toEqual([]);
  }, 120_000);
});
