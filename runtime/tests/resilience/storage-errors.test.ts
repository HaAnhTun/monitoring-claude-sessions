// Storage faults under a running instance (05 4.9 `storage-errors`, 02 4.6 step 7 and 8.2): a full disk, an I/O error, a
// read-only database. The fault is injected in this process at the connection that `openSqlite` returned: every write
// transaction runs and then fails with the result code of SQLite (or the error of the file system), so it rolls back as a
// real failed commit does. No disk is filled. Health says so with the error code, nothing crashes, and after the fault
// clears every record that was written meanwhile is stored.
import { appendFileSync, chmodSync } from 'node:fs';

import { createIngestService, ingestHealthEvaluatorOf, type InstanceRuntimeOptions } from '@mcs/engine';
import { waitFor, type TranscriptBuilder } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import {
  appendSpool,
  boot,
  captureLines,
  count,
  createRig,
  open,
  session,
  transcriptPath,
  turn,
  turns,
  usageTotals,
  type Booted,
  type Rig,
} from './_rig.ts';

const SESSION = 'a0000000-0000-4000-8000-00000000000b';

/** The writer of the instance with short delays: a paused or retried commit does not hold the test for 30 s. */
const FAST_WRITER: InstanceRuntimeOptions = {
  factories: {
    createIngestService: (ctx) =>
      createIngestService(ctx, { writer: { dbErrorPauseMs: 100, retryBaseMs: 5, retryMaxMs: 10 } }),
  },
};

/** The error of `node:sqlite` for a result code. */
const sqliteError = (errcode: number) => (): Error =>
  Object.assign(new Error('FIXTURE injected'), { code: 'ERR_SQLITE_ERROR', errcode });

const FAULTS = [
  { name: 'a full disk (SQLITE_FULL)', error: sqliteError(13), code: 'db_full' },
  {
    name: 'a full disk (ENOSPC)',
    error: (): Error => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }),
    // not a DbError: the writer records the name of the error class and takes the disk-full path from the message
    code: 'Error',
  },
  { name: 'an I/O error (SQLITE_IOERR_WRITE)', error: sqliteError(778), code: 'db_io' },
  { name: 'a read-only data directory (SQLITE_READONLY_DIRECTORY)', error: sqliteError(1544), code: 'db_readonly' },
] as const;

/** Every write transaction of the connection fails with `error` and is rolled back; the returned function ends that. */
function breakWrites(run: Booted, error: () => Error): () => void {
  const { driver } = run.ctx.db;
  const real = driver.transaction.bind(driver);
  driver.transaction = <T>(fn: () => T, mode?: 'deferred' | 'immediate'): T =>
    real<T>(() => {
      fn();
      throw error();
    }, mode);
  return () => {
    driver.transaction = real;
  };
}

function append(rig: Rig, b: TranscriptBuilder, from: number): void {
  appendFileSync(transcriptPath(rig, SESSION), b.lines().slice(from).join('\n') + '\n');
}

async function start(purpose: string): Promise<{ rig: Rig; run: Booted; b: TranscriptBuilder }> {
  const rig = await createRig(purpose);
  const b = turn(session(rig, SESSION), 'msg_storage_1');
  b.write(transcriptPath(rig, SESSION));
  const run = await boot(rig, FAST_WRITER);
  expect(usageTotals(run.ctx.db)).toEqual(turns(1));
  return { rig, run, b };
}

describe('a storage fault under a running instance', () => {
  it.each(FAULTS)(
    '$name: health says so with the code, nothing crashes, and nothing is lost once it clears',
    async ({ error, code }) => {
      const { rig, run, b } = await start('res-storage');
      const health = ingestHealthEvaluatorOf(run.ctx);

      const clear = breakWrites(run, error);
      const before = b.lines().length;
      turn(b, 'msg_storage_2');
      append(rig, b, before);
      run.runtime.nudge();
      await waitFor(
        async () => {
          const report = await health.refresh();
          return report.persisted.status === 'db_error' || report.persisted.status === 'failing' ? report : null;
        },
        { what: 'the failed commit in the ingestion health', timeoutMs: 20_000 },
      );
      const broken = await health.refresh();
      expect(broken.persisted.lastError?.code).toBe(code);
      expect(broken.reasons.map((reason) => reason.code)).toContain('DB_ERROR');
      // what the API answers: the stored report could not be rewritten, the answer must still not say all is well
      const served = run.runtime.health();
      expect(served.status).not.toBe('ok');
      expect(served.db.ok).toBe(false);
      expect(served.ingestion.reasons).toContain('DB_ERROR');
      expect(usageTotals(run.ctx.db)).toEqual(turns(1));

      clear();
      const next = b.lines().length;
      turn(b, 'msg_storage_3');
      append(rig, b, next);
      run.runtime.nudge();
      await run.idle();
      expect(usageTotals(run.ctx.db)).toEqual(turns(3));
      const healed = await health.refresh();
      expect(healed.persisted.status).toBe('ok');
      expect(healed.reasons.map((reason) => reason.code)).not.toContain('DB_ERROR');
      expect(run.runtime.health().db.ok).toBe(true);
    },
    60_000,
  );
});

/** A permission that the superuser is not held to. */
const IS_ROOT = process.getuid?.() === 0;

describe('a database file that is read-only when the instance starts', () => {
  // a real permission, no injection: SQLite opens the file for reading only and refuses the first write
  it.skipIf(IS_ROOT)(
    'serves with health down and the code, drops nothing, and stores everything at the first start on a writable file',
    async () => {
      const { rig, run: first, b } = await start('res-readonly-file');
      await first.stop();
      chmodSync(rig.dbPath, 0o444);
      try {
        const run = await boot(rig, FAST_WRITER);
        const before = b.lines().length;
        turn(b, 'msg_storage_2');
        append(rig, b, before);
        run.runtime.nudge();
        const health = ingestHealthEvaluatorOf(run.ctx);
        await waitFor(async () => (await health.refresh()).persisted.status === 'failing', {
          what: 'the read-only database in the ingestion health',
          timeoutMs: 20_000,
        });
        expect((await health.refresh()).persisted.lastError?.code).toBe('db_readonly');
        expect(run.runtime.health().status).toBe('error');
        expect(usageTotals(run.ctx.db)).toEqual(turns(1));
        await run.stop();
      } finally {
        chmodSync(rig.dbPath, 0o644);
      }
      const again = await boot(rig);
      expect(usageTotals(again.ctx.db)).toEqual(turns(2));
    },
    60_000,
  );
});

// ---- a spool with lines waiting when the instance starts --------------------------------------------------------------------

const HOUR_MS = 3_600_000;

const hookLines = (run: Booted): number => count(run.ctx.db, 'SELECT sum(lines) AS n FROM spool_cursors');

/** A workspace that has run once and is stopped, with one hook line per segment in its spool. */
async function stoppedWithSpool(segments: number): Promise<Rig> {
  const { rig, run } = await start('res-storage-spool');
  await run.stop();
  const lines = await captureLines(
    rig,
    SESSION,
    Array.from({ length: segments }, () => ['UserPromptSubmit'] as const),
  );
  lines.forEach((line, index) => appendSpool(rig, [line], Date.now() - (segments - 1 - index) * HOUR_MS));
  return rig;
}

/** Fails the test, and does not hang it, when `promise` is still pending after 20 s. */
async function settles(promise: Promise<unknown>, what: string): Promise<void> {
  let done = false;
  const tracked = promise.then(() => {
    done = true;
  });
  await Promise.race([tracked, waitFor(() => done, { what, timeoutMs: 20_000 })]);
}

describe('a database that takes no write while lines wait in the spool at the start', () => {
  it.skipIf(IS_ROOT)(
    'a read-only database file: the start resolves, the stop returns, and the line is stored later',
    async () => {
      const rig = await stoppedWithSpool(1);
      chmodSync(rig.dbPath, 0o444);
      try {
        const run = await open(rig, FAST_WRITER);
        await settles(run.runtime.start(), 'the start with a read-only database');
        expect(run.runtime.health().status).toBe('error');
        // the batch is still queued: not idle, and the wait for it ends at its timeout
        expect((await run.runtime.ingestUntilIdle({ timeoutMs: 300 })).idle).toBe(false);
        await settles(run.runtime.stop(Date.now() + 3000), 'the stop with a read-only database');
        await run.stop();
      } finally {
        chmodSync(rig.dbPath, 0o644);
      }
      const again = await boot(rig);
      expect(hookLines(again)).toBe(1);
    },
    90_000,
  );

  it.each(FAULTS)(
    '$name: the start resolves with the line queued, and it is stored once the fault clears',
    async ({ error }) => {
      const rig = await stoppedWithSpool(1);
      const run = await open(rig, FAST_WRITER);
      const clear = breakWrites(run, error);
      await settles(run.runtime.start(), 'the start with a database that takes no write');
      expect((await run.runtime.ingestUntilIdle({ timeoutMs: 300 })).idle).toBe(false);
      clear();
      await run.idle();
      expect(hookLines(run)).toBe(1);
    },
    90_000,
  );

  it('a full queue does not hold the start either, and every segment is stored once the fault clears', async () => {
    const rig = await stoppedWithSpool(3);
    const run = await open(rig, {
      factories: {
        createIngestService: (ctx) =>
          createIngestService(ctx, {
            writer: { queueMaxItems: 1, dbErrorPauseMs: 100, retryBaseMs: 5, retryMaxMs: 10 },
          }),
      },
    });
    const clear = breakWrites(run, sqliteError(1544));
    await settles(run.runtime.start(), 'the start with a full queue');
    clear();
    await waitFor(() => hookLines(run) === 3, { what: 'the three segments', timeoutMs: 20_000 });
  }, 90_000);
});
