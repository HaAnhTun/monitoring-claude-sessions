# Data model (4.0)

This document explains what one instance stores, how the state of a session is derived from it and how tokens are counted.

Applies to: 4.x

Read next: [architecture.md](architecture.md), [hooks.md](hooks.md), [api.md](api.md)

## The database

Each instance has one SQLite file, `<workspace>/data/monitor.db`, opened with Node's `node:sqlite` in WAL mode
(`runtime/packages/engine/src/db/driver.ts`, `open.ts`). The schema is
`runtime/packages/engine/migrations/0001_initial.sql`; the runner adds `schema_migrations` itself (`db/migrations.ts`).

| Persisted fact                       | Value                                                                                                                                                                         |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PRAGMA application_id`              | `1296253747` = `0x4D434333`, which spells `MCC3` (`shared/src/db-constants.ts`)                                                                                               |
| Checksum of migration `0001_initial` | starts `46f37fde62d11692` (the full value is pinned in `runtime/packages/engine/src/db/migrations.test.ts`): sha256 of the file after removing a BOM and turning CRLF into LF |
| Identity of the file                 | `meta.instance_id` equals the `instanceId` of the instance; another database is refused ([instance-isolation.md](instance-isolation.md))                                      |

Migrations are forward only, one transaction per file, with a backup of a database that already has tables (ADR 0021). The
database holds metadata only: ids, times, states, counts, labels, short redacted summaries and positions in files. Prompt, reply,
thinking and tool bodies are never stored (ADR 0016, 0022).

Conventions of the tables (header of the migration): `STRICT` tables, times are integer epoch milliseconds UTC, booleans are 0 or
1, provider ids are kept verbatim, hard foreign keys point only at owners (projects, sessions, work items) and every other
reference is a soft integer id that the repositories check.

## Tables

| Table                    | Holds                                                     | Key                                                    |
| ------------------------ | --------------------------------------------------------- | ------------------------------------------------------ |
| `meta`                   | instance id and other identity values                     | `key`                                                  |
| `schema_migrations`      | applied migrations with checksum and runtime version      | `version`                                              |
| `projects`               | one row per project folder of the Claude home             | `id`; unique `project_key` (lower case)                |
| `sessions`               | label, state view, facts, counters, token rollup          | `id`; unique `session_uid`                             |
| `agents`                 | the main agent, subagents, workflow agents, teammates     | `id`; unique `(session_id, agent_uid)`                 |
| `workflow_runs`          | workflow runs and their view                              | `id`; unique `(session_id, run_uid)`                   |
| `turns`                  | prompt to turn end                                        | `id`; unique `(session_id, prompt_id)`                 |
| `events`                 | the one timeline, from hooks, transcripts and the monitor | `id`; unique `event_uid`, `natural_key`, `record_uuid` |
| `entry_occurrences`      | later copies of a transcript record (resumed sessions)    | `(file_id, byte_offset)`                               |
| `tool_calls`             | one row per tool use, open or ended                       | `id`; unique `tool_use_id`                             |
| `transcript_files`       | files read, their identity and import cursors             | `id`; unique `path_key`                                |
| `transcript_checkpoints` | sparse entry index of a file, for windows and search      | `(file_id, entry_index)`                               |
| `usage_files`            | token values per file and message                         | `(file_id, message_key)`                               |
| `usage`                  | the instance value of each message, with its owner        | `id`; unique `message_key`                             |
| `cost_states`            | cost that Claude Code itself reported, per file           | `file_id`                                              |
| `state_transitions`      | history of state changes of sessions and agents           | `id`                                                   |
| `reconciliations`        | gaps and corrections the monitor noticed                  | `id`; unique `(scope_key, kind, detail_hash)`          |
| `external_observations`  | latest registry, job, pid and attempt observation         | `(session_id, source)`                                 |
| `attempt_sources`        | the configured chain log and its read offset              | `id`; unique `path_key`                                |
| `attempt_runs`           | one row per START line of the chain log                   | `id`; unique `(source_id, generation, start_offset)`   |
| `work_items`             | the task board, derived                                   | `id`; unique `item_key`                                |
| `work_item_sessions`     | which session belongs to which item (at most one)         | `(work_item_id, session_id)`; unique `session_id`      |
| `alerts`                 | open and resolved alerts                                  | `id`; one open row per `(rule_id, scope_key)`          |
| `alert_state`            | condition and cooldown of each rule and scope             | `(rule_id, scope_key)`                                 |
| `changes`                | the change log that the stream replays                    | `seq`                                                  |
| `spool_cursors`          | how far each hook spool segment was read                  | `segment`                                              |
| `hook_probes`            | probes of `hooks verify` that were committed              | `probe_session_id`                                     |
| `ingest_health`          | the last ingestion health report                          | one row                                                |
| `ingest_errors`          | one row per ingest error, without content                 | `id`                                                   |

## Ids and deduplication

| Id              | Form                                                                                    | Source                                |
| --------------- | --------------------------------------------------------------------------------------- | ------------------------------------- |
| session id      | the UUID of Claude Code (`sessions.session_uid`), called `id` or `sessionId` in the API | transcript file name and hook payload |
| agent id        | `main`, or the provider agent id                                                        | `agents.agent_uid`                    |
| workflow run id | `wf_...`                                                                                | `workflow_runs.run_uid`               |
| tool use id     | provider id                                                                             | `tool_calls.tool_use_id`              |
| message key     | `message.id`, else `uuid:<record uuid>`, else `line:<file id>:<byte offset>`            | `engine/src/tokens/accumulate.ts`     |
| event id        | integer row id                                                                          | `events.id`                           |
| change sequence | integer, only grows                                                                     | `changes.seq`                         |
| epoch           | 8 hex characters, new at every open of the database                                     | `engine/src/db/open.ts`               |
| instance id     | UUID v4                                                                                 | `instance.json`                       |

In the database times are epoch milliseconds; the API writes ISO-8601 UTC with milliseconds and `Z` (`shared/src/api/time.ts`).

Delivery is at least once, so every write is idempotent (`engine/src/ingest/dedupe.ts`):

| Rule                           | Catches                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------- |
| D-1 `event_uid`                | a spool line read twice                                                                     |
| D-2 `natural_key`              | the same hook registered twice; a hook row and a transcript row of one event become one row |
| D-3 content window (2 seconds) | a duplicate registration of an event that has no id                                         |
| D-4 `record_uuid`              | a transcript record read twice or copied into a resumed session                             |

## The ten states

`LIFECYCLE_STATES` (`shared/src/api/entities.ts`) are `running`, `working`, `waiting_input`, `waiting_tool`, `waiting_agent`,
`turn_ended`, `completed`, `failed`, `stale` and `unknown`. A session, a subagent and a workflow run each carry:

| Part        | Values                                                            | Meaning                                                                                   |
| ----------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| state       | the ten above                                                     |                                                                                           |
| basis       | `observed`, `inferred`                                            | whether something recorded it, or the monitor concluded it from silence or a missing fact |
| confidence  | `high`, `medium`, `low`                                           |                                                                                           |
| rule        | `S-n`, `A-n`, `W-n`                                               | the rule that decided                                                                     |
| evidence    | items `source:fact` with a time and a text                        | the facts the rule used; the text is rendered when it is read, at most 120 code points    |
| presence    | `open`, `ended`, `unknown`                                        | whether the session is still there                                                        |
| waitReason  | `user`, `permission`, `elicitation`, `agent_input`, `idle_prompt` | only for `waiting_input`                                                                  |
| staleKind   | `silent`, `abandoned`, `process_gone`, `parent_ended`             | only for `stale`                                                                          |
| turnOutcome | `ok`, `error`, `interrupted`                                      | only for a turn end                                                                       |

Every state assessment also carries `legacyState`, the five-state word of the earlier monitor (`LEGACY_STATES`,
`shared/src/api/entities.ts`). `toLegacy` (`engine/src/lifecycle/legacy.ts`) maps the state to it, and
`caw status --task <slug>` counts sessions by it.

| state                                                 | legacyState |
| ----------------------------------------------------- | ----------- |
| `running`, `working`, `waiting_tool`, `waiting_agent` | `RUNNING`   |
| `waiting_input`, `turn_ended`                         | `IDLE`      |
| `completed`                                           | `COMPLETED` |
| `failed`                                              | `FAILED`    |
| `stale`, `unknown`                                    | `UNKNOWN`   |

A state is not a stored state machine: it is a pure function of the **facts** (registers that merge in any order, ADR 0018), the
related rows, the time and the thresholds. The first matching rule wins (`engine/src/lifecycle/`). A new fact or a passed
deadline derives it again: the writer does so after events, the sweeper every `lifecycle.sweepIntervalMs` (5 s) for rows whose
`next_check_at` passed. When the state changes, a row is added to `state_transitions`.

### Session rules (`derive-session.ts`)

| Rule       | When                                                                                  | State                              |
| ---------- | ------------------------------------------------------------------------------------- | ---------------------------------- |
| S-1        | an attempt row of the chain log ended                                                 | `completed`, `failed` or `unknown` |
| S-2        | no hook and no transcript record is known                                             | `unknown`                          |
| S-3a       | `SessionEnd`, and the last turn failed or an API error was never recovered            | `failed`                           |
| S-3b       | `SessionEnd` otherwise                                                                | `completed`                        |
| S-4a, S-4b | the daemon job says `done`, or `failed`, `error`, `killed`, `cancelled`               | `completed`, `failed`              |
| S-5        | the Claude process is gone without `SessionEnd`, after 30 s of quiet                  | `stale` (`process_gone`)           |
| S-6a       | an unanswered permission request                                                      | `waiting_input` (`permission`)     |
| S-6b       | the registry says `waiting`                                                           | `waiting_input`                    |
| S-6c       | a blocking notification after the last turn end                                       | `waiting_input`                    |
| S-7a       | in a turn, the oldest open tool is an `Agent` or `Task` call that is not asynchronous | `waiting_agent`                    |
| S-7b       | in a turn, the oldest open tool is younger than `activeSeconds` (120)                 | `working`                          |
| S-7c       | ... younger than `pendingToolGraceSeconds` (900)                                      | `waiting_tool`                     |
| S-7d       | ... older than that                                                                   | `unknown`                          |
| S-7e       | in a turn, no open tool, quiet less than `staleAfterSeconds` (1800)                   | `working`                          |
| S-7f       | in a turn, quiet longer                                                               | `stale` (`silent`)                 |
| S-8a       | turn ended, subagents, workflows or background work still active                      | `waiting_agent`                    |
| S-8b       | turn ended, the registry says `idle`                                                  | `waiting_input` (`user`)           |
| S-8c       | turn ended, then an `idle_prompt` notification                                        | `waiting_input` (`idle_prompt`)    |
| S-8d       | turn ended, quiet for `abandonedAfterSeconds` (86400), no live process                | `stale` (`abandoned`)              |
| S-8e       | turn ended otherwise                                                                  | `turn_ended`                       |
| S-8f       | `SessionStart` seen, no prompt yet                                                    | `waiting_input` (`user`)           |
| S-9a       | no turn structure, the registry says `busy`                                           | `running`                          |
| S-9b       | no turn structure, the transcript was written within `activeSeconds`                  | `running`                          |
| S-9c       | no turn structure, an active subagent or workflow                                     | `waiting_agent`                    |
| S-10       | nothing else fits                                                                     | `unknown`                          |

A daemon job fact that is older than later activity is ignored (ADR 0069). Activity after `SessionEnd` reopens the session and
records `activity_after_end`.

### Agent and workflow rules (`derive-agent.ts`, `derive-workflow.ts`)

| Rule          | When                                                                       | State                                  |
| ------------- | -------------------------------------------------------------------------- | -------------------------------------- |
| A-1, A-2      | the task notification of the agent says `completed`, or something else     | `completed`, `failed`                  |
| A-3           | the workflow journal says the agent failed                                 | `failed`                               |
| A-4           | a journal result, a final answer, `SubagentStop` or a completed spawn call | `completed`                            |
| A-5           | an open tool, by its age                                                   | `working`, `waiting_tool` or `unknown` |
| A-6           | written within `subagentActiveSeconds` (60), or an open episode            | `working`                              |
| A-7           | the parent session ended                                                   | `stale` (`parent_ended`)               |
| A-8           | the turn ended and the agent is quiet                                      | `completed` (inferred)                 |
| A-9, A-10     | quiet longer than `staleAfterSeconds`; nothing known                       | `stale`, `unknown`                     |
| W-1, W-2, W-3 | the run file says `completed`; a failure status; another status            | `completed`, `failed`, `unknown`       |
| W-4           | an agent of the run is busy or was written recently                        | `running`                              |
| W-5           | the parent session ended                                                   | `stale`                                |
| W-6, W-7      | evidence younger or older than `staleAfterSeconds`                         | `running`, `stale`                     |

A run without its status file is never `completed`: the file is written only for finished runs.

## Completion evidence

`explainCompletion` (`engine/src/lifecycle/completion.ts`; `GET /api/v3/completion`, `caw verify-completion`) answers whether a
run finished. The target is a session id, an exact label (the newest start wins) or an attempt part. The outcome is `completed`,
`failed` or `not_terminal`, and only **observed** evidence is terminal: an inferred state, a quiet session and a dead process are
never "finished".

## Token accounting

Only assistant records of transcripts carry tokens; hooks are never a source (`engine/src/tokens/`, ADR 0017).

| Step          | Rule                                                                                                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Key           | one value per message key, so a message written in several records counts once                                                                                                                                     |
| Within a file | each field is the maximum over the records of that key                                                                                                                                                             |
| Across files  | each field is the maximum over the files; the oldest file owns the message, so a copy in a resumed session is not counted twice                                                                                    |
| Missing       | a missing field is not zero: a sum carries the count of messages without a value                                                                                                                                   |
| Fields        | input, output, cache read, cache creation (with the 5 minute and 1 hour split), thinking, web search and web fetch requests                                                                                        |
| `<synthetic>` | the placeholder messages of Claude Code are counted as messages and left out of per-model rows                                                                                                                     |
| Lower bound   | a message with no `stop_reason` and no `iterations` is unfinalized: the output sum is then a lower bound (`lowerBound`). The same holds for the usage of a subagent whose transcript stops before the final record |
| Completeness  | `complete`, `partial` or `unavailable`, with the scanned share while the history is still being read                                                                                                               |

`usage` holds one row per message, and `sessions` and `agents` keep rollups that are written in the same transaction. A cost that
Claude Code reported stays separate (`cost_states`) and is never added to token sums. Estimated costs need configured prices
(`features.costEstimates` of `/api/v3/instance`).

## Attempts

When a task configures `chain_log` and `attempts`, each START line of that log becomes an `attempt_runs` row and each END line
closes it (`engine/src/panels/attempts/`, ADR 0059). The END line proves `COMPLETED`, `FAILED` or `UNKNOWN` (`state.ts`):
a failure word or an exit code other than `0` is `FAILED`. A run is matched to a session by the label `label_prefix + part` and a
first record from 15 s before to 600 s after its start (`match.ts`). An ended, matched run is the S-1 evidence of its session.

## The task board

`work_items` is derived, never typed in (`engine/src/lifecycle/work-items.ts`). A session belongs to at most one item, the first
that claims it: items declared in `board.items` (`W-DECL`), then one per attempt part (`W-ATT`), then one per label of matched
sessions (`W-LBL`). The six columns are `working`, `waiting`, `completed`, `failed`, `stale` and `unknown`.

## Derived and stored data

| Data                             | Stored                 | Rebuilt from                                                                                   |
| -------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------- |
| events, tool calls, turns, usage | rows                   | transcripts and spool (`caw db rebuild`, `caw db reimport`, `caw ingest replay`); limits below |
| facts (`facts_json`)             | JSON beside the entity | the records as they are imported; see below                                                    |
| state views and counters         | columns                | facts, rows and the clock                                                                      |
| work items                       | rows                   | sessions, attempts and configuration                                                           |
| transcript text, search results  | **not stored**         | read from the file on request                                                                  |
| token cost estimates             | **not stored**         | usage and the price configuration                                                              |

A damaged `facts_json` value, or one of another version, is refused and replaced by empty facts, which only later records
fill again (`rebuildModel` in `runtime/packages/engine/src/ingest/writer.ts`); nothing derives facts from the `events` table.
`caw db rebuild` is how to get them back from the source files.

That command is not lossless. It moves the database into a backup, and the next start imports only what still exists
(`runtime/packages/engine/src/ops/instance-upgrade.ts`): the transcripts inside `import.lookbackHours` (pinned and
hook-known sessions too) and the spool segments that are still retained. A sealed segment is deleted `spool.retainHours`
(24) after its hour ([hooks.md](hooks.md)), so hook events come back only while their segment exists; older ones remain only
in the db-rebuild backup, while that backup is kept.

## Retention

Two classes with different rules (`engine/src/maintenance/retention.ts`, ADR 0028).

| Class       | When                                                                                                        | Deletes                                                                                                                                                             | Keys (default)                                                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bookkeeping | automatic, in the server                                                                                    | the change log, ingest errors, resolved alerts and idle alert states, instance level reconciliations, hook probes older than 24 h, rows of retired transcript files | `retention.changesMaxAgeHours` (24), `changesMaxRows` (20000), `ingestErrorsMaxRows` (1000), `resolvedAlertsDays` (30), `instanceReconciliationsDays` (90) |
| Data        | only `caw cleanup --task <slug> --scope data --yes --confirm <slug>`, on a stopped instance, after a backup | old sessions and old timeline rows                                                                                                                                  | `retention.sessionsDays`, `eventsDays` (both unset) or `--older-than`                                                                                      |

Active and pinned sessions are never deleted, attempt runs are kept (detached from their session) and the file of a deleted
session stays as a `retired` row so that its history is not read again. Transcripts are never touched.

## Invariants

| Invariant                                                   | Proof                                                                                                                         |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Migration 0001 is frozen at its checksum                    | `runtime/packages/engine/src/db/migrations.test.ts`                                                                           |
| The same events in any order or twice give the same facts   | `runtime/packages/engine/src/lifecycle/properties.test.ts`                                                                    |
| A dead process or a silent session is never `completed`     | `runtime/packages/engine/src/lifecycle/derive-session.test.ts`                                                                |
| An inferred state is never terminal completion evidence     | `runtime/packages/engine/src/lifecycle/completion.test.ts`                                                                    |
| A message is counted once across files                      | `runtime/packages/engine/src/tokens/aggregate.test.ts`, T-ISO-09 in `runtime/tests/isolation/token-isolation.test.ts`         |
| No transcript text enters the database                      | `runtime/tests/security/privacy-canaries.test.ts`                                                                             |
| Retention keeps active and pinned sessions and attempt runs | `runtime/packages/engine/src/maintenance/retention.test.ts`, `runtime/packages/engine/test/maintenance-retention.int.test.ts` |

## Safe to change independently

- A new index, or a query that keeps its response schema.
- The wording of an evidence text (`engine/src/lifecycle/rules.ts`), apart from tests that quote it.
- A retention default, with its row in `docs/configuration.md`.

## Change together

- A new table or column: a new migration file, the repository in `engine/src/db/repos/` and this table list.
- A new or changed rule: the derive file, `ATTENTION_RULES` in `shared/src/attention.ts`, the next-check deadlines
  (`next-check.ts`) and the tables above.
- A new state: `LIFECYCLE_STATES`, the `CHECK` lists of the migration, the display table of the web
  (`web/src/lib/lifecycle-display.ts`), both message catalogues and [ui-guide.md](ui-guide.md).
