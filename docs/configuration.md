# Configuration

Every setting of the app and of a monitor task: where it lives, how to change it, what is accepted and what is refused.

Applies to: 4.x

Read next: [cli.md](cli.md), [operations.md](operations.md), [troubleshooting.md](troubleshooting.md)

A shorter text, without the generated tables, ships to agents as `skills/claude-agent-workspace/reference/configuration.md`;
keep both in step (a test fails when the reference states a table row that this page does not).

The configuration of a task lives in its workspace, `<repo>/.claude/monitor/tasks/<slug>/`. Change it with
`configure --task <slug> --set KEY=JSON [--unset KEY] --reason TEXT` (validated as a whole, written atomically, audited;
`--dry-run` writes nothing) and read it with `inspect --task <slug>`. The configuration is read when the monitor starts:
run `restart --task <slug>` after a change.

## Layers (lowest to highest)

1. The shared defaults in the skill folder (`config/defaults.json`, `runtime/defaults.json`).
2. The task: `config.json` (monitor keys, below) and `runtime.json` (runtime sections, below). Both hold overrides only.
3. The environment: `CAW_LOG_LEVEL` (log level; the old name `MCS_LOG_LEVEL` is still read).
4. The command line: `start --task <slug> --port N`, `start --task <slug> --log-level LEVEL`.

Merge rule: the dictionaries `panels`, `ui`, `poll` and `limits` merge key by key; every other key (scalars, lists such as
`session_rules`) is replaced as a whole. Keys that start with `_` are comments and are ignored. `inspect` shows, for each key,
whether it is a default or comes from the task.

## Changing a setting

A task is changed with `configure`; the app with `config set` (seven keys) or `configure --user`.

```bash
caw inspect --task <slug>                                                      # the effective value and its source
caw configure --task <slug> --set window_hours=24 --reason "why" --dry-run     # what would change
caw configure --task <slug> --set window_hours=24 --reason "why"
caw configure --task <slug> --unset window_hours --reason "back to the default"
caw check --task <slug>
caw restart --task <slug>
```

`--set` takes a dotted key and a JSON value (a value that is not JSON is taken as text), both `--set` and `--unset` may be
repeated. The whole result is validated before anything is written: an unknown key, a value out of range or a bad pattern
rejects the call and writes nothing. The write is atomic, and each change adds an entry to `audit/changes.md` of the workspace
(time, what changed from what to what, the reason, the files, the outcome). `--decision TEXT` or `decide` adds a record to
`audit/decisions.md`. The output says `restart_needed: true` when a monitor runs with the old values.

## Workspace files

| File                                     | Content                                                                                                               |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `task.json`                              | identity: `schema_version`, `id` (= slug), `name`, `description`, `created`, `repo` (relative to the folder), `links` |
| `config.json`                            | monitor key overrides, `schema_version` 1                                                                             |
| `runtime.json`                           | optional runtime section overrides, `schema_version` 1                                                                |
| `instance.json`                          | the instance identity used by the runtime                                                                             |
| `state.json`                             | exists while the monitor runs (pid, URL, port); never copy or commit it                                               |
| `audit/changes.md`, `audit/decisions.md` | append-only audit trail and decisions                                                                                 |
| `data/`                                  | the SQLite metadata database (`monitor.db`) and backups                                                               |
| `logs/`                                  | the runtime's own logs (`boot.log`, `runtime.log`)                                                                    |

Slugs match `[a-z0-9][a-z0-9-]{0,47}`. `init` on an existing slug reuses it and overwrites nothing.

## The app instance

The app (`caw start` without `--task`) is one workspace per user, `instances/user/` in the per-user folder (`CAW_HOME`), with
the same files as a task workspace. Its first port is 7690; the next free one is used when it is busy. It reads every project
folder of the Claude home (`projects.scope` is `auto`, which is `all` there). Change it with `caw config set` (seven keys) or
`caw configure --user`, then `caw restart`.

## Monitor keys (`config.json`)

| Key                                                  | Type           | Default                  | Meaning                                                                                                                                                  |
| ---------------------------------------------------- | -------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema_version`                                     | int            | 1                        | required; other values are refused                                                                                                                       |
| `title`                                              | string         | "Claude Agent Workspace" | page title                                                                                                                                               |
| `port`                                               | int            | 8765                     | first port to try; the next free one (up to `server.portScan` above it) is used when busy                                                                |
| `repo`                                               | path           | `.`                      | repository root                                                                                                                                          |
| `transcripts_dir`                                    | `auto` or path | `auto`                   | Claude Code project folder of the repository; `auto` derives it from the repository path (under `CLAUDE_CONFIG_DIR` or `~/.claude`)                      |
| `window_hours`                                       | number         | 8                        | only sessions written within this window are listed                                                                                                      |
| `active_seconds`                                     | number         | 120                      | written within this: `RUNNING`                                                                                                                           |
| `pending_tool_grace_seconds`                         | number         | 900                      | a tool call without a result for longer than this: `UNKNOWN`                                                                                             |
| `include_unmatched`                                  | bool           | false                    | also list sessions that no rule matched                                                                                                                  |
| `session_rules`                                      | list           | `[]`                     | `{match, label, scope?}`, see below; the first match wins                                                                                                |
| `session_ids`                                        | list           | `[]`                     | session ids that are always listed (even outside the window)                                                                                             |
| `panels`                                             | dict of bool   | machine, git, logs on    | `machine git logs ledger chain_log attempts`                                                                                                             |
| `live_log_globs`, `chain_log`, `ledger`, `stop_file` |                | empty                    | extra files, relative to `repo`                                                                                                                          |
| `attempts`                                           | dict or null   | null                     | `{label_prefix, time_format, start, end}`: the attempts table of `chain_log` (validated and read: a finished attempt is external evidence of completion) |
| `watched_processes`, `docker`                        |                |                          | contents of the machine panel                                                                                                                            |
| `ui`                                                 | dict           |                          | `theme` (`auto`, `light`, `dark`), `density` (`comfortable`, `compact`), `newest_first`, `show_tools`, `show_thinking`, `show_prompts`                   |
| `poll`                                               | dict (ms)      |                          | `events_ms sessions_ms machine_ms logs_ms overview_ms attempts_ms stale_after_ms`                                                                        |
| `limits`                                             | dict           |                          | `event_window_mb max_events text_chars usage_scan_budget_ms usage_max_mb`                                                                                |

The panel keys (`panels`, `live_log_globs`, `ledger`, `stop_file`, `watched_processes`, `docker`) drive the panels of the
Overview (git, machine, logs, ledger, chain log, attempts); a source that cannot be read is shown with its own status
instead of failing the page. `chain_log` with `attempts` is read as the attempts table: a finished attempt is external
evidence that completes a session, next to a finished daemon job.

## Runtime sections (`runtime.json`)

`configure` sets them with dotted keys, for example `--set server.portScan=5`. The most useful ones:

| Key                               | Default                  | Meaning                                                                                                                                                                                                            |
| --------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `logLevel`                        | `info`                   | `error`, `warn`, `info` or `debug`                                                                                                                                                                                 |
| `server.portScan`                 | 19                       | how many ports above `port` are tried                                                                                                                                                                              |
| `server.requestTimeoutMs`         | 30000                    | request timeout                                                                                                                                                                                                    |
| `process.startTimeoutMs`          | 20000                    | how long `start` waits for a healthy server                                                                                                                                                                        |
| `process.stopTimeoutMs`           | 10000                    | how long `stop` waits for the server to exit                                                                                                                                                                       |
| `lifecycle.subagentActiveSeconds` | 60                       | a subagent written within this counts as active                                                                                                                                                                    |
| `lifecycle.staleAfterSeconds`     | 1800                     | quiet longer than this: stale                                                                                                                                                                                      |
| `lifecycle.jobsPollMs`            | 15000                    | how often daemon job files are read                                                                                                                                                                                |
| `terminal.command`                | `claude`                 | program of every terminal session: a name on PATH or an absolute path (no quotes, 1 to 260 characters)                                                                                                             |
| `terminal.args`                   | `[]`                     | extra arguments in front of `--resume` (at most 32), passed one by one and never through a shell                                                                                                                   |
| `terminal.envKeep`                | `[]`                     | names of the stripped child environment that are kept, for example `CLAUDE_CODE_USE_BEDROCK` (at most 32); see [Set in every terminal session](#set-in-every-terminal-session-not-read-by-the-app)                 |
| `terminal.maxSessions`            | 8                        | terminal sessions at once (1 to 64); a new one over the limit is refused                                                                                                                                           |
| `terminal.replayBytes`            | 1048576                  | replay buffer of one session, 64 KiB to 16 MiB                                                                                                                                                                     |
| `terminal.maxInputBytes`          | 262144                   | largest single input to a terminal, 1 KiB to 256 KiB (the maximum is also the limit of the terminal socket)                                                                                                        |
| `terminal.startTimeoutMs`         | 10000                    | how long to wait for a terminal child to start (1000 to 60000)                                                                                                                                                     |
| `terminal.killTimeoutMs`          | 3000                     | how long to wait for an exit after a kill before the whole process tree is killed (500 to 30000)                                                                                                                   |
| `terminal.conptyDll`              | `false`                  | use the `conpty.dll` and `OpenConsole.exe` that ship with the terminal package                                                                                                                                     |
| `terminal.restore`                | `ask`                    | `ask` keeps a list of the open conversations (folder and Claude session id, never output or prompts) to offer them for resume after a restart; `off` records and offers nothing. Nothing is ever started by itself |
| `terminal.restoreSpacingMs`       | 400                      | the pause between two restores of one run, in milliseconds (0 to 5000)                                                                                                                                             |
| `app.name`                        | `Claude Agent Workspace` | name in the page header and title (1 to 80 characters)                                                                                                                                                             |
| `app.openAppWindow`               | `false`                  | open an Edge or Chrome app window instead of a tab of the default browser                                                                                                                                          |
| `projects.scope`                  | `auto`                   | `repo` reads one repository, `all` every project folder of the Claude home, `auto` is `all` on the user instance and `repo` on a task instance                                                                     |
| `projects.fullSweepIntervalMs`    | 60000                    | full sweep of every project folder, scope `all` (5000 to 3600000)                                                                                                                                                  |
| `projects.coldStatIntervalMs`     | 10000                    | how often files without growth for five minutes are checked, scope `all`                                                                                                                                           |
| `projects.catalogIntervalMs`      | 30000                    | refresh of the folder catalogue                                                                                                                                                                                    |
| `projects.daMemoryDir`            | `null`                   | folder of the DA memory files; `null` is `.claude/memory` under the home folder                                                                                                                                    |
| `projects.daCacheMs`              | 3000                     | how long one read of the DA memory is reused                                                                                                                                                                       |
| `projects.userFoldersMax`         | 200                      | most folders a person may add by hand (1 to 1000)                                                                                                                                                                  |
| `projects.linkPollMs`             | 250                      | registry poll of the terminal-to-session link while a terminal is young                                                                                                                                            |
| `projects.linkSlowPollMs`         | 2000                     | poll after the fast window and for linked terminals                                                                                                                                                                |
| `projects.linkFastWindowMs`       | 30000                    | length of the fast poll window; the database fallback starts after it                                                                                                                                              |
| `projects.linkStartToleranceMs`   | 2000                     | a registry entry may start this much before the spawn time and still count as the new session                                                                                                                      |

Unknown keys and values out of range are refused, and nothing is written.

A monitor key that fills a runtime key is held to the bounds of that key until you set the runtime key itself:
`window_hours` must then be a whole number from 1 to 8760 (a fraction such as 0.5 is refused unless `import.lookbackHours`
is set), and `limits.event_window_mb` lies between 1 and 4096, fractions included (below 1 it is refused unless
`import.tailWindowBytes` is set). The Range column below states these bounds.

The `terminal`, `app` and `projects` sections belong to the user-wide workspace instance; a task instance never reads them. A change needs a restart of the instance.
Agent control has no configuration key: it is off at every start, and only a person in the app window turns it on and sets what a grant may do
([agent-control.md](agent-control.md)). The restore list is described in [session-restore.md](session-restore.md).

### The app settings from the command line

`caw config get [KEY]` shows the effective value of a setting and where it comes from (`default`, `skill`, `runtime`, `env`, `cli`); without a key it shows all of them. `caw config set KEY VALUE` changes one. These two commands act on the app instance only (they refuse `--task`, `--repo` and `--root`) and know seven keys: `terminal.command`, `terminal.args`, `terminal.maxSessions`, `app.name`, `app.openAppWindow`, `server.port` and `server.portScan`. Any other key goes through `caw configure --user`.

`VALUE` is read as JSON, and when it is not JSON it is taken as the plain text, so `caw config set terminal.command claude` and `caw config set app.openAppWindow true` need no quotes. A list needs JSON: `caw config set terminal.args '["--model","opus"]'`. The whole result is validated before anything is written, the write is atomic and audited, and a running app keeps the old value until `caw restart` (the command says so). `caw config get` and `caw config set` make the app's workspace on first use, so a setting can be changed before the first start.

`caw start`, `restart` and `serve` refuse to start the app from an elevated (Administrator) terminal, because every terminal session would run as Administrator; `--allow-elevated` accepts it, and `caw doctor` reports it as `app.elevated` ([ADR 0114](decisions/0114-refuse-an-elevated-start.md)).

`caw autostart enable|disable|status` manages the optional Windows Startup shortcut that runs `caw start --no-open` at sign-in (minimized, no browser, no login code). `start.bat`, `stop.bat` and `install-skill.bat` at the repository root run `caw start`, `caw stop` and `node install.mjs --force` for people who do not use a terminal.

## Every key

Generated from the code by `npm run docs:gen` (run it after a key changes).

<!-- generated by scripts/gen-docs.mjs: config-keys; do not edit -->

Keys of `config.json`:

| Key                                       | Type                                                                    | Default                                                                                                                               | Range                                                                        |
| ----------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `active_seconds`                          | number                                                                  | `120`                                                                                                                                 | more than 0, at most 86400 unless `lifecycle.activeSeconds` is set           |
| `attempts`                                | null or {start, end, ...}                                               | `null`                                                                                                                                | -                                                                            |
| `attempts.end`                            | string                                                                  | -                                                                                                                                     | -                                                                            |
| `attempts.label_prefix`                   | string                                                                  | -                                                                                                                                     | -                                                                            |
| `attempts.start`                          | string                                                                  | -                                                                                                                                     | -                                                                            |
| `attempts.time_format`                    | string                                                                  | -                                                                                                                                     | -                                                                            |
| `chain_log`                               | string or null                                                          | `null`                                                                                                                                | -                                                                            |
| `docker`                                  | boolean                                                                 | `true`                                                                                                                                | -                                                                            |
| `include_unmatched`                       | boolean                                                                 | `false`                                                                                                                               | -                                                                            |
| `ledger`                                  | string or null                                                          | `null`                                                                                                                                | -                                                                            |
| `limits`                                  | object of numbers                                                       | `{"event_window_mb":8,"max_events":20000,"text_chars":6000,"usage_scan_budget_ms":1500,"usage_max_mb":512}`                           | -                                                                            |
| `limits.event_window_mb`                  | number                                                                  | `8`                                                                                                                                   | 1 to 4096 unless `import.tailWindowBytes` is set                             |
| `limits.max_events` (no effect)           | number                                                                  | `20000`                                                                                                                               | -                                                                            |
| `limits.text_chars`                       | number                                                                  | `6000`                                                                                                                                | -                                                                            |
| `limits.usage_max_mb`                     | number                                                                  | `512`                                                                                                                                 | 0 to 65536 unless `import.backfillMaxBytes` is set                           |
| `limits.usage_scan_budget_ms` (no effect) | number                                                                  | `1500`                                                                                                                                | -                                                                            |
| `live_log_globs`                          | list of strings                                                         | `[]`                                                                                                                                  | -                                                                            |
| `panels`                                  | object of booleans                                                      | `{"machine":true,"git":true,"logs":true,"ledger":false,"chain_log":false,"attempts":false}`                                           | -                                                                            |
| `panels.attempts`                         | boolean                                                                 | `false`                                                                                                                               | -                                                                            |
| `panels.chain_log`                        | boolean                                                                 | `false`                                                                                                                               | -                                                                            |
| `panels.git`                              | boolean                                                                 | `true`                                                                                                                                | -                                                                            |
| `panels.ledger`                           | boolean                                                                 | `false`                                                                                                                               | -                                                                            |
| `panels.logs`                             | boolean                                                                 | `true`                                                                                                                                | -                                                                            |
| `panels.machine`                          | boolean                                                                 | `true`                                                                                                                                | -                                                                            |
| `pending_tool_grace_seconds`              | number                                                                  | `900`                                                                                                                                 | more than 0, at most 86400 unless `lifecycle.pendingToolGraceSeconds` is set |
| `poll`                                    | object of numbers (milliseconds)                                        | `{"events_ms":1500,"sessions_ms":6000,"machine_ms":2000,"logs_ms":3000,"overview_ms":5000,"attempts_ms":6000,"stale_after_ms":15000}` | -                                                                            |
| `poll.attempts_ms`                        | number                                                                  | `6000`                                                                                                                                | -                                                                            |
| `poll.events_ms`                          | number                                                                  | `1500`                                                                                                                                | -                                                                            |
| `poll.logs_ms`                            | number                                                                  | `3000`                                                                                                                                | -                                                                            |
| `poll.machine_ms`                         | number                                                                  | `2000`                                                                                                                                | -                                                                            |
| `poll.overview_ms`                        | number                                                                  | `5000`                                                                                                                                | -                                                                            |
| `poll.sessions_ms`                        | number                                                                  | `6000`                                                                                                                                | -                                                                            |
| `poll.stale_after_ms`                     | number                                                                  | `15000`                                                                                                                               | -                                                                            |
| `port`                                    | integer                                                                 | `8765`                                                                                                                                | 1 to 65535                                                                   |
| `repo`                                    | string path                                                             | `"."`                                                                                                                                 | -                                                                            |
| `schema_version`                          | integer                                                                 | `1`                                                                                                                                   | -                                                                            |
| `session_ids`                             | list of session id strings                                              | `[]`                                                                                                                                  | -                                                                            |
| `session_rules`                           | list of {match, label, scope?}                                          | `[]`                                                                                                                                  | -                                                                            |
| `stop_file`                               | string or null                                                          | `null`                                                                                                                                | -                                                                            |
| `title`                                   | non-empty string                                                        | `"Claude Agent Workspace"`                                                                                                            | -                                                                            |
| `transcripts_dir`                         | 'auto' or a path                                                        | `"auto"`                                                                                                                              | -                                                                            |
| `ui`                                      | object: theme auto\|light\|dark, density comfortable\|compact, booleans | `{"theme":"auto","density":"comfortable","newest_first":true,"show_tools":true,"show_thinking":false,"show_prompts":false}`           | -                                                                            |
| `ui.density`                              | string                                                                  | `"comfortable"`                                                                                                                       | one of `comfortable`, `compact`                                              |
| `ui.newest_first`                         | boolean                                                                 | `true`                                                                                                                                | -                                                                            |
| `ui.show_prompts`                         | boolean                                                                 | `false`                                                                                                                               | -                                                                            |
| `ui.show_thinking`                        | boolean                                                                 | `false`                                                                                                                               | -                                                                            |
| `ui.show_tools`                           | boolean                                                                 | `true`                                                                                                                                | -                                                                            |
| `ui.theme`                                | string                                                                  | `"auto"`                                                                                                                              | one of `auto`, `light`, `dark`                                               |
| `watched_processes`                       | list of strings                                                         | `["claude.exe","java.exe","node.exe","python.exe","docker.exe","com.docker.backend.exe","vmmemWSL","chrome.exe","Code.exe"]`          | -                                                                            |
| `window_hours`                            | number                                                                  | `8`                                                                                                                                   | more than 0; a whole number 1 to 8760 unless `import.lookbackHours` is set   |

Keys of `runtime.json`:

| Key                                     | Type            | Default                                                                                  | Range                                   |
| --------------------------------------- | --------------- | ---------------------------------------------------------------------------------------- | --------------------------------------- |
| `alerts.enabled`                        | boolean         | `true`                                                                                   | -                                       |
| `alerts.rules.db_disk`                  | object          | `{"enabled":true,"minFreeMb":500,"maxDbMb":2048,"cooldownMinutes":30}`                   | -                                       |
| `alerts.rules.hook_failing`             | object          | `{"enabled":true,"cooldownMinutes":10}`                                                  | -                                       |
| `alerts.rules.hook_gap`                 | object          | `{"enabled":true,"cooldownMinutes":30}`                                                  | -                                       |
| `alerts.rules.import_lag`               | object          | `{"enabled":true,"cooldownMinutes":10}`                                                  | -                                       |
| `alerts.rules.inactivity`               | object          | `{"enabled":true,"minutes":30,"cooldownMinutes":10}`                                     | -                                       |
| `alerts.rules.ingest_errors`            | object          | `{"enabled":true,"count":10,"windowMinutes":10,"criticalCount":50,"cooldownMinutes":10}` | -                                       |
| `alerts.rules.runtime_unavailable`      | object          | `{"enabled":true,"expireHours":24}`                                                      | -                                       |
| `alerts.rules.token_threshold`          | object          | `{"enabled":false,"tokens":null,"field":"total"}`                                        | -                                       |
| `alerts.sweepSeconds`                   | integer         | `60`                                                                                     | 15 to 600                               |
| `analytics.usageTrend`                  | boolean         | `true`                                                                                   | -                                       |
| `app.name`                              | string          | `"Claude Agent Workspace"`                                                               | 1 to 80 characters                      |
| `app.openAppWindow`                     | boolean         | `false`                                                                                  | -                                       |
| `backup.keep`                           | integer         | `5`                                                                                      | 1 to 100                                |
| `board.items`                           | list of objects | `[]`                                                                                     | at most 1000 items                      |
| `health.backlogWarnMs`                  | integer         | `10000`                                                                                  | 1000 to 3600000                         |
| `health.importLagWarnMs`                | integer         | `30000`                                                                                  | 1000 to 3600000                         |
| `hooks.spoolWhileStoppedHours`          | integer         | `72`                                                                                     | 0 to 720                                |
| `import.backfillMaxBytes`               | integer or null | `536870912` (from `limits.usage_max_mb`)                                                 | 0 to 68719476736                        |
| `import.backfillShare`                  | number          | `0.25`                                                                                   | 0.05 to 1                               |
| `import.discoveryIntervalMs`            | integer         | `5000`                                                                                   | 1000 to 600000                          |
| `import.headMaxBytes`                   | integer         | `16777216`                                                                               | 1048576 to 268435456                    |
| `import.lookbackHours`                  | integer or null | `8` (from `window_hours`)                                                                | 1 to 8760                               |
| `import.scanIntervalMs`                 | integer         | `1000`                                                                                   | 250 to 60000                            |
| `import.sliceMs`                        | integer         | `20`                                                                                     | 5 to 200                                |
| `import.tailWindowBytes`                | integer or null | `8388608` (from `limits.event_window_mb`)                                                | 1048576 to 4294967296                   |
| `import.untrackAfterHours`              | integer         | `48`                                                                                     | 1 to 8760                               |
| `ingest.queueMaxBytes`                  | integer         | `33554432`                                                                               | 1048576 to 536870912                    |
| `ingest.queueMaxItems`                  | integer         | `5000`                                                                                   | 100 to 100000                           |
| `lifecycle.abandonedAfterSeconds`       | integer         | `86400`                                                                                  | 600 to 2592000                          |
| `lifecycle.activeSeconds`               | number or null  | `120` (from `active_seconds`)                                                            | more than 0, at most 86400              |
| `lifecycle.crossSourceToleranceMs`      | integer         | `2000`                                                                                   | 0 to 60000                              |
| `lifecycle.jobsPollMs`                  | integer         | `15000`                                                                                  | 1000 to 600000                          |
| `lifecycle.pendingToolGraceSeconds`     | number or null  | `900` (from `pending_tool_grace_seconds`)                                                | more than 0, at most 86400              |
| `lifecycle.pidCheckIntervalMs`          | integer         | `10000`                                                                                  | 1000 to 600000                          |
| `lifecycle.processGoneGraceSeconds`     | integer         | `30`                                                                                     | 0 to 3600                               |
| `lifecycle.registryPollMs`              | integer         | `5000`                                                                                   | 1000 to 600000                          |
| `lifecycle.reopenToleranceMs`           | integer         | `2000`                                                                                   | 0 to 60000                              |
| `lifecycle.staleAfterSeconds`           | integer         | `1800`                                                                                   | 60 to 604800                            |
| `lifecycle.subagentActiveSeconds`       | integer         | `60`                                                                                     | 1 to 86400                              |
| `lifecycle.sweepIntervalMs`             | integer         | `5000`                                                                                   | 500 to 60000                            |
| `logLevel`                              | string          | `"info"`                                                                                 | one of `error`, `warn`, `info`, `debug` |
| `panelOptions.attemptsWindowHours`      | integer         | `24`                                                                                     | 1 to 8760                               |
| `panelOptions.machineProcessIntervalMs` | integer         | `20000`                                                                                  | 10000 to 300000                         |
| `pricing.currency`                      | string          | `"USD"`                                                                                  | 1 to 32 characters                      |
| `pricing.models`                        | list of objects | `[]`                                                                                     | at most 1000 items                      |
| `process.startTimeoutMs`                | integer         | `20000`                                                                                  | 1000 to 300000                          |
| `process.stateWatchdogMs`               | integer         | `15000`                                                                                  | 1000 to 600000                          |
| `process.stopTimeoutMs`                 | integer         | `10000`                                                                                  | 1000 to 300000                          |
| `projects.catalogIntervalMs`            | integer         | `30000`                                                                                  | 5000 to 600000                          |
| `projects.coldStatIntervalMs`           | integer         | `10000`                                                                                  | 1000 to 600000                          |
| `projects.daCacheMs`                    | integer         | `3000`                                                                                   | 500 to 60000                            |
| `projects.daMemoryDir`                  | string or null  | `null`                                                                                   | 1 to 1024 characters                    |
| `projects.fullSweepIntervalMs`          | integer         | `60000`                                                                                  | 5000 to 3600000                         |
| `projects.linkFastWindowMs`             | integer         | `30000`                                                                                  | 5000 to 600000                          |
| `projects.linkPollMs`                   | integer         | `250`                                                                                    | 100 to 5000                             |
| `projects.linkSlowPollMs`               | integer         | `2000`                                                                                   | 500 to 60000                            |
| `projects.linkStartToleranceMs`         | integer         | `2000`                                                                                   | 0 to 30000                              |
| `projects.scope`                        | string          | `"auto"`                                                                                 | one of `auto`, `repo`, `all`            |
| `projects.userFoldersMax`               | integer         | `200`                                                                                    | 1 to 1000                               |
| `retention.changesMaxAgeHours`          | integer         | `24`                                                                                     | 1 to 720                                |
| `retention.changesMaxRows`              | integer         | `20000`                                                                                  | 2000 to 1000000                         |
| `retention.eventsDays`                  | integer or null | `null`                                                                                   | 1 to 3650                               |
| `retention.ingestErrorsMaxRows`         | integer         | `1000`                                                                                   | 100 to 100000                           |
| `retention.instanceReconciliationsDays` | integer         | `90`                                                                                     | 1 to 3650                               |
| `retention.resolvedAlertsDays`          | integer         | `30`                                                                                     | 1 to 3650                               |
| `retention.sessionsDays`                | integer or null | `null`                                                                                   | 1 to 3650                               |
| `server.port`                           | integer or null | `null`                                                                                   | 1 to 65535                              |
| `server.portScan`                       | integer         | `19`                                                                                     | 0 to 99                                 |
| `server.requestTimeoutMs`               | integer         | `30000`                                                                                  | 1000 to 600000                          |
| `server.shutdownGraceMs`                | integer         | `5000`                                                                                   | 100 to 60000                            |
| `spool.pollMs`                          | integer         | `500`                                                                                    | 100 to 10000                            |
| `spool.retainHours`                     | integer         | `24`                                                                                     | 1 to 720                                |
| `spool.sealGraceMs`                     | integer         | `120000`                                                                                 | 10000 to 3600000                        |
| `terminal.args`                         | list of strings | `[]`                                                                                     | at most 32 items                        |
| `terminal.command`                      | string          | `"claude"`                                                                               | 1 to 260 characters                     |
| `terminal.conptyDll`                    | boolean         | `false`                                                                                  | -                                       |
| `terminal.envKeep`                      | list of strings | `[]`                                                                                     | at most 32 items                        |
| `terminal.killTimeoutMs`                | integer         | `3000`                                                                                   | 500 to 30000                            |
| `terminal.maxInputBytes`                | integer         | `262144`                                                                                 | 1024 to 262144                          |
| `terminal.maxSessions`                  | integer         | `8`                                                                                      | 1 to 64                                 |
| `terminal.replayBytes`                  | integer         | `1048576`                                                                                | 65536 to 16777216                       |
| `terminal.restore`                      | string          | `"ask"`                                                                                  | one of `ask`, `off`                     |
| `terminal.restoreSpacingMs`             | integer         | `400`                                                                                    | 0 to 5000                               |
| `terminal.startTimeoutMs`               | integer         | `10000`                                                                                  | 1000 to 60000                           |

<!-- /generated -->

## Regular expressions

`session_rules[].match`, `attempts.start` and `attempts.end` are **JavaScript** regular expressions. They are compiled with
the `v` flag; session rules also get `s` (a dot matches a line break) and are searched anywhere in the text; attempt patterns
also get `y` (the match must start at the beginning of the line).

- Named groups: `(?<name>...)`. A backreference to one: `\k<name>`.
- No inline flags: `(?i)` and `(?i:...)` are refused. Write case-insensitive text with classes: `[Ss]tep`.
- Inside a character class, the `v` flag needs an escape for `-`, `(`, `)`, `[`, `]`, `{`, `}`, `/`, `|` and the backslash:
  `[a-z\-]`, or keep `-` outside the class.
- `\d`, `\w`, `\s` and `\b` are ASCII in JavaScript. `$` means the end of the text.
- JSON doubles every backslash (`"\\d"`). Classes such as `[0-9]` avoid backslashes altogether.
- A pattern in the old syntax (`(?P<name>...)`, `(?P=name)`, `(?#...)`, `(?i)`, `\A`, `\Z`) is refused with a hint: run
  `migrate-workspace --task <slug>` (a dry run first, then `--apply`).

`check --task <slug>` compiles every pattern and reports the first problem of each. There is no key for flags.

### From the old syntax

| Before 4.0 (Python)     | Now (JavaScript)                                   |
| ----------------------- | -------------------------------------------------- |
| `(?P<name>...)`         | `(?<name>...)`                                     |
| `(?P=name)`             | `\k<name>`                                         |
| `(?i)text`, `(?i:text)` | classes: `[Tt][Ee][Xx][Tt]`                        |
| `\A`, `\Z`              | `^`, `$`                                           |
| `(?#comment)`           | remove it                                          |
| `[a-z-]` or `[-a-z]`    | `[a-z\-]`: inside a class a literal `-` is escaped |

`migrate-workspace` translates a pattern only when the result means exactly the same, and names the place of one that it
cannot translate.

### What a refusal says

| Pattern or value                          | Result                                                                                                                     |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `[a-z-]+` (an unescaped `-` in a class)   | refused: `invalid regex '[a-z-]+' (Invalid character class)`                                                               |
| `(?P<step>[A-Z]+)` (a Python named group) | refused: ``Invalid group; this looks like Python regex syntax; run `caw migrate-workspace --task <slug>` (dry run first)`` |
| `(?<=STEP=)[A-Z]+` (a lookbehind)         | accepted: it is JavaScript syntax                                                                                          |
| `(?i)step` (a flag prefix)                | refused, with the same Python hint                                                                                         |
| `%Q` in `attempts.time_format`            | refused: `unsupported directive %Q` and the list of the supported ones                                                     |

### Session rules

`{"match": REGEX, "label": TEXT, "scope": "any"}` (`scope` is optional). The pattern is matched against the first real
prompt of a session (with `"scope": "any"`: against any of the first 25 prompts). `{1}` in the label is replaced by capture group 1.

### Attempts

`start` and `end` are matched against each line of `chain_log`. `start` needs the named groups `time`, `part`, `n`, `model` and
`effort`; `end` needs `time`, `part`, `exit` and `status`. `label_prefix` is put before `part` in the title of the attempt on the work item board.
`time_format` is a subset of strftime: `%Y %m %d %H %M %S %f %y %b %B %a %A %I %p %j %z %Z %%`; without `%z` the time is local.
The whole time column must match; names and literal letters match in either case; a run of spaces in the format matches
one or more; `%S` is 00 to 59, `%f` one to six digits, `%y` below 69 means 20xx; `%j` cannot be combined with `%m`,
`%d`, `%b` or `%B`; a format has at most 200 characters and 16 directives.

## Examples

```bash
# caw stands for: node "<skill folder>/scripts/caw.mjs"
caw init --name "Nightly build" --description "unattended build steps A to E"
caw configure --task nightly-build --reason "match the build sessions" \
  --set 'session_rules=[{"match":"STEP=([A-Z0-9]+)","label":"build step {1}"}]' --set window_hours=24
caw configure --task nightly-build --reason "PASS or FAIL per step" --set 'chain_log="logs/chain.log"' \
  --set panels.attempts=true \
  --set 'attempts={"label_prefix":"build step ","time_format":"%Y-%m-%d %H:%M:%S","start":"(?<time>[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9:]{8}) START part=(?<part>[A-Z0-9]+) n=(?<n>[0-9]+) model=(?<model>[a-z0-9.]+) effort=(?<effort>[a-z]+)","end":"(?<time>[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9:]{8}) END part=(?<part>[A-Z0-9]+) exit=(?<exit>[0-9]+) status=(?<status>[A-Z]+)"}'
caw check --task nightly-build
```

A minimal `config.json`:

```json
{
  "schema_version": 1,
  "title": "Nightly build",
  "window_hours": 24,
  "session_rules": [{ "match": "STEP=([A-Z0-9]+)", "label": "build step {1}" }]
}
```

### Panels

The git, machine and logs panels are on; ledger, chain log and attempts are off. Because `panels` merges key by key, turning
one on leaves the others:

```bash
caw configure --task nightly-build --reason "show the plan and the logs" \
  --set panels.ledger=true --set 'ledger="docs/status.md"' --set 'live_log_globs=["logs/*.log"]'
```

Paths are relative to `repo`.

### Limits, retention, pricing and alerts

```bash
caw configure --task nightly-build --reason "large transcripts" --set limits.event_window_mb=16
caw configure --task nightly-build --reason "keep three months" --set retention.sessionsDays=90
caw configure --task nightly-build --reason "estimate cost" \
  --set 'pricing.models=[{"match":"claude-sonnet-*","effectiveFrom":"2026-01-01","inputPerMTok":1,"outputPerMTok":2,"cacheReadPerMTok":0.1,"cacheWrite5mPerMTok":1.25,"cacheWrite1hPerMTok":2}]'
caw configure --task nightly-build --reason "quiet for an hour is worth a look" --set alerts.rules.inactivity.minutes=60
caw configure --task nightly-build --reason "watch the output tokens" \
  --set 'alerts.rules.token_threshold={"enabled":true,"tokens":2000000,"field":"output"}'
```

No price ships with the product: without `pricing.models` there is no cost. `match` is a model id or a pattern with `*`, the
entry with the latest `effectiveFrom` not after the day of a message applies, and the numbers above are made up, so take
yours from your provider. `retention.sessionsDays` is the age that `cleanup --scope data` uses; nothing is deleted by
setting it. The alert rules are `inactivity`, `ingest_errors`, `runtime_unavailable`, `token_threshold` (off by
default), `import_lag`, `db_disk`, `hook_gap` and `hook_failing`; a rule that you set in part keeps the defaults
of the rest, and `alerts.enabled` switches all of them off. Alerts are shown in the page and by the
MCP server; nothing is sent anywhere.

## JSON Schemas

`schemas/runtime.v1.schema.json` describes `runtime.json`, and `schemas/instance.v1.schema.json`,
`schemas/state.v1.schema.json` and `schemas/backup-manifest.v1.schema.json` the files of a workspace. `config.json` has no
schema file: its keys are the table above.

## Privacy

The database holds metadata only (ids, times, states, token counts, file references); transcript text is read from the
transcript file when the page asks for it. Transcripts are never modified. The task folder is not a security boundary: it sits
in the repository's `.claude/` folder, which is normally git-ignored (`doctor --task <slug>` checks it).

## Environment variables

A variable that the product reads at run time is named `CAW_<NAME>`. The one that had another name before the rename still
answers to it through every 5.x release; when both are defined, the `CAW_` name wins, whatever its value
([ADR 0105](decisions/0105-claude-agent-workspace-names-and-compatibility.md)). `doctor` lists the old names that are in use
(check `env.legacy-names`).

| Name                | Legacy name         | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CLAUDE_CONFIG_DIR` | none                | the Claude Code config folder to read transcripts from (default `~/.claude`)                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `CAW_HOME`          | `MCS_HOME`          | per-user folder for the app, locks and route files (an absolute path; default `%LOCALAPPDATA%/mcs` on Windows, `${XDG_STATE_HOME:-~/.local/state}/mcs` elsewhere: the folder keeps its name). A hook copy installed by an older version reads only `MCS_HOME`, so install the hooks again once after you set `CAW_HOME`: `caw hooks install --task <slug>` (a dry run), show the person the plan, and run `caw hooks install --task <slug> --yes` only after they agreed to it (with `--scope user` on both runs if installed there) |
| `CAW_HOOK_DISABLE`  | `MCS_HOOK_DISABLE`  | `1`: the hook handler does nothing (either name switches it off)                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `CAW_LOG_LEVEL`     | `MCS_LOG_LEVEL`     | log level of the server (`error`, `warn`, `info`, `debug`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `CAW_FS_WATCH`      | `MCS_FS_WATCH`      | `0` turns the file change hint off; polling stays the source of truth                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `CAW_LAUNCHER_MODE` | `MCS_LAUNCHER_MODE` | `bundle` or `dev`: forces the launcher's runtime (default: the bundle when it exists, else a checkout build)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `CAW_DEBUG`         | `MCS_DEBUG`         | `1` adds stacks to launcher and CLI errors                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `CAW_NODE_PATH`     | none                | the `node.exe` that `start.bat`, `stop.bat` and `install-skill.bat` run instead of the one they find on PATH or in the usual install folders                                                                                                                                                                                                                                                                                                                                                                                         |
| `CAW_NO_PROMPT`     | none                | any value: the batch files never pause or ask a question (`stop.bat` then exits 3 when terminal sessions are live)                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `CAW_GRANT`         | none                | the bearer of a script grant of agent control, read by the `term` commands only. A person creates the grant in the app window, which shows the bearer once. It is a secret: keep it out of files, logs and command lines ([agent-control.md](agent-control.md), [ADR 0119](decisions/0119-caw-term-cli.md))                                                                                                                                                                                                                          |

### Set in every terminal session (not read by the app)

| Name           | Value                                              |
| -------------- | -------------------------------------------------- |
| `CAW_ENV`      | `1`: the process runs inside a terminal of the app |
| `CAW_TERMINAL` | the name of the terminal session                   |

Both replace a value inherited from the server. They are a hint for scripts and skills, never an authorization signal: any process of the user can set them ([ADR 0115](decisions/0115-child-environment-and-the-session-marker.md)). Where `CAW_TERMINAL` is set the command line refuses `open --print`, `start --print`, `stop`, `restart`, `config set`, `autostart enable`, `autostart disable` and `term pause` (exit 26). That guards against accidents only: `env -u CAW_TERMINAL` removes it ([ADR 0119](decisions/0119-caw-term-cli.md)).

A session does not get these variables of the server, unless `terminal.envKeep` names them: `CLAUDE_CODE_*`, `CLAUDECODE`, `CLAUDE_SESSION_ID`, `CAW_HOOK_DISABLE`, `MCS_HOOK_DISABLE`, `NO_COLOR`, `FORCE_COLOR`, and what the terminal that started the server says about itself (`WT_SESSION`, `WT_PROFILE_ID`, `ITERM_SESSION_ID`, `TERM_SESSION_ID`, `KITTY_WINDOW_ID`, `WEZTERM_PANE`, `TMUX`, `TMUX_PANE`, `TERM_PROGRAM_VERSION`). On Windows the names match in any case. `CAW_GRANT`, the bearer of a grant of agent control, is never inherited, also when `terminal.envKeep` names it ([ADR 0116](decisions/0116-agent-control-through-human-approved-grants.md), I11). `TERM`, `COLORTERM`, `TERM_PROGRAM` and `NoDefaultCurrentDirectoryInExePath` are set by the app.

### Every variable the code reads

<!-- generated by scripts/gen-docs.mjs: env-vars; do not edit -->

| Name                                           | Scope   | Read by                                                                                                                                                                                                                   |
| ---------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CAW_DEBUG` (also `MCS_DEBUG`)                 | runtime | `runtime/packages/cli/src/main.ts`, `skills/claude-agent-workspace/scripts/caw.mjs`                                                                                                                                       |
| `CAW_ENV`                                      | runtime | `runtime/packages/engine/src/terminal/env.ts`                                                                                                                                                                             |
| `CAW_FS_WATCH` (also `MCS_FS_WATCH`)           | runtime | `runtime/packages/engine/src/platform/watch-hint.ts`                                                                                                                                                                      |
| `CAW_GRANT`                                    | runtime | `runtime/packages/engine/src/terminal-control/client.ts`                                                                                                                                                                  |
| `CAW_HOME` (also `MCS_HOME`)                   | runtime | `runtime/packages/shared/src/protocol/routes.ts`, `skills/claude-agent-workspace/scripts/mcs-hook.mjs`                                                                                                                    |
| `CAW_HOOK_DISABLE` (also `MCS_HOOK_DISABLE`)   | runtime | `runtime/packages/cli/src/hook/main.ts`, `runtime/packages/engine/src/external/launch-claude.ts`, `skills/claude-agent-workspace/scripts/mcs-hook.mjs`                                                                    |
| `CAW_LAUNCHER_MODE` (also `MCS_LAUNCHER_MODE`) | runtime | `skills/claude-agent-workspace/scripts/caw.mjs`                                                                                                                                                                           |
| `CAW_LNK_ARGS`                                 | runtime | `runtime/packages/engine/src/ops/autostart.ts`                                                                                                                                                                            |
| `CAW_LNK_DESC`                                 | runtime | `runtime/packages/engine/src/ops/autostart.ts`                                                                                                                                                                            |
| `CAW_LNK_PATH`                                 | runtime | `runtime/packages/engine/src/ops/autostart.ts`                                                                                                                                                                            |
| `CAW_LNK_TARGET`                               | runtime | `runtime/packages/engine/src/ops/autostart.ts`                                                                                                                                                                            |
| `CAW_LNK_WORKDIR`                              | runtime | `runtime/packages/engine/src/ops/autostart.ts`                                                                                                                                                                            |
| `CAW_LOG_LEVEL` (also `MCS_LOG_LEVEL`)         | runtime | `runtime/packages/engine/src/config/resolve.ts`                                                                                                                                                                           |
| `CAW_NODE_PATH`                                | runtime | `start.bat`, `stop.bat`, `install-skill.bat`                                                                                                                                                                              |
| `CAW_NO_PROMPT`                                | runtime | `start.bat`, `stop.bat`, `install-skill.bat`                                                                                                                                                                              |
| `CAW_REAL_CLAUDE`                              | test    | `runtime/packages/engine/test/link-real-claude.live.test.ts`, `runtime/packages/cli/test/evals/lib/guard.ts`, `runtime/packages/cli/test/evals/paper.live.test.ts`, `runtime/packages/cli/test/evals/probes.live.test.ts` |
| `CAW_REAL_CLAUDE_PROMPT`                       | test    | `runtime/packages/engine/test/link-real-claude.live.test.ts`                                                                                                                                                              |
| `CAW_REAL_CLAUDE_TRUST`                        | test    | `runtime/packages/engine/test/link-real-claude.live.test.ts`                                                                                                                                                              |
| `CAW_TERMINAL`                                 | runtime | `runtime/packages/engine/src/terminal/env.ts`, `runtime/packages/cli/src/main.ts`                                                                                                                                         |
| `CLAUDE_CONFIG_DIR`                            | runtime | `runtime/packages/engine/src/ingest/transcripts/discovery.ts`                                                                                                                                                             |
| `MCS_BUILD_ID`                                 | dev     | `runtime/packages/web/vite.config.ts`                                                                                                                                                                                     |
| `MCS_DEV_API`                                  | dev     | `runtime/packages/web/vite.config.ts`                                                                                                                                                                                     |
| `MCS_E2E_CLAUDE`                               | test    | `runtime/packages/engine/test/real-provider.int.test.ts`                                                                                                                                                                  |
| `MCS_NATIVE_TARBALLS`                          | dev     | `runtime/scripts/native-stage.mjs`                                                                                                                                                                                        |
| `MCS_PERF_FACTOR`                              | test    | `runtime/packages/cli/test/hook.int.test.ts`                                                                                                                                                                              |
| `MCS_PW_CHANNEL`                               | test    | `runtime/packages/web/e2e/qa/playwright.config.ts`                                                                                                                                                                        |
| `MCS_SHOTS_DIR`                                | test    | `runtime/packages/web/e2e/qa/global-setup.ts`                                                                                                                                                                             |
| `MCS_SHOTS_LOCALES`                            | test    | `runtime/packages/web/e2e/qa/global-setup.ts`                                                                                                                                                                             |
| `MCS_SHOTS_MODE`                               | test    | `runtime/packages/web/e2e/qa/global-setup.ts`                                                                                                                                                                             |
| `MCS_SHOTS_THEMES`                             | test    | `runtime/packages/web/e2e/qa/global-setup.ts`                                                                                                                                                                             |
| `MCS_SHOTS_VIEWPORTS`                          | test    | `runtime/packages/web/e2e/qa/global-setup.ts`                                                                                                                                                                             |
| `MCS_SHOTS_VIEWS`                              | test    | `runtime/packages/web/e2e/qa/global-setup.ts`                                                                                                                                                                             |
| `MCS_TEST`                                     | test    | `runtime/packages/engine/src/runtime/test-hooks.ts`, `runtime/packages/engine/src/hooks/installer/apply.ts`, `runtime/packages/engine/src/platform/elevation.ts`                                                          |
| `MCS_TEST_BOOT_HANG`                           | test    | `runtime/packages/engine/src/runtime/test-hooks.ts`                                                                                                                                                                       |
| `MCS_TEST_CASES`                               | test    | `runtime/packages/engine/src/lifecycle/properties.test.ts`                                                                                                                                                                |
| `MCS_TEST_FAKE_TERMINALS`                      | test    | `runtime/packages/engine/src/runtime/test-hooks.ts`                                                                                                                                                                       |
| `MCS_TEST_FOLDER_PICKER`                       | test    | `runtime/packages/engine/src/runtime/test-hooks.ts`                                                                                                                                                                       |
| `MCS_TEST_IGNORE_CONTROL`                      | test    | `runtime/packages/engine/src/runtime/test-hooks.ts`                                                                                                                                                                       |
| `MCS_TEST_INIT_CRASH`                          | test    | `runtime/packages/engine/src/runtime/test-hooks.ts`                                                                                                                                                                       |
| `MCS_TEST_OPEN_FILE`                           | test    | `runtime/packages/engine/src/runtime/test-hooks.ts`                                                                                                                                                                       |
| `MCS_WEB_DEV_PORT`                             | dev     | `runtime/packages/web/vite.config.ts`                                                                                                                                                                                     |
| `MCS_WEB_PREVIEW_PORT`                         | dev     | `runtime/packages/web/vite.config.ts`                                                                                                                                                                                     |

<!-- /generated -->

## Safe change procedure (for an agent)

1. `inspect --task <slug>`: read the effective configuration, its provenance and the last audit entries.
2. `configure --task <slug> --set KEY=JSON ... --reason "why"` (add `--dry-run` first when unsure; `--decision TEXT` or
   `decide` records a decision).
3. `check --task <slug>`, then `restart --task <slug>` and `verify --task <slug>`.
4. Report what changed and what did not.

## Schema versions

`schema_version` 1 is the only supported version of `config.json`, `runtime.json` and `task.json`. Another or a missing version
stops with an explicit error and the file is left as is.

## Invariants

- Every key of the program appears in this page, and the generated tables match the code
  (`runtime/tests/tooling/gen-docs.test.ts`).
- Every configuration pattern is compiled by one function with fixed flags
  (`runtime/packages/engine/src/regex/compile.test.ts`).
- A time format outside the subset is refused when the configuration is read
  (`runtime/packages/engine/src/platform/time-format.test.ts`).
- A rejected change writes nothing (`runtime/packages/engine/src/ops/config.test.ts`).

## Safe to change independently

The examples and their numbers.

## Change together

A key: the catalogue in `runtime/packages/shared/src/config/`, `runtime/packages/engine/src/config/`, this page
(`npm run docs:gen`) and `reference/configuration.md` of the skill.
