# Operations

Running the app and the monitor tasks day to day: state, health, recovery, backup, cleanup, upgrade and removal.

Applies to: 4.x

Read next: [troubleshooting.md](troubleshooting.md), [configuration.md](configuration.md), [cli.md](cli.md)

`caw` stands for `node "<skill folder>/scripts/caw.mjs"` ([install.md](install.md#the-caw-command)).

## What runs where

|                  | The app                                               | A monitor task                               |
| ---------------- | ----------------------------------------------------- | -------------------------------------------- |
| How many         | one per user                                          | one per task, per repository                 |
| Workspace        | `instances/user/` in the per-user folder (`CAW_HOME`) | `<repository>/.claude/monitor/tasks/<slug>/` |
| First port       | 7690                                                  | 8765 (the next free one is used when busy)   |
| Acts on sessions | only on the terminals it started                      | never: read-only                             |
| Sign-in          | access code for the terminals and transcript text     | none                                         |

Each is one Node process with its own SQLite database (`data/monitor.db`), its logs (`logs/`) and a `state.json` while it
runs (process id, address, port). The command line talks to it over a local control channel (a named pipe, or a Unix
socket) and over HTTP on `127.0.0.1`. The app refuses to start from an elevated (Administrator) terminal.

## Start, stop, check

| Task                                     | The app       | A monitor task              |
| ---------------------------------------- | ------------- | --------------------------- |
| Start in the background                  | `caw start`   | `caw start --task <slug>`   |
| Stop                                     | `caw stop`    | `caw stop --task <slug>`    |
| Load new code or configuration           | `caw restart` | `caw restart --task <slug>` |
| State                                    | `caw status`  | `caw status --task <slug>`  |
| The server answers with valid data       | `caw verify`  | `caw verify --task <slug>`  |
| Check the installation and the workspace | `caw doctor`  | `caw doctor --task <slug>`  |
| Run in the foreground to see errors      | `caw serve`   | `caw serve --task <slug>`   |

Starting what already runs reports it and starts nothing. `stop` checks that the recorded process is this program before it
ends it; a stale record is removed and nothing is killed. `stop` and `restart` of the app exit 3 while terminal sessions are
live; `--force` ends them.

`caw instances list` lists the tasks of a repository with state, address, process id, version and whether they are
outdated. `caw diagnostics --task <slug>` writes a report that holds no transcript text or configuration strings, for a bug
report.

## Health

`status` and `verify` answer from the running process. The page under Settings, Health, and `GET /api/v3/health` show the
same report: the runtime (version, code stamp, `outdated`, memory), the database (size, free disk, last error), the
ingestion (transcripts and hooks) and the open alerts.

| Health     | Means                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------- |
| `ok`       | ingestion is fine and no critical alert is open                                                 |
| `degraded` | ingestion is not `ok` (it may only be unknown, just after a start), or a critical alert is open |
| `error`    | the database cannot be written, or ingestion is down                                            |

The ingestion part has its own state: `ok`, `degraded`, `stalled` (a backlog waits to be stored), `down` or `unknown`. Its
reason codes:

| Code                        | Means                                                  | What to do                                                           |
| --------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------- |
| `TRANSCRIPTS_NOT_FOUND`     | no transcripts folder                                  | `doctor`; see [troubleshooting.md](troubleshooting.md)               |
| `IMPORT_LAG`, `BACKFILLING` | the import is behind, or still reading older parts     | wait; `BACKFILLING` is information only                              |
| `IMPORT_ERRORS`             | some records could not be read or stored               | `errors --task <slug>`; for `PERSIST_FAILED` see `db reimport` below |
| `SPOOL_BACKLOG`             | hook events wait in the spool                          | wait, or restart the monitor                                         |
| `DB_ERROR`                  | the database cannot be written                         | free disk space; see [Recovery](#recovery)                           |
| `HOOKS_NOT_INSTALLED`       | hooks are off (information only)                       | nothing: hooks are optional                                          |
| `HOOKS_FAILING`, `HOOK_GAP` | installed hooks do not deliver                         | `caw hooks verify --task <slug>`                                     |
| `PROVIDER_SILENT`           | no Claude Code activity for a while (information only) | nothing                                                              |
| `EVENT_LOOP_SLOW`           | the server is busy                                     | wait; check the load of the machine                                  |
| `INGEST_HEALTH_PARTIAL`     | part of the report could not be computed               | restart the monitor                                                  |

Three things are separate and must not be read as one: the state of a session, the health of the monitor and how fresh the
page is. A stale page says so.

## Recovery

`doctor` names the problem and prints a `fix:` line. Every destructive command plans first
([cli.md](cli.md#writing-needs-a-confirmation)); try it on a copy of the workspace if the data matters.

| Situation                                          | How it shows                                                                       | What to do                                                                                                    |
| -------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| A process ended without cleaning up                | `status` shows a stale state file (`probe: stale`), `doctor` warns `state.current` | `caw stop --task <slug>` removes it, or just `start`                                                          |
| The port is busy                                   | `start` prints another port                                                        | nothing; `server.portScan` sets how many ports are tried. With none free, `start` fails with `PORT_EXHAUSTED` |
| Running code is older than the files               | `status` shows `outdated: true`                                                    | `restart`                                                                                                     |
| The database is older than the program             | `start` fails with `DB_UPGRADE_REQUIRED`                                           | `caw upgrade --task <slug> --yes --restart`                                                                   |
| The database is newer than the program             | `start` fails with `DB_NEWER_THAN_RUNTIME`                                         | use a program at least as new; nothing converts it back. A backup made by the older program can be restored   |
| A migration failed                                 | `upgrade` or `db migrate` reports the error                                        | the backup made before it is in `data/backups/`: restore it, then report the error                            |
| The database is corrupt, with a backup             | `start` fails with `DB_ERROR`, `doctor` fails `database.integrity`                 | stop, `backup list`, `backup restore --id <id> --yes`                                                         |
| The database is corrupt, without a backup          | the same                                                                           | `caw db rebuild --task <slug> --yes --confirm <slug>`, then `start`                                           |
| Records were lost (`PERSIST_FAILED` in the errors) | tool calls missing                                                                 | stop, `caw db reimport --task <slug>`, then with `--yes`                                                      |
| A workspace was copied or renamed                  | `instances list` shows the same identity twice                                     | stop, `caw instances repair --task <slug>`, then with `--yes`                                                 |
| Spooled hook events must be read again             | events missing after a crash                                                       | `caw ingest replay --task <slug>`, then with `--yes`                                                          |

**What a rebuild keeps.** `db rebuild` moves the database into a backup. The next start creates a new one and imports again
from the transcripts inside `import.lookbackHours` and from the hook spool that is still retained. Older hook-only evidence,
alert history and the change log are lost from the new database; the old one can be restored.

## Backup and restore

```bash
caw backup --task <slug> --label "before a change"    # works while the monitor runs
caw backup list --task <slug> --verify                # re-reads every file and checks its sha256
caw stop --task <slug>
caw backup restore --task <slug> --id <backup id>     # a dry run: checks the backup
caw backup restore --task <slug> --id <backup id> --yes
```

A backup is a folder in `data/backups/` with a manifest, the database and copies of the identity and configuration files.
`restore` needs the monitor stopped, checks the manifest, the sums and the identity, first makes a `pre-restore` backup, and
replaces the database only. `config.json`, `task.json` and the audit trail are yours and are never restored
(`--include-runtime-config` also brings back `runtime.json`). `backup.keep` (default 5) bounds how many are kept. The app
has the same commands with `--user`.

## Export

```bash
caw export --task <slug> --out sessions.ndjson --since 7d
```

One JSON object per line. Metadata only, unless `--include-content` adds transcript text (the file is then confidential).
`--redaction strict` also drops labels, summaries, paths and branches.

## Cleanup

```bash
caw cleanup --scope logs --task <slug>                # the plan
caw cleanup --scope logs --task <slug> --yes          # the deletion
```

| Scope            | Removes                                                                                  | Needs                                      |
| ---------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------ |
| `stale-state`    | `state.json` of a gone process, tokens, temporary files                                  |                                            |
| `init-leftovers` | folders of an interrupted `init`                                                         | no `--task`                                |
| `logs`           | rotated logs and old diagnostics reports (older than 30 days, `--older-than`)            |                                            |
| `backups`        | backups beyond `--keep` (never the newest `upgrade` or `db-rebuild` one)                 |                                            |
| `spool`          | hook spool segments already read                                                         | the monitor stopped                        |
| `data`           | sessions and timeline rows by age (`--older-than` or the retention keys), after a backup | the monitor stopped and `--confirm <slug>` |

No scope removes a whole workspace, follows a link or touches a transcript.

## Retention

The change log, the ingestion errors, resolved alerts and reconciliation records are trimmed automatically
(`retention.changesMaxAgeHours`, `retention.changesMaxRows`, `retention.ingestErrorsMaxRows`,
`retention.resolvedAlertsDays`, `retention.instanceReconciliationsDays`). Sessions and timeline rows are kept until
`cleanup --scope data` removes them; `retention.sessionsDays` and `retention.eventsDays` give it a default age. All keys and
defaults: [configuration.md](configuration.md#every-key).

## Upgrade

1. Stop, install, start: see [install.md](install.md#update).
2. A monitor or app that still runs the old code shows `outdated: true`: `restart` it.
3. A task whose database or identity file must change: `caw upgrade --task <slug>` shows the plan, `--yes` backs up and
   applies it, `--restart` stops and starts the monitor around it. `db migrate` applies database migrations alone.
4. After a plugin update the plugin folder has a new path: register MCP servers again, run `caw autostart enable` again if
   you use it, and fix your own shortcuts.

## Logs

Each workspace has `logs/boot.log` (output of the start) and `logs/runtime.log` (rotated at 10 MiB, five old files). The
level is `error`, `warn`, `info` (default) or `debug`: the key `logLevel`, the variable `CAW_LOG_LEVEL`, or
`start --log-level`. `CAW_DEBUG=1` adds stacks to launcher and command line errors. Logs are designed to hold no transcript
text; read a log before you share it.

## Hooks and MCP

Both are optional and off by default. Hooks give live events without waiting for the next transcript read; they change a
Claude Code settings file, which affects every session that reads it, including running ones, so nothing installs them
without your agreement.

```bash
caw hooks install                        # a dry run: the file, the entries and the script copy
caw hooks install --yes                  # writes them into <repository>/.claude/settings.local.json
caw hooks enable --task <slug>           # routes events to one task; never writes a settings file
caw hooks verify --task <slug>
caw hooks disable --task <slug>
caw hooks uninstall --yes
```

`--scope user` writes your user settings instead: use it only if that is what you agreed to. The entries run a stable copy
of the script in the per-user folder with the Node executable of the time of the install: after a Node upgrade that moves
it, run `hooks install --yes` again. The MCP server: [mcp.md](mcp.md).

## Uninstall

1. Stop: `caw stop`, and `caw stop --task <slug>` for each task that runs.
2. Undo what you turned on: `caw autostart disable`, `caw hooks uninstall --yes` (add `--scope user` if you installed
   there), and `claude mcp remove caw-<slug>` for each registered server.
3. Remove the program: `claude plugin uninstall agent-workspace@agent-workspace`, or `node install.mjs --uninstall` from a
   checkout, and delete a `caw.cmd` that `install-skill.bat` wrote.
4. The data stays until you delete it: the per-user folder (`CAW_HOME`; the app's workspace, route files, settings
   backups) and each `<repository>/.claude/monitor/tasks/<slug>/`. Transcripts belong to Claude Code and are not part of it.

## Invariants

- `stop` ends a process only after it verified that it is this instance's own
  (`runtime/packages/engine/src/ops/lifecycle.test.ts`).
- A restore needs a stopped instance and makes a `pre-restore` backup first
  (`runtime/packages/engine/src/ops/backup.test.ts`).
- Cleanup deletes nothing without `--yes` and never follows a link
  (`runtime/packages/engine/src/ops/cleanup.test.ts`).
- A database of a newer program is refused, not changed (`runtime/packages/engine/src/db/open.test.ts`).
- Logs rotate and keep a bounded number of files (`runtime/packages/engine/src/log/logger.test.ts`).

## Safe to change independently

Log retention, the port of a task, the panels of a task.

## Change together

A state or health code: the health schema in `runtime/packages/shared/src/api/health.ts`, this page and the message
catalogues of the web page.
