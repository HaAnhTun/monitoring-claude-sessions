// Input that is not what it should be (02 4.8), through the real runtime: in a transcript an invalid JSON line, values that
// are not objects, wrong field types, a byte order mark and CRLF endings; in the spool damaged lines; through the real
// handler a payload of 2 MB. Everything is counted, the good input beside it is stored, the runtime goes on, and the health
// report shows the counters.
import { appendFileSync, writeFileSync } from 'node:fs';

import { ingestHealthEvaluatorOf } from '@mcs/engine';
import { describe, expect, it } from 'vitest';

import {
  appendSpool,
  boot,
  captureLines,
  count,
  createRig,
  rows,
  session,
  transcriptPath,
  turn,
  turns,
  usageTotals,
  type Booted,
} from './_rig.ts';

const SESSION = 'a0000000-0000-4000-8000-000000000006';

/** The health report of a runtime whose evaluator has just looked (it caches the counting queries for 30 s). */
async function health(run: Booted): Promise<ReturnType<Booted['runtime']['health']>> {
  await ingestHealthEvaluatorOf(run.ctx).refresh();
  return run.runtime.health();
}

describe('a damaged transcript', () => {
  it('counts every bad line, imports the good ones, shows the count in health and keeps running', async () => {
    const rig = await createRig('malformed-transcript');
    const file = transcriptPath(rig, SESSION);
    const b = turn(session(rig, SESSION), 'msg_fixture_a');
    b.invalidLine();
    for (const value of ['[1,2,3]', '42', '"FIXTURE a bare string"']) b.invalidLine(value);
    b.raw({ type: 7 });
    b.raw({ type: 'user', timestamp: 5 });
    b.raw({ type: 'assistant', message: 'FIXTURE not a message object' });
    // the record is fine, one counter in it is not a number: only that counter is left out
    b.assistant({
      messageId: 'msg_fixture_bad_counter',
      usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 100, cache_creation_input_tokens: 5 },
      booleanUsageField: 'input_tokens',
    });
    turn(b, 'msg_fixture_b');
    b.write(file, { bom: true, crlf: true });

    const run = await boot(rig);
    const expected = { ...turns(3), input: 20 };
    expect(usageTotals(run.ctx.db)).toEqual(expected);
    const counters = (): unknown =>
      rows(
        run.ctx.db,
        `SELECT invalid_json AS invalidJson, not_object AS notObject, shape_invalid AS shapeInvalid,
                bom_stripped AS bom, crlf_lines AS crlf FROM transcript_files`,
      )[0];
    expect(counters()).toEqual({ invalidJson: 1, notObject: 3, shapeInvalid: 3, bom: 1, crlf: b.lines().length });

    await run.stop();
    const again = await boot(rig);
    expect((await health(again)).ingestion.transcripts.invalidLines).toBe(7);

    const written = b.lines().length;
    turn(b, 'msg_fixture_after');
    b.appendTo(file, written);
    await again.idle();
    expect(usageTotals(again.ctx.db)).toEqual({ ...turns(4), input: 30 });
    expect(
      count(again.ctx.db, 'SELECT sum(invalid_json + not_object + shape_invalid) AS n FROM transcript_files'),
    ).toBe(7);
  }, 120_000);

  it('a last line of zero bytes and binary rubbish is counted and the next record still arrives', async () => {
    const rig = await createRig('malformed-binary');
    const file = transcriptPath(rig, SESSION);
    const b = turn(session(rig, SESSION), 'msg_fixture_a');
    writeFileSync(
      file,
      Buffer.concat([Buffer.from(`${b.lines().join('\n')}\n`), Buffer.alloc(64), Buffer.from([0xff, 0xfe, 0x0a])]),
    );
    const run = await boot(rig);
    expect(usageTotals(run.ctx.db)).toEqual(turns(1));

    appendFileSync(file, `${turn(session(rig, SESSION), 'msg_fixture_b').lines().join('\n')}\n`);
    await run.idle();
    expect(usageTotals(run.ctx.db)).toEqual(turns(2));
    expect(count(run.ctx.db, 'SELECT sum(invalid_json) AS n FROM transcript_files')).toBeGreaterThan(0);
    expect(count(run.ctx.db, 'SELECT sum(utf8_invalid) AS n FROM transcript_files')).toBeGreaterThan(0);
  }, 120_000);
});

describe('damaged hook input', () => {
  it('a 2 MB payload gives a small envelope; damaged spool lines are counted by code and the rest is stored', async () => {
    const rig = await createRig('malformed-hooks', { hooks: true });
    const big = 'F'.repeat(2 * 1024 * 1024);
    const [prompt = '', tool = '', good = ''] = await captureLines(rig, SESSION, [
      ['UserPromptSubmit', { prompt: big }],
      ['PostToolUse', { tool_response: { stdout: big, stderr: '', interrupted: false } }],
      ['Notification'],
    ]);
    for (const line of [prompt, tool]) expect(Buffer.byteLength(line)).toBeLessThan(64 * 1024);

    const envelope = JSON.parse(good) as Record<string, unknown>;
    const damaged = [
      '{"v":1,"kind":"hook",',
      '[1,2,3]',
      JSON.stringify({ ...envelope, received_at: 'yesterday' }),
      JSON.stringify({ ...envelope, v: 2 }),
    ];
    appendSpool(rig, [prompt, ...damaged, tool, good]);

    const run = await boot(rig);
    expect(count(run.ctx.db, 'SELECT count(*) AS n FROM events WHERE event_uid IS NOT NULL')).toBe(3);
    expect(
      rows<{ code: string; n: number }>(
        run.ctx.db,
        "SELECT code, count(*) AS n FROM ingest_errors WHERE source = 'spool' GROUP BY code ORDER BY code",
      ).map((r) => [r.code, r.n]),
    ).toEqual([
      ['ENVELOPE_SCHEMA', 2],
      ['ENVELOPE_VERSION', 1],
      ['SPOOL_LINE_INVALID_JSON', 1],
    ]);

    await run.stop();
    const again = await boot(rig);
    expect((await health(again)).ingestion.hooks.errorsLastHour).toBe(damaged.length);
  }, 120_000);
});
