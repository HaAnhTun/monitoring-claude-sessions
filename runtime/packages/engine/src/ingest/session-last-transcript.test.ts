// The last transcript record of a session over a real database (CAW-151): `sessions.last_transcript_at` is the time of the
// newest record of any transcript file of the session (the main file or an agent file), and it is what the session query
// answers as `freshness.lastTranscriptAt` and `sources.transcript`. A hook event, a note of the monitor and the stand-in time
// of `session.seen` (the mtime of the file or the clock) are no transcript record.
import { join } from 'node:path';

import { FakeClock, useTempDirs } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { openInstanceDb, type InstanceDb } from '../db/open.ts';
import {
  FIXTURE_INSTANCE_ID,
  FIXTURE_SESSION_ID,
  SEQUENCE_START,
  labSequence,
} from '../../test/fixtures/hook-sequences.ts';
import { eventRow } from './event-row.ts';
import { createIngestWriter, envelopeItem, type IngestItem, type IngestWriterHandle } from './writer.ts';

const tempDir = useTempDirs();
const CTX = { instanceId: FIXTURE_INSTANCE_ID };
const T = SEQUENCE_START;
const NOW = T + 10 * 60_000;
const HELPER = 'a0123456789abcdef';

interface Rig {
  readonly db: InstanceDb;
  readonly writer: IngestWriterHandle;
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
  const db = openInstanceDb({
    path: join(tempDir('last-transcript').path, 'monitor.db'),
    expectedInstanceId: FIXTURE_INSTANCE_ID,
    mode: 'serve',
    runtimeVersion: '3.0.0',
    clock: new FakeClock(NOW),
  });
  dbs.push(db);
  return { db, writer: writerOver(db) };
}

async function transcript(r: Rig, ...items: IngestItem[]): Promise<void> {
  expect(r.writer.submit({ source: 'transcript', items, bytes: 10 })).toBe(true);
  await r.writer.flushNow();
}

async function hooks(r: Rig, startAt: number): Promise<number> {
  const envelopes = labSequence({ startAt });
  const items = envelopes.map((env, i) => envelopeItem(env, { segment: 'seg', offset: i }));
  expect(r.writer.submit({ source: 'spool', items, bytes: 10 })).toBe(true);
  await r.writer.flushNow();
  return envelopes.length;
}

/** A conversational record: its timeline row and its activity event. */
function record(agentUid: string | null, key: string, at: number): IngestItem {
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

/** A record that is activity but has no timeline row of its own (a meta record of the user side). */
function activityOnly(key: string, at: number): IngestItem {
  const stamp = { at, rank: 10, tie: key };
  return {
    kind: 'record',
    events: [{ k: 'activity', sessionId: FIXTURE_SESSION_ID, agentId: null, stamp, via: 'user' }],
    rows: [],
  };
}

/** A record with a timeline row and no activity event (a system record, or a copy of a record of an earlier session). */
function rowOnly(key: string, at: number): IngestItem {
  return { ...record(null, key, at), events: [] };
}

/** What the importer sends for the head of a main transcript: its stamp may be the mtime of the file or the clock. */
function seen(at: number): IngestItem {
  return {
    kind: 'record',
    events: [{ k: 'session.seen', sessionId: FIXTURE_SESSION_ID, stamp: { at, rank: 0, tie: 't:1:seen' } }],
    rows: [],
  };
}

function lastTranscript(db: InstanceDb): number | null {
  const row = db.driver
    .prepare<{ at: number | null }>('SELECT last_transcript_at AS at FROM sessions WHERE session_uid = ?')
    .get([FIXTURE_SESSION_ID]);
  if (row === undefined) throw new Error('the session of the test has no row');
  return row.at;
}

describe('the last transcript record of a session (CAW-151)', () => {
  it('is the time of the newest record that was imported', async () => {
    const r = rig();
    await transcript(r, seen(T + 1000), record(null, 'a-1', T + 1000), record(null, 'a-2', T + 2000));
    expect(lastTranscript(r.db)).toBe(T + 2000);
    await transcript(r, record(null, 'a-3', T + 3000));
    expect(lastTranscript(r.db)).toBe(T + 3000);
  });

  it('counts the records of an agent file', async () => {
    const r = rig();
    await transcript(r, record(null, 'a-1', T + 2000));
    await transcript(r, record(HELPER, 'a-sub-1', T + 61_000));
    expect(lastTranscript(r.db)).toBe(T + 61_000);
  });

  it('counts a record without a timeline row and a record without an activity event', async () => {
    const r = rig();
    await transcript(r, activityOnly('u-meta-1', T + 4000));
    expect(lastTranscript(r.db)).toBe(T + 4000);
    await transcript(r, rowOnly('s-1', T + 5000));
    expect(lastTranscript(r.db)).toBe(T + 5000);
  });

  it('does not go back when an older part of a file is read later', async () => {
    const r = rig();
    await transcript(r, record(null, 'a-2', T + 9000));
    await transcript(r, record(null, 'a-1', T + 1000));
    expect(lastTranscript(r.db)).toBe(T + 9000);
  });

  it('is set by a record that is read again for a row that was stored without it', async () => {
    const r = rig();
    await transcript(r, record(null, 'a-1', T + 2000));
    r.db.driver.prepare('UPDATE sessions SET last_transcript_at = NULL').run();
    await r.writer.close();
    await transcript({ db: r.db, writer: writerOver(r.db) }, record(null, 'a-1', T + 2000));
    expect(lastTranscript(r.db)).toBe(T + 2000);
  });

  it('is not set by the head of a file alone, whose time is no record time', async () => {
    const r = rig();
    await transcript(r, seen(NOW));
    expect(lastTranscript(r.db)).toBeNull();
  });

  it('stays unset for a session that only hooks reported', async () => {
    const r = rig();
    await hooks(r, T);
    expect(lastTranscript(r.db)).toBeNull();
  });

  it('is not moved by a later hook event or a later note of the monitor', async () => {
    const r = rig();
    await transcript(r, record(null, 'a-1', T + 2000));
    await hooks(r, T + 30_000);
    await transcript(r, {
      kind: 'record',
      events: [],
      rows: [
        {
          t: 'reconciliation',
          sessionUid: FIXTURE_SESSION_ID,
          kind: 'copied_records',
          at: T + 5 * 60_000,
          detail: { reason: 'FIXTURE' },
        },
      ],
    });
    expect(lastTranscript(r.db)).toBe(T + 2000);
  });
});
