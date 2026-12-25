# Waiting for a session: `wait` and `events`

Two read-only commands react to what sessions do without polling. They follow the change stream of a **running** monitor, never
write to a transcript and never start, stop or signal a process. `$CAW` is the entry point of `SKILL.md`.

`--task <slug>` selects a task monitor (add `--repo` when you are not in its repository). Without it both commands act on the
Claude Agent Workspace app instance, when that app runs.

## The rule: wait, never poll

```bash
$CAW sessions list --task <slug> --json                                  # the full session ids
$CAW wait --task <slug> --session <id> --until turn_ended --timeout 2h   # blocks, then says how it ended
```

- Do not call `status` or `sessions show` in a loop. `wait` blocks until the condition holds and the exit code says how it ended.
- **`turn_ended` is not completion.** A quiet transcript proves only that a turn ended. `--until completed` is met only on
  observed evidence (a `SessionEnd` hook, a daemon job state or an attempts row); without it the wait runs into its timeout.
- A condition that already holds is met at once (`alreadyTrue: true`). Add `--next` to wait for it to become true afterwards.
- A shell tool that cuts long commands: run the wait in the background, or give a shorter `--timeout` and run it again after
  exit code 4.

## Conditions and options

| `--until`    | Met when                                                                          |
| ------------ | --------------------------------------------------------------------------------- |
| `needs_you`  | the session waits for a person (a permission or a question), for `--hold` seconds |
| `turn_ended` | a turn ended (the result reports `turnOutcome`) or the session ended              |
| `completed`  | the completion check answers `completed`; a transcript alone never does           |
| `failed`     | the session failed, or its last turn ended with an error                          |
| `ended`      | the session is known to have ended                                                |

| Option      | Meaning                                                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------- |
| `--timeout` | `45s`, `30m`, `2h`, up to `7d`; default `30m`; `0` reads once and does not wait                          |
| `--hold`    | seconds the condition must keep holding; default 3 for `needs_you`, else 0                               |
| `--appear`  | seconds the session may take to appear (default 30), for a `claude -p` run that was just started         |
| `--json`    | one `mcs.cli/1` document whose `data` is the result (`outcome`, `state`, `attention`, `completion`, ...) |

## Exit codes of `wait`

| Code | Outcome   | Meaning                                                         |
| ---- | --------- | --------------------------------------------------------------- |
| 0    | `met`     | the condition holds                                             |
| 1    | error     | the monitor does not run, the API failed or the stream was lost |
| 2    | usage     | a bad option or value                                           |
| 4    | `timeout` | the time passed and the condition did not hold                  |
| 5    | `ended`   | the session is over and the condition can no longer come true   |
| 6    | `missing` | there is no such session, also after `--appear`                 |
| 130  |           | Ctrl+C                                                          |

## Events

```bash
$CAW events --task <slug>                          # one hello line; its headSeq is a cursor to keep
$CAW events --task <slug> --since 1200 --json      # replays the changes after that cursor, then an end line
$CAW events --task <slug> --follow --json          # stays until Ctrl+C or until its output is no longer read
```

With `--json` every line is one `caw.event/1` object. Its `type` is `hello`, `change`, `reset` or `end`. A `reset` means the
cursor is too old to replay: read the state again. `--kind` chooses what is printed (default `session`; `all` includes the
chatty kinds such as tool calls). A session line carries the state, its rule, basis and confidence, and the attention posture.
Lines hold ids, states and times only: no label, folder or transcript text. An error ends the stream with one error document
and exit code 1.
