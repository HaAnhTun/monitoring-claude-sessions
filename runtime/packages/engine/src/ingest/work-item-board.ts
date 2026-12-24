// The stored task board (02 7.11; 03 3.5, 9.2): the inputs of the derivation are read, `deriveWorkItems` decides, and the
// difference to `work_items` / `work_item_sessions` is written in one transaction with a `work_item/upsert` change for every
// item that was made, changed or removed (a removed one is hydrated as null and the client reads the board again). A session
// whose link was added, removed or moved gets a `session/upsert` in the same transaction: `workItemIds` of its summary is
// read from the links, and its own frames went out before the board was derived.
//
// The refresher runs it inside ingestion: every committed change of a session or of the attempts (the ingest writer, the
// sweeper, the importer, the attempts tick, retention) marks the board stale, and one job on the writer derives it again
// between two transactions, at most once per `BOARD_REFRESH_INTERVAL_MS`; the board's own commit does not mark it stale.
// `board.items` of the configuration is read at start, so the first refresh of a start applies a changed declaration.
import { createHash } from 'node:crypto';

import type { BoardItem, Clock } from '@mcs/shared';

import type { InstanceDb, RepoContext } from '../db/open.ts';
import { SessionsRepo } from '../db/repos/sessions.ts';
import { WorkItemsRepo, type NewWorkItem, type WorkItemEvidence, type WorkItemRow } from '../db/repos/work-items.ts';
import { onCommitted, withWriteTx } from '../db/write.ts';
import { deriveWorkItems, type DerivedWorkItem, type WorkItemSession } from '../lifecycle/work-items.ts';
import type { Logger } from '../log/logger.ts';
import { clipCodePoints } from '../platform/fsx.ts';
import type { ErrorRing } from '../runtime/error-ring.ts';
import { IngestWriterClosedError } from './errors.ts';
import type { IngestWriterHandle } from './writer.ts';

export interface BoardSettings {
  /** `board.items` of `runtime.json`. */
  readonly declared: readonly BoardItem[];
  /** `attempts.label_prefix`, or `''`. */
  readonly labelPrefix: string;
}

export const BOARD_REFRESH_INTERVAL_MS = 1000;

/** The bounds of the `work_items` columns (migration 0001). */
const MAX_KEY_CP = 200;
const MIN_KEY_CP = 3;
const MAX_TITLE_CP = 200;
const MAX_EVIDENCE_CHARS = 8192;
const KEY_HASH_CHARS = 16;
const MAX_TIMER_MS = 2 ** 31 - 1;

/** A key that fits the column and stays different for different inputs; a short declared key gets a prefix. */
function storedKey(key: string): string {
  // code points, which is what SQLite counts for the CHECK of the column
  const length = Array.from(key).length;
  if (length < MIN_KEY_CP) return `declared:${key}`;
  if (length <= MAX_KEY_CP) return key;
  const hash = createHash('sha256').update(key).digest('hex').slice(0, KEY_HASH_CHARS);
  return `${clipCodePoints(key, MAX_KEY_CP - KEY_HASH_CHARS - 1)}~${hash}`;
}

/** Two items of one run never share a key (a declared key may spell a generated one): the later one is numbered. */
function uniqueKey(key: string, used: Set<string>): string {
  let candidate = storedKey(key);
  for (let n = 2; used.has(candidate); n += 1) candidate = storedKey(`${key}#${String(n)}`);
  used.add(candidate);
  return candidate;
}

/**
 * The evidence that fits the column: all of it, else that of the members that were active last. The board state itself is
 * decided over every member, and `session_count` says how many there are.
 */
function storedEvidence(
  evidence: DerivedWorkItem['evidence'],
  activity: ReadonlyMap<string, number | null>,
): WorkItemEvidence[] {
  if (JSON.stringify(evidence).length <= MAX_EVIDENCE_CHARS) return [...evidence];
  const newestFirst = [...evidence].sort((a, b) => (activity.get(b.sessionId) ?? 0) - (activity.get(a.sessionId) ?? 0));
  const kept = new Set<string>();
  let size = 1; // the opening bracket; every entry brings one separator or the closing bracket
  for (const entry of newestFirst) {
    size += JSON.stringify(entry).length + 1;
    if (size > MAX_EVIDENCE_CHARS) break;
    kept.add(entry.sessionId);
  }
  return evidence.filter((entry) => kept.has(entry.sessionId));
}

function sameMembers(stored: ReadonlySet<number> | undefined, wanted: readonly number[]): boolean {
  return (stored?.size ?? 0) === wanted.length && wanted.every((id) => stored?.has(id) === true);
}

function sameItem(stored: WorkItemRow, wanted: NewWorkItem): boolean {
  return (
    stored.kind === wanted.kind &&
    stored.title === wanted.title &&
    stored.state === wanted.state &&
    stored.rule === wanted.rule &&
    stored.boardReason === wanted.boardReason &&
    stored.stateSince === wanted.stateSince &&
    stored.lastActivityAt === wanted.lastActivityAt &&
    JSON.stringify(stored.evidence) === JSON.stringify(wanted.evidence)
  );
}

/** The item of every linked session (a session has at most one). */
function itemBySession(links: ReadonlyMap<number, ReadonlySet<number>>): Map<number, number> {
  const items = new Map<number, number>();
  for (const [itemId, members] of links) for (const sessionId of members) items.set(sessionId, itemId);
  return items;
}

interface Planned {
  readonly item: NewWorkItem;
  readonly members: readonly number[];
  readonly stored: WorkItemRow | undefined;
}

/**
 * Derives the board from the database and writes what differs. Nothing is written (and no transaction is opened) when the
 * stored board is already right.
 */
export function refreshWorkItemBoard(
  db: InstanceDb,
  scope: RepoContext,
  settings: BoardSettings,
): { written: number; removed: number } {
  const repo = new WorkItemsRepo(db);
  const attempts = repo.boardAttempts(scope);
  const named = new Set(settings.declared.flatMap((item) => item.match.sessionIds ?? []));
  for (const attempt of attempts) if (attempt.sessionId !== null) named.add(attempt.sessionId);

  const rowIds = new Map<string, number>();
  const activity = new Map<string, number | null>();
  const sessions = repo.boardSessions(scope, [...named]).map((row): WorkItemSession => {
    rowIds.set(row.sessionId, row.rowId);
    activity.set(row.sessionId, row.lastActivityAt);
    return {
      sessionId: row.sessionId,
      // a session without a label yet groups with nothing
      label: row.label === '' ? null : row.label,
      matched: row.matched,
      ruleIndex: row.ruleIndex,
      state: row.state,
      ruleId: row.ruleId,
      startedAt: row.startedAt,
      lastActivityAt: row.lastActivityAt,
    };
  });
  const derived = deriveWorkItems({
    sessions,
    attempts,
    declared: settings.declared,
    labelPrefix: settings.labelPrefix,
  });

  const stored = new Map(repo.list(scope).map((row) => [row.itemKey, row]));
  const links = repo.links(scope);
  const used = new Set<string>();
  const now = db.clock.now();
  const changed: Planned[] = [];
  for (const item of derived) {
    const key = uniqueKey(item.key, used);
    const known = stored.get(key);
    const members = item.sessionIds.flatMap((uid) => rowIds.get(uid) ?? []);
    const wanted: NewWorkItem = {
      itemKey: key,
      kind: item.source === 'attempts' ? 'attempt' : item.source,
      // an attempt without a part and without a label prefix has no name of its own
      title: clipCodePoints(item.title, MAX_TITLE_CP) || '(no part)',
      state: item.state,
      rule: item.rule,
      // the order row of the board state table (02 7.11)
      boardReason: String(item.boardRule),
      evidence: storedEvidence(item.evidence, activity),
      // an item with no member and no attempt row keeps the time it was first derived
      stateSince: item.since ?? known?.stateSince ?? now,
      lastActivityAt: item.lastActivityAt,
    };
    if (
      known === undefined ||
      !sameItem(known, wanted) ||
      known.sessionCount !== members.length ||
      !sameMembers(links.get(known.id), members)
    ) {
      changed.push({ item: wanted, members, stored: known });
    }
  }
  const obsolete = [...stored.values()].filter((row) => !used.has(row.itemKey));
  if (changed.length === 0 && obsolete.length === 0) return { written: 0, removed: 0 };

  withWriteTx(db, scope, (tx) => {
    // first, so that the sessions of a removed item are free to be linked again
    for (const row of obsolete) {
      repo.delete(scope, tx, row.id);
      tx.changes.reserve('work_item', 'upsert', { entityId: row.id, sessionUid: null });
    }
    for (const { item, members, stored: known } of changed) {
      // the change row names the item id, so a new item is inserted before its seq is reserved and stamped
      const id = known?.id ?? repo.upsert(scope, tx, item, null).id;
      const seq = tx.changes.reserve('work_item', 'upsert', { entityId: id, sessionUid: null });
      repo.upsert(scope, tx, item, seq);
      repo.setSessions(scope, tx, id, members, tx.now);
    }
    const before = itemBySession(links);
    const after = itemBySession(repo.links(scope));
    const sessionRows = new SessionsRepo(db);
    for (const sessionId of new Set([...before.keys(), ...after.keys()])) {
      if (before.get(sessionId) !== after.get(sessionId)) sessionRows.announce(scope, tx, sessionId);
    }
  });
  return { written: changed.length, removed: obsolete.length };
}

export interface WorkItemBoardRefresher {
  /** Listens to commits and marks the board stale once: the stored one may be from another configuration. */
  start(): void;
  /** Derives a stale board now and resolves when it is written; resolves at once when it is up to date. Never rejects. */
  flush(): Promise<void>;
  /** Stops listening and clears the timer; a stale board is derived again at the next start. */
  stop(): void;
}

export interface WorkItemBoardRefresherDeps {
  readonly db: InstanceDb;
  readonly scope: RepoContext;
  readonly clock: Clock;
  /** The one writer: the derivation runs between two of its transactions. */
  readonly writer: Pick<IngestWriterHandle, 'runExclusive'>;
  readonly settings: BoardSettings;
  readonly logger: Pick<Logger, 'warn'>;
  readonly errors: Pick<ErrorRing, 'push'>;
  readonly intervalMs?: number;
}

/** What a log line or the error ring may say about a failure: its code or its name, never its message. */
function failureCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string')
    return error.code;
  return error instanceof Error ? error.name : 'unknown';
}

export function createWorkItemBoardRefresher(deps: WorkItemBoardRefresherDeps): WorkItemBoardRefresher {
  const { db, scope, clock, writer, settings, logger, errors } = deps;
  const intervalMs = Math.min(deps.intervalMs ?? BOARD_REFRESH_INTERVAL_MS, MAX_TIMER_MS);

  let unsubscribe: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let stale = false;
  let deriving = false;
  let seenSeq = 0;
  let lastRunAt = Number.NEGATIVE_INFINITY;

  function clearTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function arm(): void {
    if (timer !== null || unsubscribe === null) return;
    const wait = Math.min(Math.max(0, lastRunAt + intervalMs - clock.now()), intervalMs);
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, wait);
    timer.unref();
  }

  /** A listener of `onCommitted`: it only looks and arms the timer, the derivation writes and must not run inside it. */
  function noteCommit(headSeq: number): void {
    // the board's own transaction announces sessions too, which is no news to the board
    if (!stale && !deriving) {
      stale =
        db.driver
          .prepare("SELECT 1 FROM changes WHERE seq > :since AND kind IN ('session', 'attempt') LIMIT 1")
          .get({ since: seenSeq }) !== undefined;
    }
    seenSeq = headSeq;
    if (stale) arm();
  }

  function derive(): void {
    stale = false;
    lastRunAt = clock.now();
    deriving = true;
    try {
      refreshWorkItemBoard(db, scope, settings);
    } finally {
      deriving = false;
    }
  }

  function flush(): Promise<void> {
    if (running !== null) return running.then(flush);
    if (!stale || unsubscribe === null) return Promise.resolve();
    clearTimer();
    running = writer
      .runExclusive(derive)
      .catch((error: unknown) => {
        // not retried on its own: the next change of a session marks the board stale again
        stale = false;
        if (error instanceof IngestWriterClosedError) return;
        const code = failureCode(error);
        logger.warn('work_items_refresh_failed', { code });
        errors.push({
          source: 'ingest',
          code: 'WORK_ITEMS_REFRESH_FAILED',
          where: 'ingest.work-items',
          message: `the task board could not be derived (${code})`,
        });
      })
      .finally(() => {
        running = null;
      });
    return running;
  }

  return {
    start() {
      if (unsubscribe !== null) return;
      seenSeq = db.headSeq();
      unsubscribe = onCommitted(db, noteCommit);
      stale = true;
      arm();
    },
    flush,
    stop() {
      unsubscribe?.();
      unsubscribe = null;
      clearTimer();
      stale = false;
    },
  };
}
