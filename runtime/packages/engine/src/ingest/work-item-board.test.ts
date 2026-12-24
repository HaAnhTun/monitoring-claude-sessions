// The stored task board (02 7.11): what the refresh writes and announces, that an up-to-date board costs no transaction,
// that every derived value fits the columns of `work_items`, and when the refresher derives again (one job per interval,
// only for a change of a session or of the attempts).
import { join } from 'node:path';

import type { BoardItem } from '@mcs/shared';
import { FIXTURE_EPOCH_MS, FakeClock, useTempDirs } from '@mcs/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SqlValue } from '../db/driver.ts';
import { openInstanceDb, type InstanceDb } from '../db/open.ts';
import { WorkItemsRepo, type WorkItemRow } from '../db/repos/work-items.ts';
import { withWriteTx } from '../db/write.ts';
import {
  BOARD_REFRESH_INTERVAL_MS,
  createWorkItemBoardRefresher,
  refreshWorkItemBoard,
  type BoardSettings,
} from './work-item-board.ts';

const tempDir = useTempDirs();
const INSTANCE_ID = '11111111-1111-4111-8111-111111111111';
const CTX = { instanceId: INSTANCE_ID };
const T0 = FIXTURE_EPOCH_MS;

const open: InstanceDb[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const db of open.splice(0)) db.close();
});

function database(clock = new FakeClock(T0)): InstanceDb {
  const db = openInstanceDb({
    path: join(tempDir('work-item-board').path, 'monitor.db'),
    expectedInstanceId: INSTANCE_ID,
    mode: 'serve',
    runtimeVersion: '3.0.0',
    clock,
  });
  open.push(db);
  return db;
}

const settings = (declared: BoardItem[] = [], labelPrefix = ''): BoardSettings => ({ declared, labelPrefix });
const uidOf = (n: number): string => `dddddddd-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

function put(db: InstanceDb, table: string, row: Record<string, SqlValue>): number {
  const columns = Object.keys(row);
  return db.driver
    .prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((c) => `:${c}`).join(', ')})`)
    .run(row).lastInsertRowid;
}

function addSession(db: InstanceDb, n: number, over: Record<string, SqlValue> = {}): number {
  return put(db, 'sessions', {
    session_uid: uidOf(n),
    label: `session ${String(n)}`,
    matched: 1,
    first_seen_at: T0,
    started_at: T0 + n,
    last_activity_at: T0 + n,
    state: 'working',
    updated_at: T0,
    ...over,
  });
}

function setSession(db: InstanceDb, id: number, column: 'label' | 'state', value: string): void {
  db.driver.prepare(`UPDATE sessions SET ${column} = :value WHERE id = :id`).run({ id, value });
}

function addAttempt(db: InstanceDb, offset: number, part: string, sessionId: number | null = null): void {
  put(db, 'attempt_runs', {
    source_id: 1,
    generation: 1,
    start_offset: offset,
    part,
    started_at: T0 + offset,
    evidence: 'FIXTURE',
    session_id: sessionId,
    updated_at: T0,
  });
}

/** The item ids of the `work_item/upsert` changes after `since`, in order. */
function announced(db: InstanceDb, since = 0): number[] {
  return db.driver
    .prepare<{ id: number }>(
      "SELECT entity_id AS id FROM changes WHERE kind = 'work_item' AND op = 'upsert' AND seq > :since ORDER BY seq",
    )
    .all({ since })
    .map((row) => row.id);
}

/** The session row ids of the `session/upsert` changes after `since`, ascending. */
function announcedSessions(db: InstanceDb, since = 0): number[] {
  return db.driver
    .prepare<{ id: number }>(
      "SELECT entity_id AS id FROM changes WHERE kind = 'session' AND op = 'upsert' AND seq > :since ORDER BY entity_id",
    )
    .all({ since })
    .map((row) => row.id);
}

/** True when `updated_seq` of the session is the seq of its last `session/upsert` (a client drops an older frame). */
function stampedWithItsChange(db: InstanceDb, id: number): boolean {
  return (
    db.driver
      .prepare(
        `SELECT 1 FROM sessions s WHERE s.id = :id AND s.updated_seq =
           (SELECT max(seq) FROM changes WHERE kind = 'session' AND op = 'upsert' AND entity_id = :id)`,
      )
      .get({ id }) !== undefined
  );
}

const items = (db: InstanceDb): WorkItemRow[] => new WorkItemsRepo(db).list(CTX);

function itemOf(db: InstanceDb, key: string): WorkItemRow {
  const row = new WorkItemsRepo(db).byKey(CTX, key);
  if (row === undefined) throw new Error(`no item ${key}`);
  return row;
}

describe('refreshWorkItemBoard (02 7.11)', () => {
  it('stores one item per label of the matched sessions, links them and announces each item', () => {
    const db = database();
    const a = addSession(db, 1, { label: 'alpha' });
    const b = addSession(db, 2, { label: 'alpha', state: 'completed' });
    addSession(db, 3, { label: 'gamma', matched: 0 });
    addSession(db, 4, { label: '' });
    const pinned = addSession(db, 5, { label: 'pinned one', matched: 0, pinned: 1 });

    expect(refreshWorkItemBoard(db, CTX, settings())).toEqual({ written: 2, removed: 0 });

    const alpha = itemOf(db, 'label:alpha');
    expect(alpha).toMatchObject({ kind: 'label', title: 'alpha', state: 'working', rule: 'W-LBL', boardReason: '2' });
    expect(alpha).toMatchObject({ sessionCount: 2, stateSince: T0 + 1, lastActivityAt: T0 + 2 });
    expect(new WorkItemsRepo(db).sessionsOf(CTX, alpha.id)).toEqual([a, b]);
    expect(new WorkItemsRepo(db).sessionsOf(CTX, itemOf(db, 'label:pinned one').id)).toEqual([pinned]);
    expect(items(db)).toHaveLength(2);
    expect(announced(db).sort()).toEqual(
      items(db)
        .map((row) => row.id)
        .sort(),
    );
    for (const row of items(db)) expect(row.updatedSeq).toBeGreaterThan(0);
  });

  it('announces a newly linked session and stamps it, so that a client takes its new workItemIds', () => {
    const db = database();
    const a = addSession(db, 1, { label: 'alpha' });
    addSession(db, 2, { label: 'gamma', matched: 0 });
    const head = db.headSeq();

    refreshWorkItemBoard(db, CTX, settings());

    expect(announcedSessions(db, head)).toEqual([a]);
    expect(stampedWithItsChange(db, a)).toBe(true);
  });

  it('announces only the sessions whose link was moved or removed', () => {
    const db = database();
    const moved = addSession(db, 1, { label: 'alpha' });
    addSession(db, 2, { label: 'alpha' });
    addSession(db, 3, { label: 'beta' });
    const unlabelled = addSession(db, 4, { label: 'solo' });
    const unmatched = addSession(db, 5, { label: 'beta' });
    refreshWorkItemBoard(db, CTX, settings());
    const head = db.headSeq();

    setSession(db, moved, 'label', 'beta');
    setSession(db, unlabelled, 'label', '');
    db.driver.prepare('UPDATE sessions SET matched = 0 WHERE id = :id').run({ id: unmatched });
    expect(refreshWorkItemBoard(db, CTX, settings()).removed).toBe(1);

    expect(announcedSessions(db, head)).toEqual([moved, unlabelled, unmatched]);
    for (const id of [moved, unlabelled, unmatched]) expect(stampedWithItsChange(db, id), String(id)).toBe(true);
  });

  it('writes nothing when the stored board is already right', () => {
    const db = database();
    addSession(db, 1);
    refreshWorkItemBoard(db, CTX, settings());
    const head = db.headSeq();
    expect(refreshWorkItemBoard(db, CTX, settings())).toEqual({ written: 0, removed: 0 });
    expect(db.headSeq()).toBe(head);
  });

  it('writes and announces only the item whose session changed', () => {
    const db = database();
    const a = addSession(db, 1, { label: 'alpha' });
    addSession(db, 2, { label: 'beta' });
    refreshWorkItemBoard(db, CTX, settings());
    const head = db.headSeq();

    setSession(db, a, 'state', 'waiting_input');
    expect(refreshWorkItemBoard(db, CTX, settings())).toEqual({ written: 1, removed: 0 });
    expect(itemOf(db, 'label:alpha')).toMatchObject({ state: 'waiting', boardReason: '3' });
    expect(announced(db, head)).toEqual([itemOf(db, 'label:alpha').id]);
    // no link changed: the board has nothing to say about a session
    expect(announcedSessions(db, head)).toEqual([]);
  });

  it('removes an item that no session makes any more and moves the session to its new item', () => {
    const db = database();
    const a = addSession(db, 1, { label: 'alpha' });
    // a later item that stays: without it the id of the removed row would be given to the new one, whose own change
    // would then stand in for the announcement of the removal
    addSession(db, 2, { label: 'gamma' });
    refreshWorkItemBoard(db, CTX, settings());
    const old = itemOf(db, 'label:alpha').id;
    const head = db.headSeq();

    setSession(db, a, 'label', 'beta');
    expect(refreshWorkItemBoard(db, CTX, settings())).toEqual({ written: 1, removed: 1 });
    expect(items(db).map((row) => row.itemKey)).not.toContain('label:alpha');
    expect(itemOf(db, 'label:beta').id).not.toBe(old);
    expect(new WorkItemsRepo(db).itemOfSession(CTX, a)).toBe(itemOf(db, 'label:beta').id);
    expect(announced(db, head)).toContain(old);
    expect(announcedSessions(db, head)).toEqual([a]);
  });

  it('moves a session between two items that both stay', () => {
    const db = database();
    const a = addSession(db, 1, { label: 'alpha' });
    addSession(db, 2, { label: 'alpha' });
    addSession(db, 3, { label: 'beta' });
    refreshWorkItemBoard(db, CTX, settings());

    setSession(db, a, 'label', 'beta');
    refreshWorkItemBoard(db, CTX, settings());
    expect(itemOf(db, 'label:alpha').sessionCount).toBe(1);
    expect(itemOf(db, 'label:beta').sessionCount).toBe(2);
  });

  it('keeps the time of a declared item that has no member', () => {
    const clock = new FakeClock(T0);
    const db = database(clock);
    const declared: BoardItem[] = [{ key: 'later', title: 'FIXTURE later', match: { labels: ['nothing'] } }];
    refreshWorkItemBoard(db, CTX, settings(declared));
    clock.advance(60_000);
    expect(refreshWorkItemBoard(db, CTX, settings(declared))).toEqual({ written: 0, removed: 0 });
    expect(itemOf(db, 'later')).toMatchObject({ kind: 'declared', stateSince: T0, sessionCount: 0, state: 'unknown' });
  });

  it('names the sessions of an attempt part, also an unmatched one', () => {
    const db = database();
    const a = addSession(db, 1, { matched: 0 });
    addAttempt(db, 10, 'A', a);
    refreshWorkItemBoard(db, CTX, settings([], 'step '));
    expect(itemOf(db, 'attempt:A')).toMatchObject({ kind: 'attempt', title: 'step A', sessionCount: 1 });
  });

  it('keeps every derived value inside the bounds of the columns', () => {
    const db = database();
    addSession(db, 1, { label: 'x'.repeat(200) });
    addSession(db, 2, { label: 'y'.repeat(199) + 'z' });
    addSession(db, 3, { label: 'spelled' });
    addSession(db, 4, { label: 'other' });
    addAttempt(db, 10, '');
    addAttempt(db, 20, 'p'.repeat(512));
    const declared: BoardItem[] = [
      { key: 'q', title: 't'.repeat(500), match: {} },
      { key: 'k'.repeat(500), title: 'long key', match: {} },
      { key: `${'k'.repeat(499)}l`, title: 'long key too', match: {} },
      { key: 'label:spelled', title: 'spelled by hand', match: { labels: ['other'] } },
      { key: 'label:spelled', title: 'declared twice', match: {} },
    ];

    expect(refreshWorkItemBoard(db, CTX, settings(declared)).written).toBe(10);

    const keys = items(db).map((row) => row.itemKey);
    expect(new Set(keys).size).toBe(10);
    for (const key of keys) {
      expect(key.length).toBeGreaterThanOrEqual(3);
      expect(key.length).toBeLessThanOrEqual(200);
    }
    expect(keys).toEqual(expect.arrayContaining(['declared:q', 'label:spelled', 'label:spelled#2', 'label:spelled#3']));
    expect(itemOf(db, 'declared:q').title).toBe('t'.repeat(200));
    expect(itemOf(db, 'attempt:').title).toBe('(no part)');
    // the second run finds its own keys again
    expect(refreshWorkItemBoard(db, CTX, settings(declared))).toEqual({ written: 0, removed: 0 });
  });

  it('stores the evidence of the members active last when not all of it fits, and decides over all of them', () => {
    const db = database();
    const oldest = addSession(db, 1, { label: 'big', state: 'working' });
    for (let n = 2; n <= 200; n += 1) addSession(db, n, { label: 'big', state: 'turn_ended' });

    refreshWorkItemBoard(db, CTX, settings());

    const big = itemOf(db, 'label:big');
    expect(big).toMatchObject({ sessionCount: 200, state: 'working' });
    expect(new WorkItemsRepo(db).sessionsOf(CTX, big.id)).toContain(oldest);
    expect(JSON.stringify(big.evidence).length).toBeLessThanOrEqual(8192);
    expect(big.evidence.length).toBeGreaterThan(50);
    expect(big.evidence.map((entry) => entry.sessionId)).toContain(uidOf(200));
    expect(big.evidence.map((entry) => entry.sessionId)).not.toContain(uidOf(1));
    expect(refreshWorkItemBoard(db, CTX, settings())).toEqual({ written: 0, removed: 0 });
  });
});

describe('createWorkItemBoardRefresher', () => {
  function refresher(db: InstanceDb, clock: FakeClock) {
    const seen = { jobs: 0, warnings: [] as string[], errors: [] as string[] };
    const board = createWorkItemBoardRefresher({
      db,
      scope: CTX,
      clock,
      writer: {
        runExclusive: <T>(fn: () => T): Promise<T> =>
          Promise.resolve().then(() => {
            seen.jobs += 1;
            return fn();
          }),
      },
      settings: settings(),
      logger: { warn: (msg) => void seen.warnings.push(msg) },
      errors: { push: (entry) => void seen.errors.push(entry.code) },
    });
    return { board, seen };
  }

  function commit(db: InstanceDb, kind: 'session' | 'attempt' | 'health'): void {
    withWriteTx(db, CTX, (tx) => tx.changes.reserve(kind, 'upsert', { entityId: null, sessionUid: null }));
  }

  async function elapse(clock: FakeClock, ms: number): Promise<void> {
    clock.advance(ms);
    await vi.advanceTimersByTimeAsync(ms);
  }

  it('derives once after its start, so that a stored board follows a changed configuration', async () => {
    const clock = new FakeClock(T0);
    const db = database(clock);
    addSession(db, 1, { label: 'alpha' });
    const { board, seen } = refresher(db, clock);
    board.start();
    await board.flush();
    expect(seen.jobs).toBe(1);
    expect(items(db)).toHaveLength(1);
    await board.flush();
    expect(seen.jobs).toBe(1);
    board.stop();
  });

  it('derives a change of a session or of the attempts once per interval, and nothing for other changes', async () => {
    vi.useFakeTimers();
    const clock = new FakeClock(T0);
    const db = database(clock);
    const { board, seen } = refresher(db, clock);
    board.start();
    await board.flush();

    commit(db, 'health');
    await elapse(clock, 2 * BOARD_REFRESH_INTERVAL_MS);
    expect(seen.jobs).toBe(1);

    const a = addSession(db, 1, { label: 'alpha' });
    commit(db, 'session');
    await elapse(clock, 0);
    expect(seen.jobs).toBe(2);
    expect(items(db)).toHaveLength(1);

    // inside the interval: two commits become one job, at its end; the board's own change does not count
    setSession(db, a, 'state', 'completed');
    commit(db, 'session');
    commit(db, 'attempt');
    await elapse(clock, BOARD_REFRESH_INTERVAL_MS - 1);
    expect(seen.jobs).toBe(2);
    await elapse(clock, 1);
    expect(seen.jobs).toBe(3);
    expect(itemOf(db, 'label:alpha').state).toBe('completed');
    await elapse(clock, 3 * BOARD_REFRESH_INTERVAL_MS);
    expect(seen.jobs).toBe(3);

    board.stop();
    commit(db, 'session');
    await elapse(clock, 2 * BOARD_REFRESH_INTERVAL_MS);
    await board.flush();
    expect(seen.jobs).toBe(3);
  });

  it('reports a derivation that fails by its code, never rejects, and tries again after the next change', async () => {
    const clock = new FakeClock(T0);
    const db = database(clock);
    addSession(db, 1, { label: 'alpha' });
    db.driver.exec("CREATE TRIGGER refuse BEFORE INSERT ON work_items BEGIN SELECT RAISE(ABORT, 'no'); END");
    const { board, seen } = refresher(db, clock);
    board.start();
    await expect(board.flush()).resolves.toBeUndefined();
    expect(seen.warnings).toEqual(['work_items_refresh_failed']);
    expect(seen.errors).toEqual(['WORK_ITEMS_REFRESH_FAILED']);

    db.driver.exec('DROP TRIGGER refuse');
    commit(db, 'session');
    await board.flush();
    expect(items(db)).toHaveLength(1);
    board.stop();
  });
});
