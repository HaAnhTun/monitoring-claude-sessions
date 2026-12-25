// The cursor reset that imports transcripts again (CAW-158), over a real database, the real writer and the real importer, on
// synthetic transcripts only. The loss is made the way it happened before CAW-146: the insert of a long tool summary is
// refused, the writer drops the item as `PERSIST_FAILED` and the cursor passes its line.
import { rmSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { FakeClock, buildClaudeHome, useTempDirs, type SessionSpec, type TranscriptBuilder } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { FIXTURE_INSTANCE_ID } from '../../test/fixtures/hook-sequences.ts';
import { dumpDatabase } from '../../test/fixtures/spool.ts';
import { openInstanceDb, type InstanceDb } from '../db/open.ts';
import { UsageRepo } from '../db/repos/usage.ts';
import { planImportReset, resetImportCursors } from './reimport.ts';
import { createTranscriptImporter, type ImportPhase, type ImportSettings } from './transcripts/importer.ts';
import { createIngestWriter } from './writer.ts';

const makeTemp = useTempDirs();
const SCOPE = { instanceId: FIXTURE_INSTANCE_ID };
const NOW = Date.UTC(2026, 9, 12, 12, 0, 0);
const HOUR = 3_600_000;
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const AGENT = 'a1b2c3d4e5f6a7b8c';
/** Longer than the trigger below lets through, shorter than what the column holds. */
const LONG = `echo ${'word '.repeat(20)}end`;

const SESSIONS: SessionSpec[] = [
  {
    id: S1,
    project: 'p1',
    mtimeAgeMs: HOUR,
    build: (b) => {
      b.user('Run the checks');
      const lost = b.toolUse('Bash', { command: LONG });
      b.toolResult(lost);
      const kept = b.toolUse('Bash', { command: 'echo short' });
      b.toolResult(kept);
      b.assistant({ messageId: 'msg_final', stop: 'end_turn' });
      b.turnEnd();
    },
    subagents: [
      {
        agentId: AGENT,
        meta: { agentType: 'general-purpose' },
        build: (b) => {
          b.user('subtask');
          const lost = b.toolUse('Read', { file_path: `FIXTURE/${'part '.repeat(20)}end` });
          b.toolResult(lost);
        },
      },
    ],
  },
];

const dbs = new Set<InstanceDb>();
afterEach(() => {
  for (const db of dbs) db.close();
  dbs.clear();
});

interface Instance {
  readonly db: InstanceDb;
  /**
   * Starts an importer over the database, as a server start does, runs it until nothing is left and stops it. With
   * `everyTurn`, discovery runs again after every slice, as it does between slices of a long import. Returns the phases.
   */
  readonly run: (everyTurn?: () => void) => Promise<ImportPhase[]>;
}

function home(sessions = SESSIONS): { dir: string; clock: FakeClock } {
  const dir = path.join(makeTemp('reimport-home').path, 'home');
  buildClaudeHome(dir, { nowMs: NOW, sessions });
  return { dir, clock: new FakeClock(NOW) };
}

function instance(from: { dir: string; clock: FakeClock }, settings: Partial<ImportSettings> = {}): Instance {
  const db = openInstanceDb({
    path: path.join(makeTemp('reimport-db').path, 'monitor.db'),
    expectedInstanceId: FIXTURE_INSTANCE_ID,
    mode: 'serve',
    runtimeVersion: '3.0.0',
    clock: from.clock,
  });
  dbs.add(db);
  const run = async (everyTurn?: () => void): Promise<ImportPhase[]> => {
    const phases: ImportPhase[] = [];
    const writer = createIngestWriter({
      db,
      scope: SCOPE,
      retryBaseMs: 1,
      retryMaxMs: 2,
      sleep: () => Promise.resolve(),
    });
    const importer = createTranscriptImporter({
      db,
      scope: SCOPE,
      writer,
      clock: from.clock,
      transcriptsDir: path.join(from.dir, 'projects', 'p1'),
      settings,
    });
    try {
      await importer.discover();
      for (;;) {
        const next = importer.work()[0];
        if (next === undefined) break;
        phases.push(next.phase);
        await importer.runSlice(next, performance.now() + 50);
        if (everyTurn !== undefined) {
          everyTurn();
          await importer.discover();
        }
      }
      await writer.flushNow();
    } finally {
      importer.close();
      await writer.close();
    }
    return phases;
  };
  return { db, run };
}

/** The first import with the old defect: the tool calls with a long input are refused. */
async function importWithLoss(it: Instance): Promise<void> {
  it.db.driver.exec(
    `CREATE TEMP TRIGGER lose_long_summaries BEFORE INSERT ON tool_calls WHEN length(NEW.summary) > 60
       BEGIN SELECT RAISE(ABORT, 'refused'); END`,
  );
  await it.run();
  it.db.driver.exec('DROP TRIGGER lose_long_summaries');
}

type Row = Record<string, string | number | null>;
const rows = (db: InstanceDb, sql: string): Row[] => db.driver.prepare<Row>(sql).all();

/** What a person sees: everything but the errors and notes the first import left behind. */
function view(db: InstanceDb): Record<string, Row[]> {
  const dump = dumpDatabase(db);
  delete dump['ingest_errors'];
  delete dump['reconciliations'];
  return {
    ...dump,
    usage: rows(db, 'SELECT message_key, input_tokens, output_tokens, files FROM usage ORDER BY message_key'),
    usage_files: rows(db, 'SELECT message_key, input_tokens, output_tokens FROM usage_files ORDER BY message_key'),
    files: rows(
      db,
      `SELECT path, state, head_end, backfill_offset, tail_start, tail_offset, size_seen, line_count, usage_state,
         invalid_json, unknown_types, identity_resets FROM transcript_files ORDER BY path`,
    ),
  };
}

async function reset(db: InstanceDb): Promise<void> {
  resetImportCursors(db, SCOPE, await planImportReset(db, SCOPE));
}

describe('import again after records were lost (CAW-158)', () => {
  it('brings the lost records back and leaves the database a clean import would have made', async () => {
    const from = home();
    const clean = instance(from);
    await clean.run();
    const lossy = instance(from);
    await importWithLoss(lossy);

    const lostBefore = rows(lossy.db, "SELECT name, summary, started_at FROM tool_calls WHERE name = 'unknown'");
    expect(lostBefore).toHaveLength(2);
    expect(view(lossy.db)['events']?.length).toBeLessThan(view(clean.db)['events']?.length ?? 0);

    const plan = await planImportReset(lossy.db, SCOPE);
    expect(plan).toMatchObject({ missing: 0, lostRecords: 2 });
    expect(plan.fileIds).toHaveLength(2);
    // the plan reads only
    expect(rows(lossy.db, 'SELECT id FROM transcript_files WHERE head_end = 0')).toEqual([]);

    resetImportCursors(lossy.db, SCOPE, plan);
    // a reset deletes nothing
    expect(rows(lossy.db, 'SELECT id FROM tool_calls')).toHaveLength(3);
    await lossy.run();

    expect(view(lossy.db)).toEqual(view(clean.db));
    expect(new UsageRepo(lossy.db).verifyRollups(SCOPE)).toEqual([]);
  });

  it('does not double a workflow or the records of a resumed copy', async () => {
    const work = (b: TranscriptBuilder): void => {
      b.user('Run the checks');
      b.toolResult(b.toolUse('Bash', { command: LONG }));
      b.assistant({ messageId: 'msg_work', stop: 'end_turn' });
    };
    const from = home([
      {
        id: S1,
        project: 'p1',
        mtimeAgeMs: 2 * HOUR,
        uuidSeed: 'original',
        build: work,
        subagents: [
          {
            agentId: 'wfagent0000000001',
            meta: { agentType: 'general-purpose' },
            build: (b) => {
              b.user('a step of the workflow');
              b.toolResult(b.toolUse('Read', { file_path: 'FIXTURE/a' }));
            },
          },
        ],
        workflow: { runId: 'wf_fixture_run_1', finished: true, agents: ['wfagent0000000001'] },
      },
      { id: S2, project: 'p1', mtimeAgeMs: HOUR, uuidSeed: 'original', build: work },
    ]);
    const counted = (db: InstanceDb): Row =>
      rows(
        db,
        `SELECT (SELECT count(*) FROM events) AS events, (SELECT count(*) FROM tool_calls) AS calls,
           (SELECT count(*) FROM workflow_runs) AS runs, (SELECT count(*) FROM agents) AS agents,
           (SELECT count(*) FROM entry_occurrences) AS copies, (SELECT count(*) FROM reconciliations) AS notes`,
      )[0] ?? {};
    const clean = instance(from);
    await clean.run();
    const imported = counted(clean.db);
    expect(imported).toMatchObject({ runs: 1, copies: 4 });
    await reset(clean.db);
    await clean.run();
    expect(counted(clean.db)).toEqual(imported);

    const lossy = instance(from);
    await importWithLoss(lossy);
    await reset(lossy.db);
    await lossy.run();
    // the first import noted the copied records it could store, the second one notes how many there are
    expect(counted(lossy.db)).toEqual({ ...imported, events: Number(imported['events']) + 1, notes: 2 });
    expect(rows(lossy.db, "SELECT id FROM tool_calls WHERE name = 'unknown'")).toEqual([]);
    expect(new UsageRepo(lossy.db).verifyRollups(SCOPE)).toEqual([]);
  });

  it('can be run again: a second pass over a complete database changes nothing a person sees', async () => {
    const lossy = instance(home());
    await importWithLoss(lossy);
    await reset(lossy.db);
    await lossy.run();
    const before = view(lossy.db);

    await reset(lossy.db);
    await lossy.run();
    expect(view(lossy.db)).toEqual(before);
  });

  it('reads an untracked file of a finished session again, even when the app starts days later', async () => {
    const from = home();
    const lossy = instance(from);
    await importWithLoss(lossy);
    lossy.db.driver.prepare("UPDATE sessions SET state = 'completed'").run();
    lossy.db.driver.prepare("UPDATE transcript_files SET state = 'untracked'").run();
    from.clock.advance(100 * HOUR);

    await reset(lossy.db);
    await lossy.run();
    expect(rows(lossy.db, "SELECT name FROM tool_calls WHERE name = 'unknown' OR summary IS NULL")).toEqual([]);
  });

  it('reads the history behind the tail window too, and does not untrack the file before it is read', async () => {
    // more lines than the head reads and more bytes than the tail window: the middle of the file is backfill
    const long: SessionSpec = {
      id: S1,
      project: 'p1',
      mtimeAgeMs: HOUR,
      build: (b) => {
        b.user('a long session');
        for (let i = 0; i < 300; i += 1) {
          b.toolResult(b.toolUse('Bash', { command: i === 250 ? LONG : `echo ${String(i)}` }));
        }
      },
    };
    const from = home([long]);
    const settings = { tailWindowBytes: 2048 };
    const clean = instance(from, settings);
    await clean.run();
    const lossy = instance(from, settings);
    await importWithLoss(lossy);
    expect(rows(lossy.db, "SELECT id FROM tool_calls WHERE name = 'unknown'")).toHaveLength(1);
    from.clock.advance(100 * HOUR);
    clean.db.driver.prepare("UPDATE sessions SET state = 'completed'").run();

    await reset(lossy.db);
    const phases = await lossy.run(() => {
      lossy.db.driver.prepare("UPDATE sessions SET state = 'completed'").run();
    });
    expect(phases).toContain('backfill');
    expect(rows(lossy.db, "SELECT id FROM tool_calls WHERE name = 'unknown' OR summary IS NULL")).toEqual([]);
    expect(rows(lossy.db, 'SELECT count(*) AS n FROM tool_calls')).toEqual([{ n: 300 }]);
    expect(rows(lossy.db, 'SELECT count(*) AS n FROM events')).toEqual(
      rows(clean.db, 'SELECT count(*) AS n FROM events'),
    );
  });

  it('leaves the cursors of a file that is gone, and of a retired file, as they are', async () => {
    const from = home();
    const lossy = instance(from);
    await importWithLoss(lossy);
    rmSync(path.join(from.dir, 'projects', 'p1', `${S1}.jsonl`));
    lossy.db.driver.prepare("UPDATE transcript_files SET state = 'retired' WHERE agent_uid IS NOT NULL").run();
    const before = rows(lossy.db, 'SELECT * FROM transcript_files ORDER BY id');

    const plan = await planImportReset(lossy.db, SCOPE);
    expect(plan).toMatchObject({ fileIds: [], bytes: 0, missing: 1 });
    resetImportCursors(lossy.db, SCOPE, plan);
    expect(rows(lossy.db, 'SELECT * FROM transcript_files ORDER BY id')).toEqual(before);
  });
});
