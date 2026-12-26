# Claude Agent Workspace

[Tiếng Việt](README.vi.md)

Claude Agent Workspace (CAW) is a local web app for Claude Code on one person's machine: a real `claude` terminal for every
session you start in it, and a read-only monitor of every Claude Code session on the machine, on a page served from
`127.0.0.1`. The terminals are Windows only; the monitor also runs on Linux and macOS. It is the successor of the Session
monitor ([upgrading](#upgrading-from-session-monitor)).

The monitor reads the transcript files that Claude Code writes while it runs and keeps a small metadata database. It never
starts, stops or changes a session; only the terminals act, and only on the sessions the app started itself. A Claude Code
skill, a plugin, an MCP server and hooks are optional integrations: the app needs none of them.

## Screenshots

The pictures show a monitor task on made-up demo data: every session, label and figure in them is invented.

![The Overview page: how many sessions work, which need attention, what runs now and the panels of the task](docs/images/overview.png)

The Overview page: how many sessions work, which need attention, what runs now, and the panels of the task.

![The list of sessions in the dark theme, each with its state and how that state is known](docs/images/sessions-dark.png)

The session list in the dark theme. A dashed badge is a state that is inferred, not observed.

![A session page with its state, tokens, errors and transcript](docs/images/session-transcript.png)

A session: state, tokens, errors and the transcript, which is read from the file when you open it.

## What it does

### Workspace: sessions in the browser

There is one app per user. It lists your projects and their sessions with their state and starts `claude` in a folder you
choose ("New session", or "Other folder..." for one that is not listed). This is the only part that acts, and it writes to
and ends only the processes it started itself. The terminals work on Windows (x64; arm64 is built but untested).

- **Terminals.** Closing the browser tab leaves a session running; opening the app again replays the end of its output (1 MiB
  by default). "Stop session" asks before it ends one. A monitored session can be resumed in a terminal of the app, or opened
  in Windows Terminal.
- **Attention.** A "Needs you" strip, a count in the tab title, a dot on the tab icon and, if you turn it on, a system
  notification with a fixed text tell you which session is blocked, failed or done ([docs/attention.md](docs/attention.md)).
- **Scripts.** `events` prints the changes of the sessions and `wait` blocks until one needs you, ends its turn or is proven
  complete. Both only read ([docs/watching.md](docs/watching.md)).
- **Typing.** Shift+Enter adds a line without sending the prompt
  ([ADR 0110](docs/decisions/0110-terminal-input-contract.md) says what is still to be confirmed by hand), and copy and paste
  work on non-Latin keyboard layouts.
- **Environment.** A session does not inherit the identity of the terminal that started the app. It gets `CAW_ENV` and
  `CAW_TERMINAL`, a hint for tools and never an authorization. The app refuses to start from an elevated (Administrator)
  terminal.
- **Restore.** After a stop, a restart or a reboot the app lists the conversations that were open and offers to resume them.
  Nothing starts by itself ([docs/session-restore.md](docs/session-restore.md)).
- **Agent control.** Off at every start. When you turn it on and create a grant, a script or a session can start, prompt and
  wait for other sessions with `term`, inside budgets and with an audit. It does not protect a session from a
  prompt-injected agent that runs inside a terminal of the app ([docs/agent-control.md](docs/agent-control.md)).

### Layouts

The Workspace page draws a layout: which panels stand where and with which settings. Customization is off until you turn it
on in the **Layouts** menu; then your resizes are kept, you can switch and undo, and an agent can propose a change that you
preview, apply or reject. No layout can start, stop or type into a terminal ([docs/customization.md](docs/customization.md)).

### Monitor

- **Sessions.** Interactive sessions, `claude -p` runs, subagents and workflows, labelled by `session_rules`, each with its
  state and the evidence for it (observed or inferred, and how sure). A quiet session is never reported as finished: only
  external evidence (a finished daemon job, or a finished attempt of a chain log) completes a session.
- **Tokens.** Deduplicated by message id, cache reads shown separately, with lower-bound and partial markers; by session,
  model, day and tool, with a cost estimate.
- **Pages.** Overview, Sessions, Session detail, Activity, Tasks, Analytics, Search over all transcripts and Settings with
  health. They follow live through server-sent events and show when their data is stale.
- **Your own panels.** The Workspace page is laid out as a document that you or an agent can change; only you apply a
  change, in the browser. A data panel adds a table, a list or figures over data the monitor already has, without code
  ([docs/customization.md](docs/customization.md), [docs/data-panels.md](docs/data-panels.md)). It is off until you turn it on.
- **Panels, alerts and export.** Git, machine, Docker, log, ledger and chain log panels, alert rules, `export` to an
  `.ndjson` file (metadata only unless asked) and retention through `cleanup`.
- **Monitor tasks.** Besides the app, a repository can have its own monitor: one process, one database and one identity per
  task, read-only, without any terminal.

### Themes and languages

A dark theme and a warm light theme (or the one of the system), and the page in English or Vietnamese.

### Command line `caw`

The command is `caw`; `mcs`, its old name, still works through every 5.x release. `caw help` lists the commands
([below](#commands)) and `caw help <command>` their options.

### Optional integrations

- **Claude Code skill and plugin.** Lets an agent start, check and monitor the app and its tasks for you
  ([SKILL.md](skills/claude-agent-workspace/SKILL.md)). The skill never creates, types into or ends a terminal session, except through `term` under a grant you created.
- **MCP server.** `caw mcp --task <slug>` offers the data of a task to Claude Code over stdio, read-only. The tools that read
  transcript text are off unless you pass `--include-text`, because transcript text is untrusted data.
  `caw mcp --task <slug> --print-config` prints the registration command and changes nothing.
- **Hooks.** Live events without waiting for the next transcript read. They change a Claude Code settings file, which affects
  every session that uses it, so nothing installs them by default:

```bash
caw hooks install                 # shows the settings file and the entries; on a terminal it then asks, elsewhere nothing is written
caw hooks install --yes           # writes them without asking
caw hooks enable --task <slug>    # routes events to one task (never writes a settings file)
caw hooks verify --task <slug>    # settings file, paths, handler version, route file and a synthetic probe
caw hooks uninstall --yes
```

## Requirements

- Node.js 22.22 or newer (tested on 22, 24 and 26). Nothing else: no compiler, no Python, no `npm install`, no build.
- Windows, macOS or Linux (glibc), x64 or arm64. Alpine (musl) is best effort. Verified results per platform:
  [docs/platform-support.md](docs/platform-support.md). There is no hosted CI: Linux is tested locally in Docker, Windows by
  hand, and macOS is not verified automatically.
- The terminals need Windows 10 1809 or newer, and `claude` on the `PATH`. They are verified on x64; the arm64 files ship but
  have not run on ARM64 hardware. On other systems the monitor works and the page says that the terminal is not supported on
  this OS.

## Install

### A. From a checkout

```bash
git clone https://github.com/HaAnhTun/monitoring-claude-sessions claude-agent-workspace
```

There is no build step: the built program is committed. On Windows, run `start.bat` in the checkout. Elsewhere run
`node skills/claude-agent-workspace/scripts/caw.mjs start`.

To also install the skill into your Claude Code skills folder, run `install-skill.bat` (Windows; a plain run can also write
`caw.cmd`, so that `caw` works in any terminal) or the installer:

```bash
cd claude-agent-workspace
node install.mjs                  # into <CLAUDE_CONFIG_DIR or ~/.claude>/skills/claude-agent-workspace
node install.mjs --project <dir>  # or into <dir>/.claude/skills/claude-agent-workspace
```

`--dry-run` prints what it would do, `--force` replaces an install made by the script, `--uninstall` removes it,
`--dest <dir>` picks another skills folder. `node install.mjs --help` lists the options.

### B. Claude Code plugin

In Claude Code:

```text
/plugin marketplace add HaAnhTun/monitoring-claude-sessions
/plugin install agent-workspace@agent-workspace
```

The plugin contains the skill and the program it runs. It installs no hooks and registers no MCP server.

## Quick start

In the commands below `caw` stands for `node skills/claude-agent-workspace/scripts/caw.mjs`, run from a checkout. If
`install-skill.bat` wrote `caw.cmd` for you, type it as it is. You can also ask Claude Code to "start the Claude Agent
Workspace" or to "monitor my running sessions".

```bash
caw start            # starts the app in the background and opens the browser with a one-time access code
caw status           # address, pid, live terminals, autostart
caw open             # opens the page again with a new code, starting the app when needed
caw stop             # refuses while terminals are live; --force ends them
```

`start.bat` and `stop.bat` do the same as `caw start` and `caw stop`. In the page, choose a folder and "New session".

The app does not come back by itself after a restart of the machine or a new logon: run `start.bat` or `caw open`. To start
it at every sign-in instead (Windows, off by default):

```bash
caw autostart enable
caw autostart status
caw autostart disable
```

A monitor task watches one repository. Run these commands from that repository, or pass `--repo PATH`:

```bash
caw init --name "Nightly build"                 # creates .claude/monitor/tasks/nightly-build/ (or reuses it)
caw configure --task nightly-build --reason "only the build sessions" \
  --set 'session_rules=[{"match":"STEP=([A-Z0-9]+)","label":"build step {1}"}]'
caw start --task nightly-build                  # prints the URL, for example http://127.0.0.1:8765
caw verify --task nightly-build                 # the running monitor answers with valid data
caw status --task nightly-build                 # URL, pid, uptime, sessions by state
caw stop --task nightly-build
```

When something is wrong, `caw doctor` (the app) or `caw doctor --task <slug>` checks it and prints a `fix:` line for each
problem. See [docs/troubleshooting.md](docs/troubleshooting.md).

## Commands

Without `--task`, `--repo` or `--root`, the commands `start`, `stop`, `restart`, `status`, `serve`, `verify`, `doctor`,
`check`, `events` and `wait` act on the app. `open`, `autostart`, `config get` and `config set` belong to the app. Every
other command acts on a task, or on the app with `--user`. Every command takes `--json` for one machine-readable document.

| Command                 | What it does                                                                    |
| ----------------------- | ------------------------------------------------------------------------------- |
| `caw start`             | start the app (or a task monitor) in the background                             |
| `caw stop`              | stop it; the app refuses while terminals are live unless `--force`              |
| `caw restart`           | stop and start again, which loads new code                                      |
| `caw status`            | address, pid, uptime; for the app also live terminals and autostart             |
| `caw open`              | open the app in the browser; `--print` gives a login link instead               |
| `caw serve`             | run in the foreground                                                           |
| `caw verify`            | check that the running server answers with valid data                           |
| `caw doctor`            | check Node, the runtime, the Claude home, the workspace and the port            |
| `caw check`             | check what the app needs, or validate the configuration of a task               |
| `caw autostart enable`  | start the app at sign-in (Windows only)                                         |
| `caw autostart disable` | remove that                                                                     |
| `caw autostart status`  | show whether the app starts at sign-in                                          |
| `caw config get`        | show the value and the source of a setting of the app                           |
| `caw config set`        | change a setting of the app                                                     |
| `caw events`            | print the changes of the sessions as lines                                      |
| `caw wait`              | wait until a session reaches a condition                                        |
| `caw customize`         | print the guide, the panel types and the schemas for changing the layout        |
| `caw layout`            | look at the layout and stage a change that you apply in the browser             |
| `caw term`              | agent control: start, prompt, wait for and read sessions under a grant          |
| `caw discover`          | show the transcripts, recent sessions, log candidates and tasks of a repository |
| `caw init`              | create a task workspace, or reuse the existing one                              |
| `caw inspect`           | show the effective configuration and the runtime state of a task                |
| `caw configure`         | change the configuration of a task (validated and audited)                      |
| `caw decide`            | record a decision of a task                                                     |
| `caw audit`             | check task workspaces                                                           |
| `caw instances list`    | list the tasks of a repository with state and version                           |
| `caw instances repair`  | give a copied or renamed workspace a new identity                               |
| `caw sessions list`     | list the sessions of a task                                                     |
| `caw sessions show`     | show one session with its evidence, tokens and agents                           |
| `caw usage`             | token usage by model, session, day or tool                                      |
| `caw errors`            | recent errors of a task                                                         |
| `caw export`            | write the data of a task to an `.ndjson` file                                   |
| `caw verify-completion` | check from observed evidence whether a run finished                             |
| `caw diagnostics`       | write a redacted report that is safe to share                                   |
| `caw hooks install`     | install the hook entries (dry run unless `--yes`)                               |
| `caw hooks uninstall`   | remove them (dry run unless `--yes`)                                            |
| `caw hooks status`      | show where hooks are installed                                                  |
| `caw hooks verify`      | check the hook installation                                                     |
| `caw hooks enable`      | route hook events to a task                                                     |
| `caw hooks disable`     | stop routing them                                                               |
| `caw ingest replay`     | read the hook spool of a task again                                             |
| `caw mcp`               | run the read-only MCP server of a task, or print how to register it             |
| `caw backup`            | back up the database and the reference files of a task                          |
| `caw backup list`       | list the backups                                                                |
| `caw backup restore`    | restore the database from a backup                                              |
| `caw upgrade`           | upgrade a task to this runtime, with a backup first                             |
| `caw migrate-workspace` | convert task workspaces from before 4.0                                         |
| `caw config migrate`    | migrate the configuration files to the newest schema                            |
| `caw db migrate`        | apply pending database migrations                                               |
| `caw db rebuild`        | rebuild the database from the sources on disk                                   |
| `caw db reimport`       | read the transcripts again to recover records                                   |
| `caw cleanup`           | delete stale state, old logs, backups or data                                   |
| `caw version`           | print the version, code stamp and Node version                                  |
| `caw help`              | show the commands, or the options of one                                        |

## Privacy and security

The threat model, with the test or file behind each claim, is [docs/security.md](docs/security.md).

- The server binds `127.0.0.1` only and checks the `Host` and `Origin` headers. That is a safeguard against other web pages,
  **not authentication**: anyone who can reach the port can read the page.
- The terminals are the exception: starting, typing into and ending a session need the one-time access code of this start
  of the app, or, for agent control while you have it on, the secret of a grant you created.
- Transcripts hold your prompts, file contents and possibly secrets. Never expose, forward or tunnel the port.
- The monitor is read-only: it never writes to transcripts or Claude Code settings. Its database holds metadata only;
  transcript text is read from the file when the page asks for it.
- No network access other than the loopback server; the page loads nothing from the internet.
- The access code travels in the fragment of the URL, works once and is exchanged for an HttpOnly cookie, which also guards
  the transcript text that the app serves. A login link is a password: it gives a terminal that runs `claude` with your
  rights.
- Terminal output is kept in memory only; the app writes it to no file and no database. `claude` itself records the
  conversation in its transcript.
- **What stays open to any local client**, also a program of another account. On the app: the session lists, project folders,
  first-prompt labels and working folders of all projects, the event list and monitor stream with short redacted summaries of
  tool input, and the effective configuration (put no secret into `terminal.args`). On a task monitor: everything it shows,
  transcript text included, because it has no sign-in.

## Upgrading from Session monitor

- The names changed (command `caw`, skill folder `claude-agent-workspace`, plugin `agent-workspace`, variables `CAW_*`). The
  old ones keep working through every 5.x release, and workspaces, databases and installed hooks need no conversion.
- The order is **stop, install, start**: stop the app and every task monitor, install the new version, then start them again.
- `node install.mjs` turns the old skill folder into a forwarding folder, so old hook entries and scripts keep working.
- Plugin users install `agent-workspace` and uninstall `session-monitor`.

Every step, and going back: [docs/migrating-from-session-monitor.md](docs/migrating-from-session-monitor.md).

### Workspaces made before 4.0

Version 4.0 reads JavaScript regular expressions only. A task workspace created by an older version (Python regex syntax such
as `(?P<name>...)`, no `instance.json`) is converted once:

```bash
caw stop --task <slug>
caw migrate-workspace --task <slug>            # dry run: shows what would change, writes nothing
caw migrate-workspace --task <slug> --apply    # backs up to data/backups/ first, then converts
```

## Configuration

The keys of the app and of a task, and the regular expression syntax, are in [docs/configuration.md](docs/configuration.md).
A task is changed with `caw configure --task <slug>`, the app with `caw config set` or `caw configure --user`, followed by
`caw restart`:

```bash
caw config set terminal.args '["--model","opus"]'
caw restart
```

The environment variables that change how the product runs. When both names are set, the `CAW_` name wins.

| Name                | Old name            | Meaning                                                            |
| ------------------- | ------------------- | ------------------------------------------------------------------ |
| `CAW_HOME`          | `MCS_HOME`          | per-user folder of the app, locks and route files                  |
| `CAW_LOG_LEVEL`     | `MCS_LOG_LEVEL`     | log level of the server                                            |
| `CAW_HOOK_DISABLE`  | `MCS_HOOK_DISABLE`  | `1`: the hook handler does nothing                                 |
| `CAW_FS_WATCH`      | `MCS_FS_WATCH`      | `0` turns the file change hint off                                 |
| `CAW_LAUNCHER_MODE` | `MCS_LAUNCHER_MODE` | `bundle` or `dev`: which program the launcher runs                 |
| `CAW_DEBUG`         | `MCS_DEBUG`         | `1` adds stacks to errors                                          |
| `CAW_NODE_PATH`     | none                | the `node.exe` that the `.bat` files run                           |
| `CAW_NO_PROMPT`     | none                | the `.bat` files never pause or ask                                |
| `CLAUDE_CONFIG_DIR` | none                | the Claude Code folder to read (Claude's own, default `~/.claude`) |

## Documentation

| You want to                       | Read                                                                                                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| install, update or remove it      | [docs/install.md](docs/install.md), [docs/platform-support.md](docs/platform-support.md)                                                                                         |
| run it for the first time         | [docs/quickstart.md](docs/quickstart.md), [docs/ui-guide.md](docs/ui-guide.md)                                                                                                   |
| change the settings               | [docs/configuration.md](docs/configuration.md), [docs/cli.md](docs/cli.md)                                                                                                       |
| run it every day and repair it    | [docs/operations.md](docs/operations.md), [docs/troubleshooting.md](docs/troubleshooting.md)                                                                                     |
| arrange the panels of the page    | [docs/customization.md](docs/customization.md), [docs/customization/store.md](docs/customization/store.md)                                                                       |
| use the terminals and the signals | [docs/attention.md](docs/attention.md), [docs/session-restore.md](docs/session-restore.md), [docs/watching.md](docs/watching.md), [docs/agent-control.md](docs/agent-control.md) |
| arrange the page, add panels      | [docs/customization.md](docs/customization.md), [docs/data-panels.md](docs/data-panels.md)                                                                                       |
| connect Claude Code               | [docs/mcp.md](docs/mcp.md), [docs/hooks.md](docs/hooks.md)                                                                                                                       |
| understand how it is built        | [docs/architecture.md](docs/architecture.md), [docs/data-model.md](docs/data-model.md), [docs/instance-isolation.md](docs/instance-isolation.md), [docs/api.md](docs/api.md)     |
| judge what it protects            | [docs/security.md](docs/security.md), [SECURITY.md](SECURITY.md)                                                                                                                 |
| change the code                   | [CONTRIBUTING.md](CONTRIBUTING.md), [docs/development.md](docs/development.md), [docs/testing.md](docs/testing.md), [docs/adr-index.md](docs/adr-index.md)                       |
| see what changed                  | [CHANGELOG.md](CHANGELOG.md), [docs/migrating-from-session-monitor.md](docs/migrating-from-session-monitor.md)                                                                   |

The documents are in English. This page also exists in Vietnamese, and the web page of the app has both languages.

## Development

The sources are an npm workspace in `runtime/` (TypeScript: `shared`, `engine`, `server`, `cli`, `web`, `testkit`). Users run the
committed bundle in `skills/claude-agent-workspace/bundle/`; developers build from the sources.

```bash
cd runtime
npm ci
npm run build          # TypeScript and the web UI
npm test               # unit, web, integration, isolation, resilience and security tests
npm run bundle         # rebuild the committed bundle
npm run bundle:check   # prove the committed bundle equals a fresh build
npm run docker:posix   # run the gates in throw-away Linux containers (needs Docker)
```

More: [docs/development.md](docs/development.md) and [docs/architecture.md](docs/architecture.md).

## Status and known limits

- Version 4.0.0 plus the work after it (see [CHANGELOG.md](CHANGELOG.md)).
- Linux is tested in Docker, Windows by hand; macOS is not verified automatically.
- The terminals are Windows only, and untested on ARM64.
- The Docker panel reports an error when the Docker daemon does not run; the other panels are unaffected.
- With hooks off the top bar can show the ingestion as down although transcript import works; this is a known display issue.
- A task monitor has no sign-in. What stays open on the app is listed under [Privacy and security](#privacy-and-security).

## License

[MIT](LICENSE.txt). Bundled third-party code: `skills/claude-agent-workspace/bundle/THIRD-PARTY-NOTICES.txt`.
