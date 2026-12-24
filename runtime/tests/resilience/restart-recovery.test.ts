// A hard kill and the start after it (02 4.6, 4.9), at points the test chooses: inside a commit of the import and inside the
// first commit of the spool drain. After the restart the totals equal those of a run that was never killed, the rollups are
// the sums of their rows, each spool line is stored once, and the transcript is read on from the cursors, not from its
// start. T-LC-14 (packages/server) kills the served process at a time of its choosing; here the kill point is exact.
import { appendFileSync, existsSync, statSync, writeFileSync } from 'node:fs';

import { openSqlite } from '@mcs/engine';
import type { TranscriptBuilder } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { runChild } from './_child.ts';
import {
  appendSpool,
  boot,
  captureLines,
  count,
  createRig,
  rollupMismatches,
  session,
  spoolLines,
  transcriptPath,
  usageTotals,
  writtenTotals,
  type Rig,
} from './_rig.ts';

const SESSION = 'a0000000-0000-4000-8000-000000000007';
const HOUR_MS = 3_600_000;
const MIB = 1024 * 1024;

/** Turns of about 2 KB each until the file of `b` holds `bytes`; `from` is the number of the first turn. */
function fill(b: TranscriptBuilder, bytes: number, from = 0): number {
  const filler = 'F'.repeat(900);
  let n = from;
  while (b.sizeBytes < bytes) {
    b.user(`FIXTURE prompt ${String(n)} ${filler}`);
    b.assistant({ messageId: `msg_fixture_${String(n)}`, usage: { input_tokens: 10, output_tokens: 20 } });
    n += 1;
  }
  return n;
}

function writeLong(rig: Rig, bytes: number): TranscriptBuilder {
  const b = session(rig, SESSION);
  fill(b, bytes);
  b.write(transcriptPath(rig, SESSION));
  return b;
}

/** Read-only, so that looking changes nothing: the rows the killed process left behind. */
function usageRows(rig: Rig): number {
  const db = openSqlite(rig.dbPath, { readonly: true, fileMustExist: true, timeoutMs: 5000 });
  try {
    return db.prepare<{ n: number }>('SELECT count(*) AS n FROM usage').get()?.n ?? -1;
  } finally {
    db.close();
  }
}

describe('a hard kill inside a commit of the import', () => {
  it.each([2, 6])(
    'commit %i: after a restart the totals equal an undisturbed run and no rollup differs',
    async (nth) => {
      const rig = await createRig('restart-import');
      const b = writeLong(rig, 3 * MIB);
      await runChild(rig, { kill: { source: 'transcript', nth } });
      const left = usageRows(rig);
      expect(left).toBeGreaterThan(0);
      expect(left).toBeLessThan(writtenTotals(b).messages);

      await runChild(rig);
      const run = await boot(rig);
      expect(usageTotals(run.ctx.db)).toEqual(writtenTotals(b));
      expect(count(run.ctx.db, 'SELECT count(*) AS n FROM events WHERE record_uuid IS NOT NULL')).toBe(
        b.lines().length,
      );
      expect(rollupMismatches(run)).toEqual([]);
    },
    180_000,
  );

  it('the transcript is read on from its cursors: fewer than twice the appended bytes, not the file again', async () => {
    const rig = await createRig('restart-offsets');
    const file = transcriptPath(rig, SESSION);
    const b = session(rig, SESSION);
    const next = fill(b, 6 * MIB);
    b.write(file);
    await runChild(rig);

    const before = statSync(file).size;
    const written = b.lines().length;
    fill(b, before + 1.5 * MIB, next);
    b.appendTo(file, written);
    const appended = statSync(file).size - before;
    // reading the whole file again could not pass the bound below
    expect(before + appended).toBeGreaterThan(3 * appended);

    const result = await runChild(rig, { countReadsOf: file });
    expect(result?.bytesRead).toBeGreaterThanOrEqual(appended);
    expect(result?.bytesRead).toBeLessThan(2 * appended);
    const run = await boot(rig);
    expect(usageTotals(run.ctx.db)).toEqual(writtenTotals(b));
  }, 180_000);
});

describe('a hard kill between a spool append and its commit', () => {
  it('the restart stores each line once, those appended while dead too, and removes the consumed old segment', async () => {
    const rig = await createRig('restart-spool', { hooks: true });
    const lines = await captureLines(
      rig,
      SESSION,
      [1, 2, 3, 4].map((n) => ['Notification', { message: `FIXTURE note ${String(n)}` }]),
    );
    // a segment of a past hour, older than `spool.retainHours`: once drained it is sealed and removed
    const old = appendSpool(rig, lines.slice(0, 2), Date.now() - 30 * HOUR_MS);
    const current = appendSpool(rig, lines.slice(2, 3));

    await runChild(rig, { kill: { source: 'spool', nth: 1 } });
    expect(existsSync(old), 'a segment that no commit has read is still there').toBe(true);
    appendFileSync(current, `${lines[3] ?? ''}\n`);

    const run = await boot(rig);
    const stored = (): number[] => [
      count(run.ctx.db, "SELECT count(*) AS n FROM events WHERE hook_event = 'Notification'"),
      count(run.ctx.db, 'SELECT count(DISTINCT event_uid) AS n FROM events WHERE event_uid IS NOT NULL'),
    ];
    expect(stored()).toEqual([4, 4]);
    expect(existsSync(old)).toBe(false);
    expect(spoolLines(rig)).toEqual(lines.slice(2));
    expect(count(run.ctx.db, 'SELECT count(*) AS n FROM spool_cursors')).toBe(1);

    // the removed segment comes back with the same lines (a restored folder): the rows stay as they are
    await run.stop();
    writeFileSync(old, `${lines.slice(0, 2).join('\n')}\n`);
    const again = await boot(rig);
    expect(count(again.ctx.db, "SELECT count(*) AS n FROM events WHERE hook_event = 'Notification'")).toBe(4);
  }, 180_000);
});
