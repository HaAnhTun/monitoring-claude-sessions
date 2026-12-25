# Session monitor for Claude Code

[Tiếng Việt](README.vi.md)

A local, read-only monitor of Claude Code sessions with a web page. Claude Code writes every session (interactive sessions,
`claude -p` runs, subagents, workflows) to a transcript file while it runs. The monitor reads those files in place, keeps a small
metadata database per task and serves a dashboard on `127.0.0.1`: which sessions run, what they are doing, token use, and which
have finished when external evidence (a finished daemon job, or the attempts table of a chain log) says so. The monitoring
never starts, stops or changes a session; only the terminals of the Workspace (below) act, and only on their own sessions.

It ships as a Claude Code skill (`monitoring-claude-sessions`), so an agent can set it up for you, and as a plain command line.

## What it does

- **Sessions.** Reads transcripts in place (interactive sessions, `claude -p`, subagents, workflows), groups them into sessions,
  labels them with `session_rules` and shows the state of each one with its evidence (observed or inferred, and how sure). A quiet
  session is never reported as finished: only external evidence completes a session.
- **Tokens.** Deduplicated by message id, cache reads shown separately, with lower-bound and partial markers; by session, model, day
  and tool, with a cost estimate.
- **Web UI** (loopback, light and dark, English and Vietnamese): Overview (needs attention, running now, token figures and the
  Git, machine and ingestion panels), Sessions (quick filters, search, sorting, columns), Session detail (transcript, errors, agents,
  tokens and events tabs), Activity, Tasks (work item board), Analytics, Search over all transcripts, and Settings with health.
  It follows live through a server-sent event stream and shows when its data is stale.
- **Panels and completion evidence.** Git, machine (per OS), Docker, logs, ledger and chain log sources, and the attempts table of
  a chain log (`chain_log` and `attempts` in the configuration) as external evidence that a run really finished.
- **Search, analytics, alerts, export.** Transcript search, usage series, alert rules and their evaluation, and `export` to an
  `.ndjson` file (metadata only unless asked), with retention through `cleanup`.
- **Hooks (opt-in).** An installer for the Claude Code hook entries, per-task routing, a spool and `ingest replay`. Nothing is
  installed unless you run `hooks install --yes`.
- **MCP server (opt-in).** `mcs mcp` offers the same read-only data to Claude Code over stdio.
- **Command line.** Setup and operation (`init`, `configure`, `start`, `stop`, `restart`, `status`, `verify`, `doctor`,
  `instances`), data (`sessions list/show`, `usage`, `errors`, `events`, `wait`, `export`, `verify-completion`) and
  maintenance (`backup`,
  `upgrade`, `db migrate`, `db rebuild`, `db reimport`, `cleanup`, `config migrate`, `migrate-workspace`, `diagnostics`). Run `$MCS help`.
- **Isolation.** One process, one database and one identity per task; tasks never read or write each other's data.

## Workspace: sessions in the browser

Besides the task monitors there is one app per user, the Claude Agent Workspace, with real terminals in the page: it starts
`claude` in a folder you choose. This is the only part that acts, and it writes to and ends only the processes it started
itself. The terminals work on Windows (x64; arm64 is built but untested).

```bash
$MCS start            # starts the app and opens the browser with a one-time access code
$MCS open             # opens it again
$MCS stop             # refuses while sessions are live; --force ends them
```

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

## Requirements

- Node.js 22.22 or newer (tested on 22, 24 and 26). Nothing else: no compiler, no Python, no `npm install`, no build.
- Windows, macOS or Linux (glibc), x64 or arm64. Alpine (musl) is best effort. Verified results per platform:
  [docs/platform-support.md](docs/platform-support.md). There is no hosted CI: Linux is tested locally in Docker, Windows by
  hand, and macOS is not verified automatically.

## Install

### A. Claude Code plugin (recommended)

In Claude Code:

```text
/plugin marketplace add <repo-url>
/plugin install session-monitor@session-monitor
```

The plugin contains the skill only. It installs no hooks and registers no MCP server; both are opt-in (see below).

### B. Clone and run the install script

```bash
git clone <repo-url> session-monitor
cd session-monitor
node install.mjs                  # into <CLAUDE_CONFIG_DIR or ~/.claude>/skills/monitoring-claude-sessions
node install.mjs --project <dir>  # or into <dir>/.claude/skills/monitoring-claude-sessions
```

`--dry-run` prints what it would do, `--force` replaces an install made by the script, `--uninstall` removes it,
`--dest <dir>` picks another skills folder. `node install.mjs --help` lists the options.

## Quick start

Ask Claude Code to "monitor my running sessions", or use the launcher yourself. With install path B the launcher is
`~/.claude/skills/monitoring-claude-sessions/scripts/mcs.mjs` (a plugin install keeps the skill in Claude Code's plugin
cache; there the agent runs the launcher for you). Run the commands from the repository whose sessions you want to watch, or
pass `--repo PATH`.

```bash
MCS="node $HOME/.claude/skills/monitoring-claude-sessions/scripts/mcs.mjs"
$MCS init --name "Nightly build"                 # creates .claude/monitor/tasks/nightly-build/ (or reuses it)
$MCS configure --task nightly-build --reason "only the build sessions" \
  --set 'session_rules=[{"match":"STEP=([A-Z0-9]+)","label":"build step {1}"}]'
$MCS start --task nightly-build                  # prints the URL, for example http://127.0.0.1:8765
$MCS verify --task nightly-build                 # the running monitor answers with valid data
$MCS status --task nightly-build                 # URL, pid, uptime, sessions by state
$MCS stop --task nightly-build
```

`$MCS help` lists every command and `$MCS help <command>` its options. Other useful commands: `discover` (transcripts folder and
recent sessions), `inspect` (effective configuration), `check` (validate the configuration), `restart`, `instances list`, `sessions list`, `usage`.
Configuration keys and the regular expression syntax: [docs/configuration.md](docs/configuration.md).

## Upgrading from a workspace made before 4.0

Version 4.0 reads JavaScript regular expressions only. A task workspace created by an older version (Python regex syntax such as
`(?P<name>...)`, no `instance.json`) is converted once:

```bash
$MCS stop --task <slug>
$MCS migrate-workspace --task <slug>            # dry run: shows what would change, writes nothing
$MCS migrate-workspace --task <slug> --apply    # backs up to data/backups/ first, then converts
```

## Hooks (optional)

Hooks give the monitor live events without waiting for the next transcript read. They change a Claude Code settings file, which
affects every session that uses it, so nothing installs them by default:

```bash
$MCS hooks install                 # dry run: shows the settings file and the entries
$MCS hooks install --yes           # writes them (asks first on a terminal)
$MCS hooks enable --task <slug>    # route events to one task (writes the task's files, never a settings file)
$MCS hooks verify --task <slug>    # settings file, paths, handler version, route file and a synthetic probe
$MCS hooks uninstall --yes
```

The monitor works without hooks; they add events, and `hooks status` shows where they are installed.

## MCP server (optional)

```bash
$MCS mcp --task <slug> --print-config   # prints the `claude mcp add` command and the .mcp.json entry; changes nothing
```

`$MCS mcp --task <slug>` runs a read-only server over stdio. Tools that read transcript text are off unless you pass
`--include-text`, because transcript text is untrusted data.

## Status and known limits

- Version 4.0.0 plus the work after it (see [CHANGELOG.md](CHANGELOG.md)). The automated contract suite for responsive layout,
  keyboard and language, and the strict check that no literal text is left in the web sources, are not finished.
- Linux is tested in Docker, Windows by hand; macOS is not verified automatically.
- The Docker panel reports an error when the Docker daemon does not run; the other panels are unaffected.
- With hooks off the top bar can show the ingestion as down although transcript import works; this is a known display issue.
- The monitoring pages have no authentication; only the terminals need an access code (see Privacy and security).

## Doctor

`$MCS doctor [--task <slug>]` checks Node, the runtime, the Claude home and, with a task, the workspace, configuration,
database and port, and prints a `fix:` line for each problem. See [docs/troubleshooting.md](docs/troubleshooting.md).

## Development

The sources are an npm workspace in `runtime/` (TypeScript: `shared`, `engine`, `server`, `cli`, `web`, `testkit`). Users run the
committed bundle in `skills/monitoring-claude-sessions/bundle/`; developers build from the sources.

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

## Privacy and security

- The server binds `127.0.0.1` only and checks the `Host` and `Origin` headers. That is a safeguard against other web pages,
  **not authentication**: anyone who can reach the port can read the page.
- The terminals are the exception: starting, typing into and ending a session need the one-time access code of this start
  of the app, or, for agent control while you have it on, the secret of a grant you created.
- Transcripts hold your prompts, file contents and possibly secrets. Never expose, forward or tunnel the port.
- The monitor is read-only: it never writes to transcripts or Claude Code settings. Its database holds metadata only;
  transcript text is read from the file when the page asks for it.
- No network access other than the loopback server; the page loads nothing from the internet.

## License

[MIT](LICENSE). Bundled third-party code: `skills/monitoring-claude-sessions/bundle/THIRD-PARTY-NOTICES.txt`.
