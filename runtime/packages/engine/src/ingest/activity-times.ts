// The times of a session row and of an agent row (02 7.3; CAW-147, CAW-152), for the ingest writer and for the repair of the
// rows that earlier versions stored. They are columns, not facts, and they are derived from evidence: the facts of the
// lifecycle and the stored record and hook events. The time a row was created with is only a stand-in while there is no
// evidence: the first thing seen of a session or an agent may carry no time of its own (the meta file of a subagent), and then
// that time is the clock of the ingest. A note of the monitor, the mtime of a file and the time of a poll or of the ingest are
// bookkeeping and never count.
import type { AgentFacts, SessionFacts } from '../lifecycle/facts.ts';

/** The times of the oldest and of the newest record or hook event of one owner. */
export interface EventSpan {
  readonly oldest: number;
  readonly newest: number;
}

/** `span` widened to hold `at`. */
export function widenSpan(span: EventSpan | undefined, at: number): EventSpan {
  if (span === undefined) return { oldest: at, newest: at };
  return { oldest: Math.min(span.oldest, at), newest: Math.max(span.newest, at) };
}

/**
 * What the records and hooks of a non-main agent say about its times: its stored or just-read events and the stamps of its own
 * facts. The link and the notification of the parent are records of the parent and are left out. `undefined` when there is
 * nothing.
 */
export function agentEvidence(facts: AgentFacts, events: EventSpan | undefined): EventSpan | undefined {
  let span = events;
  for (const stamp of [
    facts.started,
    facts.stopped,
    facts.final,
    facts.lastActivity,
    facts.lastTurnEnd?.stamp,
    facts.lastPrompt,
    facts.lastApiError,
    facts.lastAssistantOk,
  ]) {
    if (stamp !== null && stamp !== undefined) span = widenSpan(span, stamp.at);
  }
  return span;
}

export interface StoredAgentTimes {
  readonly firstSeenAt: number;
  readonly startedAt: number;
  readonly lastActivityAt: number;
  readonly endedAt: number | null;
}

export interface AgentTimes {
  readonly startedAt: number;
  readonly lastActivityAt: number;
  readonly endedAt: number | null;
}

/**
 * The times a non-main agent row should hold. The start only moves earlier, except that the stand-in of the creation (the
 * start equals `first_seen_at`, the clock of the ingest) gives way to any evidence. The last activity is the newest evidence
 * and never below the start; without evidence the row keeps what it has.
 */
export function agentTimes(facts: AgentFacts, events: EventSpan | undefined, stored: StoredAgentTimes): AgentTimes {
  const evidence = agentEvidence(facts, events);
  let startedAt = stored.startedAt;
  if (evidence !== undefined) {
    startedAt = stored.startedAt === stored.firstSeenAt ? evidence.oldest : Math.min(stored.startedAt, evidence.oldest);
  }
  return {
    startedAt,
    lastActivityAt: Math.max(startedAt, evidence?.newest ?? stored.lastActivityAt),
    endedAt: facts.stopped === null ? stored.endedAt : Math.max(startedAt, facts.stopped.at),
  };
}

export interface SessionActivity {
  readonly session: SessionFacts;
  /** The facts of every non-main agent of the session. */
  readonly agents: Iterable<AgentFacts>;
  /** The newest stored record or hook event of the session, of any of its agents. */
  readonly newestEventAt: number | null;
  readonly startedAt: number;
  /** What the row holds: it stays when there is no evidence at all. */
  readonly stored: number;
}

/**
 * `sessions.last_activity_at` (CAW-147, UI review R-36): the newest of the activity of the main agent, the hook events of the
 * session, the activity of every agent of the session (a subagent or a workflow agent that still writes after the last record
 * of its parent) and the newest record or hook event stored for the session (a record that closes a turn is no activity fact,
 * but a timeline that shows it after the "last activity" contradicts itself). So no stored record or hook event of a session is
 * later than its last activity, in whatever order its files arrive. It never falls below the start of the session.
 */
export function sessionLastActivity(input: SessionActivity): number {
  let newest = Number.NEGATIVE_INFINITY;
  const note = (at: number | null | undefined): void => {
    if (at !== null && at !== undefined && at > newest) newest = at;
  };
  note(input.session.lastActivity?.at);
  note(input.session.lastHookAt);
  note(input.newestEventAt);
  for (const agent of input.agents) note(agent.lastActivity?.at);
  return Math.max(input.startedAt, Number.isFinite(newest) ? newest : input.stored);
}
