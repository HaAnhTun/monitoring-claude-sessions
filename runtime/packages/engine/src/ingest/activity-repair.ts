// The repair of the activity times of an older database (CAW-152). Earlier versions could store the clock of the ingest, or a
// time that left the subagents out, in `sessions.last_activity_at` and in the times of the agent rows, and a session that
// nothing derives again (no new record, no check due) keeps it. One pass at ingest start derives the columns again from the
// stored facts and events by the rule of the writer (`activity-times.ts`), a batch of sessions per transaction, each row that
// changes announced so a client that holds it reads the new one. The pass is recorded in `meta` when it is complete and is not
// repeated: every row written since is derived by the writer. No migration: the columns exist.
import { setImmediate as yieldToLoop } from 'node:timers/promises';

import { createChangeSink, type ChangeSink } from '../db/change-sink.ts';
import type { InstanceDb, RepoContext } from '../db/open.ts';
import { AgentsRepo } from '../db/repos/agents.ts';
import { EventsRepo } from '../db/repos/events.ts';
import { MetaRepo } from '../db/repos/meta.ts';
import { SessionsRepo, type SessionActivityRow } from '../db/repos/sessions.ts';
import { withWriteTx, type WriteTx } from '../db/write.ts';
import { emptyAgentFacts, emptySessionFacts, parseAgentFacts, parseSessionFacts } from '../lifecycle/facts.ts';
import type { AgentFacts } from '../lifecycle/facts.ts';
import { agentTimes, sessionLastActivity, type EventSpan } from './activity-times.ts';

/** The `meta` key that says the pass is done; the value is the number of the rule it applied. */
export const ACTIVITY_REPAIR_KEY = 'activity_times_repaired';
const RULE = '1';

/** Sessions per transaction: each one reads its events, so the batch is smaller than that of the project backfill. */
export const REPAIR_BATCH = 100;

export interface ActivityRepairOptions {
  /** Sessions per transaction (default 100). */
  readonly batchSize?: number;
}

export interface ActivityRepairResult {
  readonly scanned: number;
  /** Sessions whose last activity changed. */
  readonly sessions: number;
  /** Agent rows that changed, the main agents included. */
  readonly agents: number;
}

/** The stored facts; a damaged or empty column counts as no facts, as for the writer. */
function factsOf<T>(json: string | undefined, parse: (value: unknown) => T | null): T | null {
  try {
    return json === undefined ? null : parse(JSON.parse(json));
  } catch {
    return null;
  }
}

/** Repairs the rows of one database. Safe to call at every start. The loop yields to the event loop between transactions. */
export async function repairActivityTimes(
  db: InstanceDb,
  scope: RepoContext,
  options: ActivityRepairOptions = {},
): Promise<ActivityRepairResult> {
  const batchSize = options.batchSize ?? REPAIR_BATCH;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError('the repair batch is a positive whole number of sessions');
  }
  const meta = new MetaRepo(db);
  if (meta.get(scope, ACTIVITY_REPAIR_KEY) === RULE) return { scanned: 0, sessions: 0, agents: 0 };
  const sessions = new SessionsRepo(db);
  const agents = new AgentsRepo(db);
  const events = new EventsRepo(db);

  /** Puts one session and its agents right; answers how many rows of each changed. */
  function repair(tx: WriteTx, sink: ChangeSink, row: SessionActivityRow): { session: number; agents: number } {
    const spans = new Map<number | null, EventSpan>();
    let newestEventAt: number | null = null;
    for (const { agentId, oldest, newest } of events.activitySpans(scope, row.id)) {
      spans.set(agentId, { oldest, newest });
      newestEventAt = Math.max(newestEventAt ?? newest, newest);
    }
    let changed = 0;
    const update = (id: number, patch: Parameters<AgentsRepo['update']>[3]): void => {
      agents.update(scope, tx, id, patch, sink.record('agent', `${String(id)}:${row.sessionUid}`, 'update'));
      changed += 1;
    };
    const facts: AgentFacts[] = [];
    const rows = agents.listBySession(scope, row.id);
    for (const agent of rows) {
      if (agent.kind === 'main') continue;
      const own = factsOf(agents.readView(scope, agent.id)?.factsJson, parseAgentFacts) ?? emptyAgentFacts();
      facts.push(own);
      const wanted = agentTimes(own, spans.get(agent.id), agent);
      if (
        wanted.startedAt !== agent.startedAt ||
        wanted.lastActivityAt !== agent.lastActivityAt ||
        wanted.endedAt !== agent.endedAt
      ) {
        update(agent.id, wanted);
      }
    }
    const lastActivityAt = sessionLastActivity({
      session: factsOf(sessions.readView(scope, row.id)?.factsJson, parseSessionFacts) ?? emptySessionFacts(),
      agents: facts,
      newestEventAt,
      startedAt: row.startedAt,
      stored: row.lastActivityAt,
    });
    // the main agent shows the times of its session
    const main = rows.find((agent) => agent.kind === 'main');
    if (main !== undefined && main.lastActivityAt !== lastActivityAt) update(main.id, { lastActivityAt });
    if (lastActivityAt === row.lastActivityAt) return { session: 0, agents: changed };
    const seq = sink.record('session', `${String(row.id)}:${row.sessionUid}`, 'update');
    sessions.update(scope, tx, row.id, { lastActivityAt }, seq);
    return { session: 1, agents: changed };
  }

  const total = { scanned: 0, sessions: 0, agents: 0 };
  let afterId = 0;
  for (;;) {
    const size = withWriteTx(db, scope, (tx) => {
      const batch = sessions.activityRows(scope, afterId, batchSize);
      const sink = createChangeSink(tx);
      for (const row of batch) {
        const done = repair(tx, sink, row);
        total.scanned += 1;
        total.sessions += done.session;
        total.agents += done.agents;
        afterId = row.id;
      }
      if (batch.length < batchSize) meta.set(scope, tx, ACTIVITY_REPAIR_KEY, RULE);
      return batch.length;
    });
    if (size < batchSize) return total;
    await yieldToLoop();
  }
}
