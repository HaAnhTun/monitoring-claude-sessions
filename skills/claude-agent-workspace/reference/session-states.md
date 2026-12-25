# Session states: what they mean and what they prove

`$CAW` is the launcher of `SKILL.md`. Read a state with its reasons:

```bash
$CAW sessions show --task <slug> --session <id>      # state, basis, evidence, tokens, agents, newest events
$CAW sessions list --task <slug> --state failed      # by state; `--state active` lists the running ones
$CAW verify-completion --task <slug> --session <id>  # did it finish: exit 0 only on observed evidence
```

A state is computed from recorded facts and the time, so it can change while nothing new is written. Three different things:
the **state of a session**, the **health of the monitor** (`status`, `verify`, `doctor`) and the **freshness of the data** (a
monitor that is not running, or an import that lags). Do not report one as another.

## State words

| State | Means | Does not prove |
|---|---|---|
| `running` | no turn can be told apart, but Claude Code says busy or the transcript was just written | that the work moves forward |
| `working` | in a turn: a tool call started less than two minutes ago, or no tool is open and the session is quiet for less than 30 minutes | that it is progressing |
| `waiting_tool` | a tool call has had no result for more than two minutes and less than 15 | that the tool hangs |
| `waiting_agent` | waiting for subagents, a workflow or background work | that they are still doing anything |
| `waiting_input` | a person is needed or the session is at its prompt: a permission, a question or an idle prompt (`waitReason`) | that the task is done |
| `turn_ended` | the last turn ended (`turnOutcome`: `ok`, `error`, `interrupted`) | that the task succeeded, or that the session will not go on |
| `completed` | observed evidence says it finished | that the result is right: check the files |
| `failed` | observed evidence says it failed | that nothing was done before |
| `stale` | quiet too long or cut off (`staleKind`: `silent`, `abandoned`, `process_gone`, `parent_ended`) | that it finished or failed |
| `unknown` | the facts do not decide: no records, or a tool call open for more than 15 minutes | anything |

The times are the defaults; the keys are `active_seconds`, `pending_tool_grace_seconds` and `lifecycle.staleAfterSeconds`.

`status` counts sessions by five older words: `RUNNING` (`running`, `working`, `waiting_tool`, `waiting_agent`), `IDLE`
(`waiting_input`, `turn_ended`), `COMPLETED`, `FAILED` and `UNKNOWN` (`stale`, `unknown`). `IDLE` is not "done".

## The parts of an answer

| Part | Values | Read it as |
|---|---|---|
| `basis` | `observed`, `inferred` | something recorded it, or the monitor concluded it from silence or a missing fact |
| `confidence` | `high`, `medium`, `low` | how much the facts support it |
| `rule` | `S-n` session, `A-n` agent, `W-n` workflow | which rule decided |
| `evidence` | facts with a source and a time | what the rule used |
| `presence` | `open`, `ended`, `unknown` | whether the session is still there |

## Completion

Only observed evidence proves completion. For a session it is one of: a `SessionEnd` hook, a finished daemon job, or a
finished attempt of the configured `chain_log`. A transcript alone never does, so an interactive session without hooks stays
`turn_ended` or `waiting_input` however long you wait. That is the correct answer, not a fault to fix.

- `verify-completion` answers `completed`, `failed` or `not_terminal`. `not_terminal` means "not proven".
- A subagent can be `completed` with basis `inferred` (its own last turn ended and it then stayed quiet; no notification,
  journal result, final record or hook closed it): say that it is inferred.
- A workflow run without its status file is never `completed`.

## How to report

Give the state word, its basis and the time of the last activity. For `inferred` write "looks", not "is". For `turn_ended`
say "the last turn ended; nothing shows that the task is finished". To act on a change, use `wait`
(`reference/events-and-wait.md`), not repeated reads.
