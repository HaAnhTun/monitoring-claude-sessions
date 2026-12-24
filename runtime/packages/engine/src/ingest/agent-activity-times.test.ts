// The times of an agent row over a real database (CAW-152): `agents.started_at` and `agents.last_activity_at` come from the
// records and hook events of the agent, never from the clock of the ingest, whatever creates the row first (the meta file of a
// subagent, a usage row, the link record of the parent) and in whatever order the files arrive.
import { join } from 'node:path';

import type { EventKind } from '@mcs/shared';
import { FakeClock, useTempDirs } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { openInstanceDb, type InstanceDb } from '../db/open.ts';
import { TranscriptFilesRepo } from '../db/repos/transcript-files.ts';
import { withWriteTx } from '../db/write.ts';
import { FIXTURE_INSTANCE_ID, FIXTURE_SESSION_ID, SEQUENCE_START } from '../../test/fixtures/hook-sequences.ts';
import { eventRow, type LogicalEvent } from './event-row.ts';
import type { UsageValues } from '../db/repos/usage.ts';
import { createIngestWriter, type IngestItem, type IngestWriterHandle } from './writer.ts';

const tempDir = useTempDirs();
const CTX = { instanceId: FIXTURE_INSTANCE_ID };
const T = SEQUENCE_START;
/** The clock of the writer: every record of these tests is older unless it says otherwise, so an ingest time is easy to tell. */
const NOW = T + 10 * 60_000;
const HELPER = 'a0123456789abcdef';

interface Rig {
  readonly db: InstanceDb;
  readonly clock: FakeClock;
  writer: IngestWriterHandle;
}

const dbs: InstanceDb[] = [];
const writers: IngestWriterHandle[] = [];
afterEach(async () => {
  for (const writer of writers.splice(0)) await writer.close();
  for (const db of dbs.splice(0)) db.close();
});

function writerOver(db: InstanceDb): IngestWriterHandle {
  const writer = createIngestWriter({ db, scope: CTX, retryBaseMs: 1, retryMaxMs: 2, sleep: () => Promise.resolve() });
  writers.push(writer);
  return writer;
}

function rig(): Rig {
  const clock = new FakeClock(NOW);
  const db = openInstanceDb({
    path: join(tempDir('agent-times').path, 'monitor.db'),
    expectedInstanceId: FIXTURE_INSTANCE_ID,
    mode: 'serve',
    runtimeVersion: '3.0.0',
    clock,
  });
  dbs.push(db);
  return { db, clock, writer: writerOver(db) };
}

async function transcript(r: Rig, ...items: IngestItem[]): Promise<void> {
  expect(r.writer.submit({ source: 'transcript', items, bytes: 10 })).toBe(true);
  await r.writer.flushNow();
}

function record(agentUid: string | null, kind: EventKind, key: string, at: number): IngestItem {
  const stamp = { at, rank: 20, tie: key };
  return {
    kind: 'record',
    events: [{ k: 'activity', sessionId: FIXTURE_SESSION_ID, agentId: agentUid, stamp, via: 'assistant' }],
    rows: [
      {
        t: 'event',
        row: eventRow({
          sessionUid: FIXTURE_SESSION_ID,
          agentUid,
          kind,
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

/** The `system/turn_duration` record that closes a turn: a timeline row and a turn end, but no activity event. */
function turnDuration(agentUid: string, key: string, at: number): IngestItem {
  const stamp = { at, rank: 61, tie: key };
  const end: LogicalEvent = {
    k: 'turn.end',
    sessionId: FIXTURE_SESSION_ID,
    agentId: agentUid,
    promptId: null,
    stamp,
    kind: 'turn_duration',
  };
  return {
    kind: 'record',
    events: [end],
    rows: [
      {
        t: 'event',
        row: eventRow({
          sessionUid: FIXTURE_SESSION_ID,
          agentUid,
          kind: 'turn.duration',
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

/** What the importer sends ahead of the first records of an agent file: it carries no time of its own. */
function meta(): IngestItem {
  return { kind: 'record', events: [{ k: 'agent.meta', sessionId: FIXTURE_SESSION_ID, agentId: HELPER }], rows: [] };
}

/** The tool result in the parent file that names the subagent: its time is that of the parent, not of the agent. */
function link(at: number): IngestItem {
  const stamp = { at, rank: 30, tie: 'r-link' };
  return {
    kind: 'record',
    events: [
      {
        k: 'agent.link',
        sessionId: FIXTURE_SESSION_ID,
        agentId: HELPER,
        toolUseId: 'toolu_fixture_link',
        status: 'completed',
        stamp,
      },
    ],
    rows: [],
  };
}

/** A hook envelope that the writer sees as the end of the subagent. */
function stopHook(at: number): IngestItem {
  const stamp = { at, rank: 70, tie: 'h-stop' };
  return {
    kind: 'envelope',
    events: [{ k: 'agent.stop', sessionId: FIXTURE_SESSION_ID, agentId: HELPER, agentType: 'general-purpose', stamp }],
    rows: [],
  };
}

const helperRecords = (): IngestItem[] => [
  record(HELPER, 'prompt.submit', 'u-sub-1', T + 60_000),
  record(HELPER, 'assistant.message', 'a-sub-1', T + 61_000),
];

const USAGE: UsageValues = {
  model: 'claude-fixture',
  inputTokens: 1,
  outputTokens: 2,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  cacheCreation5mTokens: 0,
  cacheCreation1hTokens: 0,
  thinkingTokens: 0,
  webSearchRequests: 0,
  webFetchRequests: 0,
  legacyIn: 1,
  legacyOut: 2,
  legacyCr: 0,
  legacyCc: 0,
  usageSource: 'top',
  invalidValues: 0,
  finalized: true,
  synthetic: false,
  ts: T + 60_500,
};

/** The row of the agent file, and the usage item of one of its records. */
function usageOfHelperFile(r: Rig, ts: number | null): IngestItem {
  const files = new TranscriptFilesRepo(r.db);
  const { id } = withWriteTx(r.db, CTX, (tx) =>
    files.register(CTX, tx, {
      path: 'C:/fixture/agent.jsonl',
      pathKey: 'c:/fixture/agent.jsonl',
      kind: 'subagent',
      sessionUid: FIXTURE_SESSION_ID,
      agentUid: HELPER,
      runUid: null,
      sessionId: null,
      agentId: null,
      workflowRunId: null,
      birthMs: null,
      firstSeenMtimeMs: T,
      mtimeSeen: T,
    }),
  );
  return {
    kind: 'record',
    events: [],
    rows: [{ t: 'usage', fileId: id, messageKey: 'msg_fixture_1', values: { ...USAGE, ts } }],
  };
}

interface AgentTimes {
  readonly started: number;
  readonly last: number;
  readonly ended: number | null;
}

function helperOf(db: InstanceDb): AgentTimes {
  const row = db.driver
    .prepare<AgentTimes>(
      'SELECT started_at AS started, last_activity_at AS last, ended_at AS ended FROM agents WHERE agent_uid = ?',
    )
    .get([HELPER]);
  if (row === undefined) throw new Error('the agent of the test has no row');
  return row;
}

describe('the times of a subagent row come from its records, in every order of arrival (CAW-152)', () => {
  const orders: readonly (readonly [string, () => IngestItem[][]])[] = [
    ['the meta file and the records in one transaction', () => [[meta(), ...helperRecords()]]],
    ['the meta file alone, then the records', () => [[meta()], helperRecords()]],
    ['the records first, the meta file later', () => [helperRecords(), [meta()]]],
    [
      'the link of the parent first, then the meta file and the records',
      () => [[link(T + 90_000)], [meta()], helperRecords()],
    ],
    [
      'the meta file and the records, then the link of the parent',
      () => [[meta(), ...helperRecords()], [link(T + 90_000)]],
    ],
    [
      'record by record, the newest first',
      () => [
        [meta()],
        [record(HELPER, 'assistant.message', 'a-sub-1', T + 61_000)],
        [record(HELPER, 'prompt.submit', 'u-sub-1', T + 60_000)],
      ],
    ],
  ];

  it.each(orders)('%s', async (_name, batches) => {
    const r = rig();
    for (const batch of batches()) {
      await transcript(r, ...batch);
      // a later tick of the clock: a time of the ingest would differ from one transaction to the next
      r.clock.advance(60_000);
    }
    const times = helperOf(r.db);
    expect(times.started - T).toBe(60_000);
    expect(times.last - T).toBe(61_000);
  });

  it('counts the record that closes the turn of the agent in a later transaction', async () => {
    const r = rig();
    await transcript(r, meta(), ...helperRecords());
    await transcript(r, turnDuration(HELPER, 's-sub-1', T + 62_000));
    expect(helperOf(r.db).last - T).toBe(62_000);
    // and stays when the next thing that names the agent carries no time of the agent
    await transcript(r, link(T + 90_000));
    expect(helperOf(r.db).last - T).toBe(62_000);
  });

  it('is not moved by a meta file that is read again later', async () => {
    const r = rig();
    await transcript(r, meta(), ...helperRecords());
    r.clock.advance(60 * 60_000);
    await transcript(r, meta());
    const times = helperOf(r.db);
    expect(times.started - T).toBe(60_000);
    expect(times.last - T).toBe(61_000);
  });

  it('takes the record time of an agent that writes after its meta file was read', async () => {
    const r = rig();
    await transcript(r, meta());
    await transcript(r, record(HELPER, 'prompt.submit', 'u-live-1', NOW + 5000));
    const times = helperOf(r.db);
    expect(times.started).toBe(NOW + 5000);
    expect(times.last).toBe(NOW + 5000);
  });

  it('ends at the stop hook and not at the time of the ingest', async () => {
    const r = rig();
    await transcript(r, meta());
    await transcript(r, stopHook(T + 70_000));
    const times = helperOf(r.db);
    expect((times.ended ?? 0) - T).toBe(70_000);
    expect(times.started - T).toBeLessThanOrEqual(70_000);
  });

  it('a row an earlier version stored with the ingest time heals at the next record, after a restart', async () => {
    const r = rig();
    await transcript(r, meta(), ...helperRecords());
    r.db.driver
      .prepare(
        'UPDATE agents SET started_at = :now, last_activity_at = :now, first_seen_at = :now WHERE agent_uid = :uid',
      )
      .run({ now: NOW, uid: HELPER });
    await r.writer.close();
    r.writer = writerOver(r.db);
    await transcript(r, record(HELPER, 'assistant.message', 'a-sub-2', T + 63_000));
    expect(helperOf(r.db).last - T).toBe(63_000);
  });
});

describe('a subagent row that a usage row creates (CAW-152)', () => {
  it('takes the time of the usage record, not the time of the ingest', async () => {
    const r = rig();
    await transcript(r, usageOfHelperFile(r, T + 60_500));
    const times = helperOf(r.db);
    expect(times.started - T).toBe(60_500);
    expect(times.last - T).toBe(60_500);
    const session = r.db.driver
      .prepare<{ started: number; last: number }>(
        'SELECT started_at AS started, last_activity_at AS last FROM sessions WHERE session_uid = ?',
      )
      .get([FIXTURE_SESSION_ID]);
    expect((session?.started ?? 0) - T).toBe(60_500);
    expect((session?.last ?? 0) - T).toBe(60_500);
  });

  it('takes the records of the agent when they follow', async () => {
    const r = rig();
    await transcript(r, usageOfHelperFile(r, T + 60_500));
    await transcript(r, ...helperRecords());
    const times = helperOf(r.db);
    expect(times.started - T).toBe(60_000);
    expect(times.last - T).toBe(61_000);
  });

  it('takes the records over the clock when the usage record has no time', async () => {
    const r = rig();
    await transcript(r, usageOfHelperFile(r, null));
    await transcript(r, ...helperRecords());
    const times = helperOf(r.db);
    expect(times.started - T).toBe(60_000);
    expect(times.last - T).toBe(61_000);
  });
});
