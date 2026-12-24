// A line that is still being written (02 5.3, T-TR-01/02), through the real runtime: a torn transcript line is not consumed
// and gives exactly one record when its end arrives; a complete JSON object without its line feed is taken at once (the
// importer rule) and the later line feed adds nothing; the spool never takes an unterminated line.
import { appendFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  appendSpool,
  boot,
  captureLines,
  count,
  createRig,
  rows,
  session,
  spoolLines,
  transcriptPath,
  turn,
  turns,
  usageTotals,
  type Booted,
} from './_rig.ts';

const SESSION = 'a0000000-0000-4000-8000-000000000001';

const partialBytes = (run: Booted): number =>
  count(run.ctx.db, "SELECT partial_bytes AS n FROM transcript_files WHERE kind = 'session'");

const invalidLines = (run: Booted): number =>
  count(run.ctx.db, 'SELECT sum(invalid_json + not_object + shape_invalid) AS n FROM transcript_files');

const uuidOf = (line: string): string => (JSON.parse(line) as { uuid: string }).uuid;

const eventsOfRecord = (run: Booted, uuid: string): number =>
  count(run.ctx.db, `SELECT count(*) AS n FROM events WHERE record_uuid = '${uuid}'`);

describe('a partial last line of a transcript', () => {
  it('is not consumed, not even cut inside a character, and gives exactly one record once completed', async () => {
    const rig = await createRig('partial-torn');
    const b = turn(session(rig, SESSION), 'msg_fixture_a');
    turn(b, 'msg_fixture_b \u{1F600}');
    const lines = b.lines();
    const file = transcriptPath(rig, SESSION);
    const last = Buffer.from(`${lines[3] ?? ''}\n`, 'utf8');
    // two of the four bytes of the emoji in the message id stay on the far side of the cut
    const cut = last.indexOf(Buffer.from('\u{1F600}', 'utf8')) + 2;
    expect(cut).toBeGreaterThan(2);
    writeFileSync(file, Buffer.concat([Buffer.from(`${lines.slice(0, 3).join('\n')}\n`), last.subarray(0, cut)]));

    const run = await boot(rig);
    expect(usageTotals(run.ctx.db)).toEqual(turns(1));
    expect(partialBytes(run)).toBe(cut);
    expect(invalidLines(run)).toBe(0);
    expect(eventsOfRecord(run, uuidOf(lines[3] ?? ''))).toBe(0);

    appendFileSync(file, last.subarray(cut));
    await run.idle();
    expect(usageTotals(run.ctx.db)).toEqual(turns(2));
    expect(partialBytes(run)).toBe(0);
    expect(invalidLines(run)).toBe(0);
    expect(eventsOfRecord(run, uuidOf(lines[3] ?? ''))).toBe(1);

    await run.stop();
    const again = await boot(rig);
    expect(usageTotals(again.ctx.db)).toEqual(turns(2));
    expect(eventsOfRecord(again, uuidOf(lines[3] ?? ''))).toBe(1);
  }, 120_000);

  it('that is a whole JSON object is taken at once, and its later line feed adds nothing', async () => {
    const rig = await createRig('partial-object');
    const b = turn(turn(session(rig, SESSION), 'msg_fixture_a'), 'msg_fixture_b');
    turn(b, 'msg_fixture_c');
    const lines = b.lines();
    const file = transcriptPath(rig, SESSION);
    writeFileSync(file, lines.slice(0, 4).join('\n'));

    const run = await boot(rig);
    expect(usageTotals(run.ctx.db)).toEqual(turns(2));
    expect(partialBytes(run)).toBe(0);

    appendFileSync(file, `\n${lines.slice(4).join('\n')}\n`);
    await run.idle();
    expect(usageTotals(run.ctx.db)).toEqual(turns(3));
    expect(invalidLines(run)).toBe(0);
    expect(eventsOfRecord(run, uuidOf(lines[3] ?? ''))).toBe(1);
    expect(
      rows(
        run.ctx.db,
        'SELECT record_uuid FROM events WHERE record_uuid IS NOT NULL GROUP BY record_uuid HAVING count(*) > 1',
      ),
    ).toEqual([]);
  }, 120_000);
});

describe('a partial last line of a spool segment', () => {
  it('is never consumed, not even as a whole object, until its line feed arrives', async () => {
    const rig = await createRig('partial-spool', { hooks: true });
    const [first = '', second = ''] = await captureLines(rig, SESSION, [
      ['Notification', { message: 'FIXTURE first' }],
      ['Notification', { message: 'FIXTURE second' }],
    ]);
    const file = appendSpool(rig, [first]);
    appendFileSync(file, second);

    const run = await boot(rig);
    const stored = (): number => count(run.ctx.db, 'SELECT count(*) AS n FROM events WHERE event_uid IS NOT NULL');
    expect(stored()).toBe(1);
    expect(count(run.ctx.db, "SELECT count(*) AS n FROM ingest_errors WHERE source = 'spool'")).toBe(0);

    appendFileSync(file, '\n');
    run.runtime.nudge();
    await run.idle();
    expect(stored()).toBe(2);
    expect(spoolLines(rig)).toHaveLength(2);
    expect(count(run.ctx.db, "SELECT count(*) AS n FROM ingest_errors WHERE source = 'spool'")).toBe(0);
  }, 120_000);
});
