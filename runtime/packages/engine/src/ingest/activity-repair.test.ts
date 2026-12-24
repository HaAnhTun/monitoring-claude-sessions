// The repair of the activity times of an older database (CAW-152): the rows of a session that nothing derives again are put
// right once, from the stored facts and events, by the same rule the writer uses. The same place fills the time of the last
// transcript record that a database imported before CAW-151 does not have (CAW-175).
import { join } from 'node:path';

import { FakeClock, useTempDirs } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { openInstanceDb, type InstanceDb } from '../db/open.ts';
import { MetaRepo } from '../db/repos/meta.ts';
import { FIXTURE_INSTANCE_ID, FIXTURE_SESSION_ID, SEQUENCE_START } from '../../test/fixtures/hook-sequences.ts';
import {
  ACTIVITY_REPAIR_KEY,
  TRANSCRIPT_TIME_BACKFILL_KEY,
  backfillLastTranscriptTimes,
  repairActivityTimes,
} from './activity-repair.ts';
import { eventRow } from './event-row.ts';
import { createIngestWriter, type IngestItem, type IngestWriterHandle } from './writer.ts';

const tempDir = useTempDirs();
const CTX = { instanceId: FIXTURE_INSTANCE_ID };
const T = SEQUENCE_START;
/** The clock of the database and of the writer, ten minutes after the records: the "time of the ingest". */
const NOW = T + 10 * 60_000;
const HELPER = 'a0123456789abcdef';
const SECOND_SESSION = '99999999-9999-4999-8999-999999999999';

const dbs: InstanceDb[] = [];
const writers: IngestWriterHandle[] = [];
afterEach(async () => {
  for (const writer of writers.splice(0)) await writer.close();
  for (const db of dbs.splice(0)) db.close();
});

function open(): InstanceDb {
  const db = openInstanceDb({
    path: join(tempDir('activity-repair').path, 'monitor.db'),
    expectedInstanceId: FIXTURE_INSTANCE_ID,
    mode: 'serve',
    runtimeVersion: '3.0.0',
    clock: new FakeClock(NOW),
  });
  dbs.push(db);
  return db;
}

function record(sessionId: string, agentUid: string | null, key: string, at: number): IngestItem {
  const stamp = { at, rank: 20, tie: key };
  return {
    kind: 'record',
    events: [{ k: 'activity', sessionId, agentId: agentUid, stamp, via: 'assistant' }],
    rows: [
      {
        t: 'event',
        row: eventRow({
          sessionUid: sessionId,
          agentUid,
          kind: 'assistant.message',
          sources: 2,
          stamp,
          tsSource: 'record',
          receivedAt: at,
          recordUuid: key,
        }),
      },
    ],
  };
}

/** A session with a parent record at `T + 2 s` and a subagent that writes from `T + 60 s` to `T + 61 s`. */
function sessionItems(sessionId: string, tag: string): IngestItem[] {
  return [
    { kind: 'record', events: [{ k: 'agent.meta', sessionId, agentId: HELPER }], rows: [] },
    record(sessionId, null, `${tag}-main`, T + 2000),
    record(sessionId, HELPER, `${tag}-sub-1`, T + 60_000),
    record(sessionId, HELPER, `${tag}-sub-2`, T + 61_000),
  ];
}

async function seed(db: InstanceDb, ...items: IngestItem[]): Promise<void> {
  const writer = createIngestWriter({ db, scope: CTX, retryBaseMs: 1, retryMaxMs: 2, sleep: () => Promise.resolve() });
  writers.push(writer);
  expect(writer.submit({ source: 'transcript', items, bytes: 10 })).toBe(true);
  await writer.flushNow();
}

/** What an earlier version stored: the clock of the ingest in the rows of the session and of its agents. */
function corrupt(db: InstanceDb): void {
  db.driver.prepare('UPDATE sessions SET last_activity_at = :now').run({ now: NOW });
  db.driver
    .prepare('UPDATE agents SET started_at = :now, last_activity_at = :now, first_seen_at = :now WHERE kind != :main')
    .run({ now: NOW, main: 'main' });
  db.driver.prepare("UPDATE agents SET last_activity_at = :now WHERE kind = 'main'").run({ now: NOW });
}

interface Times {
  readonly sessionUid: string;
  readonly sessionLast: number;
  readonly mainLast: number;
  readonly helperStarted: number;
  readonly helperLast: number;
}

function timesOf(db: InstanceDb, sessionUid = FIXTURE_SESSION_ID): Times {
  const row = db.driver
    .prepare<Times>(
      `SELECT s.session_uid AS sessionUid, s.last_activity_at AS sessionLast, m.last_activity_at AS mainLast,
              h.started_at AS helperStarted, h.last_activity_at AS helperLast
         FROM sessions s
         JOIN agents m ON m.session_id = s.id AND m.agent_uid = 'main'
         JOIN agents h ON h.session_id = s.id AND h.agent_uid = '${HELPER}'
        WHERE s.session_uid = ?`,
    )
    .get([sessionUid]);
  if (row === undefined) throw new Error('the session of the test has no row');
  return row;
}

const RIGHT = { sessionLast: T + 61_000, mainLast: T + 61_000, helperStarted: T + 60_000, helperLast: T + 61_000 };

function changeCount(db: InstanceDb): number {
  return (
    db.driver.prepare<{ n: number }>("SELECT count(*) AS n FROM changes WHERE kind IN ('session','agent')").get([])
      ?.n ?? 0
  );
}

describe('the repair of the activity times of an older database (CAW-152)', () => {
  it('puts the session, its main agent and its subagents right from the stored facts and events', async () => {
    const db = open();
    await seed(db, ...sessionItems(FIXTURE_SESSION_ID, 'a'));
    corrupt(db);
    const before = changeCount(db);
    const result = await repairActivityTimes(db, CTX);
    expect(result).toEqual({ scanned: 1, sessions: 1, agents: 2 });
    expect(timesOf(db)).toMatchObject(RIGHT);
    // a client that holds the old rows is told to read the new ones
    expect(changeCount(db)).toBe(before + 3);
  });

  it('works through every session in batches', async () => {
    const db = open();
    await seed(db, ...sessionItems(FIXTURE_SESSION_ID, 'a'), ...sessionItems(SECOND_SESSION, 'b'));
    corrupt(db);
    expect(await repairActivityTimes(db, CTX, { batchSize: 1 })).toEqual({ scanned: 2, sessions: 2, agents: 4 });
    expect(timesOf(db)).toMatchObject(RIGHT);
    expect(timesOf(db, SECOND_SESSION)).toMatchObject(RIGHT);
  });

  it('writes nothing for rows that are right', async () => {
    const db = open();
    await seed(db, ...sessionItems(FIXTURE_SESSION_ID, 'a'));
    const before = changeCount(db);
    expect(await repairActivityTimes(db, CTX)).toEqual({ scanned: 1, sessions: 0, agents: 0 });
    expect(changeCount(db)).toBe(before);
  });

  it('runs once per database', async () => {
    const db = open();
    await seed(db, ...sessionItems(FIXTURE_SESSION_ID, 'a'));
    await repairActivityTimes(db, CTX);
    expect(new MetaRepo(db).get(CTX, ACTIVITY_REPAIR_KEY)).toBe('1');
    corrupt(db);
    expect(await repairActivityTimes(db, CTX)).toEqual({ scanned: 0, sessions: 0, agents: 0 });
    expect(timesOf(db).sessionLast).toBe(NOW);
  });

  it('leaves a row that nothing is known about, as after retention removed its events', async () => {
    const db = open();
    await seed(db, {
      kind: 'record',
      events: [{ k: 'agent.meta', sessionId: FIXTURE_SESSION_ID, agentId: HELPER }],
      rows: [],
    });
    const before = timesOf(db);
    expect(await repairActivityTimes(db, CTX)).toEqual({ scanned: 1, sessions: 0, agents: 0 });
    expect(timesOf(db)).toEqual(before);
  });

  it('refuses a batch that is no positive whole number', async () => {
    const db = open();
    await expect(repairActivityTimes(db, CTX, { batchSize: 0 })).rejects.toThrow(RangeError);
  });
});

/** What a version before CAW-151 stored: no transcript time in any session. */
function forgetTranscriptTimes(db: InstanceDb): void {
  db.driver.prepare('UPDATE sessions SET last_transcript_at = NULL').run();
}

function transcriptTimeOf(db: InstanceDb, sessionUid = FIXTURE_SESSION_ID): number | null {
  const row = db.driver
    .prepare<{ at: number | null }>('SELECT last_transcript_at AS at FROM sessions WHERE session_uid = ?')
    .get([sessionUid]);
  if (row === undefined) throw new Error('the session of the test has no row');
  return row.at;
}

/** A stored row that is no transcript record: a hook event (`sources` 1) or a note of the monitor (`sources` 4). */
function addEventRow(db: InstanceDb, sources: 1 | 4, at: number): void {
  db.driver
    .prepare(
      `INSERT INTO events (session_id, kind, severity, sources, ts, ts_source, received_at, natural_key)
         SELECT id, 'monitor.gap', 1, :sources, :at, 'derived', :at, :key FROM sessions WHERE session_uid = :uid`,
    )
    .run({ sources, at, key: `test:${String(sources)}:${String(at)}`, uid: FIXTURE_SESSION_ID });
}

describe('the last transcript time of an older database (CAW-175)', () => {
  it('is filled from the newest stored transcript record of any agent, and the session is announced', async () => {
    const db = open();
    await seed(db, ...sessionItems(FIXTURE_SESSION_ID, 'a'));
    forgetTranscriptTimes(db);
    const before = changeCount(db);
    expect(await backfillLastTranscriptTimes(db, CTX)).toEqual({ scanned: 1, sessions: 1 });
    expect(transcriptTimeOf(db)).toBe(T + 61_000);
    expect(changeCount(db)).toBe(before + 1);
  });

  it('counts no hook event and no note of the monitor', async () => {
    const db = open();
    await seed(db, record(FIXTURE_SESSION_ID, null, 'a-1', T + 2000));
    forgetTranscriptTimes(db);
    addEventRow(db, 1, T + 90_000);
    addEventRow(db, 4, T + 95_000);
    await backfillLastTranscriptTimes(db, CTX);
    expect(transcriptTimeOf(db)).toBe(T + 2000);
  });

  it('stays unset for a session without a stored transcript record', async () => {
    const db = open();
    await seed(db, {
      kind: 'record',
      events: [{ k: 'agent.meta', sessionId: FIXTURE_SESSION_ID, agentId: HELPER }],
      rows: [],
    });
    addEventRow(db, 1, T + 2000);
    const before = changeCount(db);
    expect(await backfillLastTranscriptTimes(db, CTX)).toEqual({ scanned: 1, sessions: 0 });
    expect(transcriptTimeOf(db)).toBeNull();
    expect(changeCount(db)).toBe(before);
  });

  it('never changes a value that exists', async () => {
    const db = open();
    await seed(db, ...sessionItems(FIXTURE_SESSION_ID, 'a'), ...sessionItems(SECOND_SESSION, 'b'));
    forgetTranscriptTimes(db);
    // older than the stored records, so a pass that derived the column again would move it
    db.driver
      .prepare('UPDATE sessions SET last_transcript_at = :at WHERE session_uid = :uid')
      .run({ at: T + 5, uid: SECOND_SESSION });
    const before = changeCount(db);
    expect(await backfillLastTranscriptTimes(db, CTX)).toEqual({ scanned: 1, sessions: 1 });
    expect(transcriptTimeOf(db)).toBe(T + 61_000);
    expect(transcriptTimeOf(db, SECOND_SESSION)).toBe(T + 5);
    expect(changeCount(db)).toBe(before + 1);
  });

  it('is filled in a database whose activity times are repaired already', async () => {
    const db = open();
    await seed(db, ...sessionItems(FIXTURE_SESSION_ID, 'a'));
    await repairActivityTimes(db, CTX);
    forgetTranscriptTimes(db);
    expect(new MetaRepo(db).get(CTX, ACTIVITY_REPAIR_KEY)).toBe('1');
    expect(await backfillLastTranscriptTimes(db, CTX)).toEqual({ scanned: 1, sessions: 1 });
    expect(transcriptTimeOf(db)).toBe(T + 61_000);
  });

  it('works through every session in batches and runs once per database', async () => {
    const db = open();
    await seed(db, ...sessionItems(FIXTURE_SESSION_ID, 'a'), ...sessionItems(SECOND_SESSION, 'b'));
    forgetTranscriptTimes(db);
    expect(await backfillLastTranscriptTimes(db, CTX, { batchSize: 1 })).toEqual({ scanned: 2, sessions: 2 });
    expect(transcriptTimeOf(db, SECOND_SESSION)).toBe(T + 61_000);
    expect(new MetaRepo(db).get(CTX, TRANSCRIPT_TIME_BACKFILL_KEY)).toBe('1');
    forgetTranscriptTimes(db);
    expect(await backfillLastTranscriptTimes(db, CTX)).toEqual({ scanned: 0, sessions: 0 });
    expect(transcriptTimeOf(db)).toBeNull();
  });

  it('refuses a batch that is no positive whole number', async () => {
    const db = open();
    await expect(backfillLastTranscriptTimes(db, CTX, { batchSize: 0 })).rejects.toThrow(RangeError);
  });
});
