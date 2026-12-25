# Hooks (4.0)

This document explains the optional Claude Code hooks: how they are installed, what an event keeps, where it goes and what
happens when something fails.

Applies to: 4.x

Read next: [architecture.md](architecture.md), [data-model.md](data-model.md), [instance-isolation.md](instance-isolation.md),
[security.md](security.md)

Hooks are **opt-in**. The plugin and the skill folder register none (ADR 0070). Without them the monitor works from the files of
the Claude home.

## Install and consent

```bash
caw hooks install
caw hooks install --yes
caw hooks enable --task <slug>
caw hooks verify --task <slug>
caw hooks status
caw hooks uninstall --yes
```

| Step        | Behaviour                                                                                                                                                                                                                                | Source                                      |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Dry run     | `install` and `uninstall` change nothing without `--yes`; on a terminal the plan ends with a question that applies only when the word `install` (`uninstall`) is typed; in a pipe, with `--json` or `--no-prompt` nothing is asked       | `cli/src/commands/hooks/shared.ts`          |
| Scope       | `project-local` (default, `<repo>/.claude/settings.local.json`) or `user` (the settings file of the Claude home); the shared `project` file is refused                                                                                   | `engine/src/hooks/installer/settings-io.ts` |
| Safety      | the settings file must be a JSON object, only entries with the argument `--mcs-hook` are ever changed or removed, a backup is kept in `CAW_HOME/backups/settings/`, the file is replaced whole, checked, and restored if the check fails | `plan.ts`, `apply.ts`                       |
| Stable copy | the entry runs `<CAW_HOME>/hooks/mcs-hook.mjs` with the Node executable that installed it, never a path inside the skill or the plugin cache; only `install --yes` refreshes the copy after an update                                    | `script-copy.ts`, ADR 0070                  |
| Enable      | installing writes a settings file; an instance takes events only after `hooks enable --task <slug>`, which sets `hooks.enabled` in `instance.json` and its route file                                                                    | `engine/src/ops/hooks.ts`                   |
| Verify      | seven checks, V1 to V7: the file, one entry per event, the paths, the handler version, the route, a synthetic probe through the installed entry, and the server that committed it                                                        | `verify.ts`                                 |

An agent passes `--yes` only after it showed the dry run and the person agreed. A test run (`MCS_TEST` or `VITEST`) refuses a
settings file or a `CAW_HOME` outside the temporary folder.

## Installed events

`INSTALLED_HOOK_EVENTS` (`shared/src/protocol/hook-events.ts`) holds 21 events. The four tool events are installed as
asynchronous hooks unless `--sync-tool-events` is given (ADR 0013). The timeout is 5 seconds, 2 for `SessionEnd`.

`HOOK_EVENT_POLICY` in the same file says, per event, what is **kept** as it is (cut to a length), what is **summarised** into
derived values and what is **dropped**. Prompt, reply, tool input and tool result bodies are never written; a preview is at most
160 code points and passes redaction.

| Event                          | Mode  | Kept                                        | Summarised into                                                                               | Raw value never stored      |
| ------------------------------ | ----- | ------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------- |
| `SessionStart`                 | sync  | source, model, context tokens               | length of the title                                                                           | title, cache cost estimates |
| `UserPromptSubmit`             | sync  |                                             | prompt length, slash flag, title length                                                       | prompt, title               |
| `PreToolUse`                   | async | tool and MCP server name                    | redacted input summary, hash, size, key names; subagent type, background flag, workflow name  | tool input                  |
| `PermissionRequest`            | sync  | tool and MCP server name                    | redacted input summary and hash, number of suggestions                                        | tool input, suggestions     |
| `PermissionDenied`             | sync  | tool name                                   | redacted preview of the reason                                                                | tool input                  |
| `PostToolUse`                  | async | tool name, duration                         | response size; agent id, status and totals; workflow run id and status; Bash interrupted flag | tool input and response     |
| `PostToolUseFailure`           | async | tool name, interrupt flag, duration         | exit code, error length                                                                       | error, tool input           |
| `PostToolBatch`                | async |                                             | up to 64 pairs of tool use id and name                                                        | tool input and response     |
| `Notification`                 | sync  | type                                        | redacted previews of title and message, message length                                        |                             |
| `SubagentStart`                | sync  |                                             |                                                                                               |                             |
| `SubagentStop`                 | sync  | transcript path, stop flag                  | last message length, numbers of background tasks and crons                                    | last message                |
| `TaskCreated`, `TaskCompleted` | sync  | task id, teammate, team                     | redacted preview of the subject, length of the description                                    | description                 |
| `Stop`                         | sync  | stop flag                                   | last message length, numbers of background tasks and crons                                    | last message                |
| `StopFailure`                  | sync  | error code                                  | redacted preview of the details, last message length                                          | details, last message       |
| `TeammateIdle`                 | sync  | teammate, team                              |                                                                                               |                             |
| `PreCompact`                   | sync  | trigger                                     | length of the custom instructions                                                             | instructions                |
| `PostCompact`                  | sync  | trigger                                     | length of the summary                                                                         | summary                     |
| `PostModelSwitch`              | sync  | models, source, context tokens, cache state |                                                                                               | price data                  |
| `CwdChanged`                   | sync  | old and new folder                          |                                                                                               |                             |
| `SessionEnd`                   | sync  | reason                                      |                                                                                               |                             |

An event name outside the list keeps only the names of its top-level keys.

## Envelope and spool

The handler (`cli/src/hook/main.ts`, bundled as `mcs-hook.mjs`) reads the payload from stdin, builds one **envelope**
(`shared/src/protocol/hook-envelope.ts`) and appends it as one JSON line per matched instance to
`<workspace>/data/spool/hooks-<YYYYMMDD>T<HH>Z.ndjson`, the UTC hour of receipt (ADR 0012).

The envelope holds: version `v`, `kind` (`hook` or `probe`), `instance_id`, `event_uid`, `received_at`, the event name, the ids
(session, transcript path, working folder, prompt, agent, tool use, permission mode, the Claude pid), the payload size and hash,
the handler version, `flags` and the `data` of the table above. An id that fails its check is `null` and adds a flag.

| Limit           | Value                                                                           |
| --------------- | ------------------------------------------------------------------------------- |
| stdin kept      | 8 MiB                                                                           |
| one line        | 16 KiB, else a minimal envelope with a few `data` keys                          |
| segment         | from 64 MiB every line is minimal; at 256 MiB nothing is written (`SPOOL_FULL`) |
| handler process | exits after 1200 ms at the latest                                               |
| nudge request   | 300 ms                                                                          |

After writing, the handler sends `POST /api/v3/ingest/nudge` (the body names the instance, no event data) to each running
server. The server also polls every `spool.pollMs` (500 ms). The drainer reads whole lines, moves its cursor in the transaction
that stores the rows, and deletes a sealed segment `spool.retainHours` (24) after its hour.

## Routing

The handler reads `<CAW_HOME>/routes/<instanceId>.json` (ADR 0011; at most 64 files of 16 KiB). A route takes an event when it
is enabled, its spool and state paths lie inside its workspace, the instance runs or is inside its spool window, and one of:

1. the folder of the transcript path is a transcripts folder of the instance;
2. the session id is pinned by the instance;
3. without a transcript path, the working folder names a known transcripts folder.

One event can reach several instances. A stopped instance keeps receiving for `hooks.spoolWhileStoppedHours` (72) and reads the
segments at its next start.

Hooks are for task instances that read one repository (`projects.scope` is `repo`, which `auto` means for a task). An instance
that reads every project (`projects.scope` `all`, or `auto` on the app, the default) does not support them: a route names at
most eight folders, so its server writes no route file (`publishRouteFile`, `engine/src/ingest/service.ts`). The app therefore
gets no hook events, with or without installed hooks, and works from the transcripts and the registry. The `doctor` check
`hooks.scope` warns when hooks are enabled for an instance that reads every project.

## Idempotency

Every copy of one event carries the same `event_uid`. A line read twice, a second registration of the same hook and a replay
(`caw ingest replay`) add nothing ([data-model.md](data-model.md), "Ids and deduplication").

## Failure behaviour

The handler is silent and **always exits 0**: a failing hook would add an error entry to the transcript of the person at every
event. It never calls a model, never blocks a tool and never writes to a transcript.

| Code in `<CAW_HOME>/logs/hook-handler.jsonl` | Meaning                                                                          |
| -------------------------------------------- | -------------------------------------------------------------------------------- |
| `STDIN_PARSE_ERROR`                          | the payload was not JSON                                                         |
| `ROUTES_UNREADABLE`, `ROUTE_INVALID`         | a route file could not be used                                                   |
| `SPOOL_WRITE_FAILED`, `SPOOL_FULL`           | the line was not written                                                         |
| `FOREIGN_CALLER`                             | a payload of another agent tool was dropped, at most one line an hour (ADR 0109) |
| `HANDLER_UNAVAILABLE`                        | the stub in the skill folder found no handler                                    |
| `UNCAUGHT`                                   | an unexpected error                                                              |

The log holds codes and short details, never payload text. `CAW_HOOK_DISABLE=1` turns the handler off. `hooks status` and
`doctor` report a `stale` or `missing` copy of the script; a changed Node path is found by `hooks verify` only.

## What works without hooks

| Fact                                                               | From the transcript and files                       | Needs a hook                                           |
| ------------------------------------------------------------------ | --------------------------------------------------- | ------------------------------------------------------ |
| sessions, subagents, workflows, tool calls, errors, tokens         | yes                                                 | no                                                     |
| a finished turn (`turn_ended`)                                     | yes, from the transcript records                    | no                                                     |
| busy, idle and waiting                                             | from the registry file of Claude Code, when present | no                                                     |
| a permission prompt as it opens                                    | only when the registry says `waiting`               | `PermissionRequest`, `Notification` (rules S-6a, S-6c) |
| the end of a session (`completed` without a daemon job or attempt) | no                                                  | `SessionEnd` (rule S-3)                                |
| a session that was started and has no prompt yet                   | no                                                  | `SessionStart` (rule S-8f)                             |

An instance that reads every project (the app by default) gets no hook events (see "Routing"), so nothing in the last column
applies to it.

The health report names `HOOKS_NOT_INSTALLED` as information, not as a fault.

## Open lab checks (UNVERIFIED)

No recorded run of the opt-in real-provider test (`runtime/packages/engine/test/real-provider.int.test.ts`, `MCS_E2E_CLAUDE=1`)
settled these. Treat each as a limit until it is checked.

| Id    | Unverified question                                                                         | If it is wrong                                                  |
| ----- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| OI-1  | tool events inside a subagent carry `agent_id`                                              | agent tool rows still come from subagent transcripts            |
| OI-2  | workflow agents fire `SubagentStart` and `SubagentStop`                                     | workflows are still read from their files                       |
| OI-3  | two registrations of one hook receive identical input                                       | one duplicate timeline row can stay                             |
| OI-4  | background and cron turns carry a usable `prompt_id`                                        | turn boundaries compare times, not ids                          |
| OI-5  | a running session picks up a new hook configuration                                         | only the advice in the warning text changes                     |
| OI-6  | the state names of a failed daemon job                                                      | the list of rule S-4b changes                                   |
| OI-7  | the upper bound of a payload                                                                | the 8 MiB cap still bounds memory                               |
| OI-8  | whether ingestion needs a worker thread                                                     | health reports the event loop delay                             |
| OI-9  | file birth times on Linux and macOS                                                         | the owner of a copied message falls back to the first seen time |
| OI-10 | whether `settings.local.json` of a repository applies to sessions started in its subfolders | use the `user` scope                                            |

## Invariants

| Invariant                                                            | Proof                                                                             |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| The handler exits 0 and prints nothing whatever happens              | `runtime/tests/resilience/hook-failsafe.test.ts`                                  |
| The handler stays silent, redacts secrets and spools no prompt       | SEC-25, `runtime/tests/security/hook-ingest.test.ts`                              |
| A nudge carries the instance id and no event                         | SEC-10, `runtime/tests/security/hook-ingest.test.ts`                              |
| Only our entries are changed, and a test never touches real settings | `runtime/packages/engine/src/hooks/installer/plan.test.ts`, `settings-io.test.ts` |
| An event reaches only instances that watch its folder                | T-HK-05, `runtime/tests/isolation/hook-routing-isolation.test.ts`                 |
| A payload is dropped as foreign only with both signs                 | `runtime/packages/cli/src/hook/foreign-callers.test.ts`                           |

## Safe to change independently

- The preview lengths within `SUMMARY_MAX_CP`, and the wording of the dry run.
- The handler log codes, with this table.

## Change together

- A new event or field: `hook-events.ts`, the handler, the normaliser in `engine/src/ingest/hooks/`, the lifecycle rules and
  this table. A person has to run `hooks install --yes` to get the new entry.
- The envelope: the handler and the drainer, and an older copied handler must stay readable.
- The route format: `engine/src/ingest/routes-file.ts`, `cli/src/hook/routes-reader.ts` and `shared/src/protocol/routes.ts`.
