# Changelog

The notable changes of the product, newest first. The groups are those of Keep a Changelog.

## Unreleased

Work after the 4.0.0 tag. The version number is still 4.0.0. The session monitor became part of **Claude Agent Workspace**
(CAW), a local app with terminals for Claude Code next to the monitor.

### Added

- **Layouts of the Workspace page.** The page draws a layout document of panels; the two columns are the built-in layout
  `default`. Customization is off until a person turns it on; then they can resize, switch, undo and reset, and apply or
  reject a proposal of an agent or of an edited file after a preview. A layout can never start, stop or type into a terminal
  ([docs/customization.md](docs/customization.md), ADRs 0120 to 0127, 0133).
- **`caw customize` and `caw layout`.** The binary prints the guide, the panel types and the schemas of its own version; an
  agent stages a change and waits for the person, and no command applies, undoes, resets or switches (ADRs 0128 to 0130).
- **The app instance.** `caw start` without `--task` starts it (a workspace of kind `user`, first port 7690). It reads every
  project folder of the Claude home and lists the projects and their sessions. `start.bat`, `stop.bat` and `install-skill.bat` at
  the root of a checkout start it, stop it and install the skill (ADR 0089, 0091, 0095).
- **`caw` command line.** The new name of the command, with `open`, `autostart` (start at sign-in; Windows, off by default) and
  `config get` and `config set` for the app; `stop` and `restart` refuse while terminals are live unless `--force` (ADR 0092 to
  0095).
- **One-time access code.** The browser signs in with a code from the URL fragment, exchanged for an HttpOnly cookie
  (ADR 0085, 0094).
- **Resume and native terminal.** A monitored session can be resumed in a terminal of the app, or opened in Windows Terminal
  (ADR 0090, 0136).
- **Themes.** A dark theme and a warm light theme with monospace type (ADR 0100).
- **Workspace with terminals.** One app per user (Windows) that starts `claude` in real terminals in the browser, behind a
  one-time access code; it writes to and ends only the processes it started (ADR 0079).
- **Attention center.** A "Needs you" strip, a chip on a closed folder, the key `n`, session titles on live rows, a count in
  the tab title, a dot on the tab icon and an opt-in system notification with a fixed text (ADR 0107).
- **`events` and `wait`.** Two read-only commands over the change stream: `events` prints `caw.event/1` lines, `wait` blocks
  until a session needs a person, ends its turn or is proven complete, with exit codes 4 (timeout), 5 (over) and 6 (no such
  session) (ADR 0108). The skill teaches "wait, never poll".
- **Terminal input.** Shift+Enter inserts a new line without sending; copy and paste work on non-Latin keyboard layouts
  (ADR 0110).
- **Audits of the first release.** [Security](docs/security-audit.md) and [UX and accessibility](docs/ux-accessibility-audit.md)
  reports, with a test for every fix.
- **Session restore.** After a stop, a restart or a reboot the app lists the conversations that were open and offers to resume
  them; nothing starts by itself. `terminal.restore` turns it off ([docs/session-restore.md](docs/session-restore.md), ADR 0113).
- **Agent control.** Off at every start. A person creates a grant in the app window; with it the `term` commands start, prompt,
  wait for and read sessions, inside budgets, with Pause and an audit. The skill documents the delegation. It does not protect
  a session from a prompt-injected agent in a terminal of the app ([docs/agent-control.md](docs/agent-control.md), ADRs 0116 to
  0119 and 0137).
- **Audits of restore and agent control.** A settings file that changes after a grant was made now refuses the grant's next
  start and prompt (ADR 0137).
- **Data panels.** A new panel type, `caw.data`, draws a table, a list or figures over one of ten read-only sources, set up in
  the layout document by a person or an agent, with no code. The proposal bar says what each one reads before Apply
  ([docs/data-panels.md](docs/data-panels.md), ADRs 0131 and 0132). Its security audit fixed hidden characters in a filter
  value and a view that the keyboard could not scroll.
- **Documents.** Guides for installing, running and repairing the product, documents on its architecture, data model and
  isolation, [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and screenshots on made-up data in both READMEs.

### Changed

- **Name.** The product is Claude Agent Workspace and its command `caw`; output, hints, window title, skill and plugin use the
  new names (see Renamed, ADR 0105).
- **Scope.** The monitor stays read-only; the terminal part of the app acts, only on the processes it started (ADR 0079).
- The app opens on the Workspace, the projects and sessions next to the terminal, and keeps the monitor pages in the menu; a task
  monitor still opens on the Overview (ADR 0096).
- The web bundle budgets (gzip) are: initial JavaScript 221 kB; all JavaScript 546 kB without the optional GPU renderer
  chunk; that GPU renderer chunk 34 kB; terminal chunk 105 kB; layout chunk 20 kB; CSS 30 kB (ADR 0101).
- `waiting_input` has two words: "Needs you" when something is blocked and "Ready for prompt" when a turn is over.
- A terminal session no longer inherits the identity of the terminal that started the app, and gets the markers `CAW_ENV` and
  `CAW_TERMINAL`; a marker is a hint and never an authorization (ADR 0115).
- The app refuses to start from an elevated (Administrator) terminal unless `--allow-elevated` is given (ADR 0114).
- The licence file at the repository root is `LICENSE.txt` (it was `LICENSE`); its text is unchanged.

### Fixed

- A state no longer outlives its evidence: an answered permission dialog, a session resumed after it ended, and events of
  another agent tool that runs the Claude Code hooks (ADR 0109).
- An upgrade request pipelined behind another request no longer leaves its socket open, and the native terminal window can
  no longer run a planted program instead of the `claude` shim.
- Keyboard focus in the "Needs you" strip, the skip links and the folder list overlay, and the folder list at 200 percent
  zoom.

### Renamed

| Thing                  | Before                       | Now                                |
| ---------------------- | ---------------------------- | ---------------------------------- |
| Product                | Session monitor              | Claude Agent Workspace             |
| Command and launcher   | `mcs`, `scripts/mcs.mjs`     | `caw`, `scripts/caw.mjs`           |
| Skill and its folder   | `monitoring-claude-sessions` | `claude-agent-workspace`           |
| Plugin and marketplace | `session-monitor`            | `agent-workspace`                  |
| Environment variables  | `MCS_*`                      | `CAW_*`                            |
| MCP server name        | `mcs-<slug>`                 | `caw-<slug>` for new registrations |

The per-user folder keeps its default name `mcs`, and identifiers that old and new versions exchange keep theirs (ADR 0105).

### Deprecated

- The `MCS_*` names of the runtime variables, the `mcs` command and `scripts/mcs.mjs`, the plugin id `session-monitor` and the
  skill folder `monitoring-claude-sessions` (now a forwarding folder). All of them work through every 5.x release.

### Security

- The product now has a write surface. Every request that starts, writes to or ends a terminal, the terminal WebSocket and the
  transcript content of the app need a sign-in (ADR 0084, 0085, 0094), or, for agent control, the secret of a grant that a
  person created (ADR 0116); the terminal page has its own Content Security Policy (ADR 0086).
- One native dependency, the terminal's `@lydell/node-pty`, ships in the bundle for Windows, pinned by sha256 (ADR 0080, 0082),
  and `ws` serves the terminal WebSocket (ADR 0081).
- Session lists, project folders, labels and tool summaries stay open to any local client. What is protected, what is not and
  which test stands behind it: [docs/security.md](docs/security.md).
- Dependencies with published advisories were raised, among them `ws`, `zod`, `react-router` and the Express body parser in
  the bundle; `npm audit` reports none (ADR 0139).

### Migration

- Stop the app and every monitor task, install, then start again. `node install.mjs` turns the old skill folder into a
  forwarding folder (ADR 0106); plugin users install `agent-workspace` and uninstall `session-monitor`.
- Task workspaces, databases and installed hooks need no conversion. With `CAW_HOME` set, run `caw hooks install --yes` once.
- Every step, and going back: [docs/migrating-from-session-monitor.md](docs/migrating-from-session-monitor.md).

### Known issues

- With hooks off, the top bar can show the ingestion as down although transcript import works.
- The Docker panel reports an error when the Docker daemon does not run.
- macOS is not verified automatically.
- The terminals are untested on Windows on ARM64.
- Some behaviour of the real `claude` and of notifications in an app window waits for a measurement by hand
  ([docs/manual-acceptance.md](docs/manual-acceptance.md)); a screen reader was not run.

### Earlier work after 4.0.0

Done after the 4.0.0 tag and before the app, under the old names.

#### Added

- **New web UI.** A shell with navigation, a session switcher, a top bar with a Live control, a user menu and a shortcuts dialog;
  design tokens and shared primitives; the pages Overview, Sessions, Session detail (transcript, errors, agents, tokens and events
  tabs), Activity, Tasks, Analytics, Search and Settings with health; state badges with an evidence line and a shared state
  vocabulary; an attention strip and quick filters. English and Vietnamese catalogues (i18n).
- **Panels.** Git, machine (per-OS process and memory samplers), Docker, logs, ledger and chain log, served by
  `GET /api/v3/panels/:key` and shown on the Overview.
- **Attempts and completion evidence.** The attempts table of a chain log is read (`chain_log` and `attempts` in the
  configuration); `GET /api/v3/completion` and `mcs verify-completion` say from observed evidence whether a run finished.
- **Search, analytics, alerts and export.** Transcript search (the Search page and the search routes), usage by model, session,
  day and tool with a cost estimate, alert rules with an evaluator, and `mcs export` (`.ndjson`, metadata only unless
  `--include-content`) with retention through `mcs cleanup`.
- **Hooks installer and ingest CLI.** `hooks install`, `uninstall`, `verify`, `status`, `enable`, `disable` and `ingest replay`
  (opt-in; nothing is installed by default).
- **Read-only MCP server.** `mcs mcp --task <slug>`, with `--print-config` to print the registration command and
  `--include-text` to also offer the tools that read transcript text.
- **Data and maintenance commands.** `sessions list`, `sessions show`, `usage`, `errors`, `backup` (list, restore), `upgrade`,
  `db migrate`, `db rebuild`, `cleanup`, `config migrate`, `diagnostics` (a redacted report safe to share) and
  `migrate-workspace --all`.
- **Benchmarks and isolation tests.** A benchmark harness (`runtime/bench`; results stay on the machine) and an isolation test
  suite for tasks that run side by side.

#### Changed

- A session shows why it is in its state (an evidence line), and the lifecycle uses more evidence (hook coverage, due children).
- `analytics.usageTrend` defaults to `true`; the time format of `attempts` is a documented strftime subset; the regex translator
  prints a readable dialect.
- The launcher no longer reads `MCS_LAUNCHER_NO_BOOTSTRAP`; the error codes `BOOTSTRAP_FAILED` and `RUNTIME_IN_USE` are gone.
- The committed bundle, the JSON schemas and the API reference were regenerated.

#### Removed

- **GitHub Actions workflow and the `ci-status` channel.** CI is local only: `npm run ci`, `npm run ci:full` and the Docker POSIX
  harness (`npm run docker:posix`) are the gates (ADR 0078). `ci-status.mjs`, `ci-lean.mjs`, `npm run ci -- --summary-json` and the
  `MCS_CI_*` environment names went with them. The `ci-status` branch on the remote is no longer written or read.

## 4.0.0 (2026-10-19)

Node only. A user machine needs nothing but Node 22.22 or newer.

### Added

- **Committed bundle.** Server, CLI and hook handler are bundled with rolldown into the `bundle/` folder of the skill
  with the prebuilt web UI and third-party notices; `npm run bundle:check` proves the bundle equals a fresh build (ADR 0063).
- **Plugin and install script.** A Claude Code plugin and marketplace in this repository (`/plugin install
session-monitor@session-monitor`) and `node install.mjs` for clones; both install the same self-contained skill folder (ADR 0061).
- **Bundle-first launcher** `scripts/mcs.mjs`: checks the Node floor, then runs the bundle (or a checkout build); it never runs
  npm or a build (ADR 0062).
- **`doctor`** (Node, runtime integrity, Claude home, workspace, configuration, database, port, with a `fix:` line per problem)
  and **`instances list` / `instances repair`**.
- **`migrate-workspace`**: one-time conversion of a pre-4.0 workspace (regex translation, `instance.json`), a dry run unless
  `--apply`, with a backup first (ADR 0068).
- **Transcript auto-detection** of the Claude Code project folder of a repository (honours `CLAUDE_CONFIG_DIR`).
- **CI**: a Docker POSIX harness (`npm run docker:posix`) for Linux x64/arm64, glibc and musl (ADR 0065). The GitHub Actions
  workflow and the `ci-status` branch of that ADR were dropped before release (ADR 0078).
- MIT licence, English README and `README.vi.md`.

### Changed

- **Breaking: JavaScript regex dialect.** `session_rules[].match`, `attempts.start` and `attempts.end` are JavaScript regular
  expressions, compiled with the `v` flag (ADR 0067). In a pattern written by hand `$` means the end of the text, and `\d`,
  `\w` and `\b` are ASCII. `migrate-workspace` translates an old pattern so that it keeps what it meant. A pattern in the old
  syntax is refused with a hint to run that command. `attempts.time_format` is a documented strftime subset.
- **`node:sqlite`** replaces the native better-sqlite3 addon behind the single driver seam (ADR 0064): no native dependency left.

### Removed

- **Breaking: Python.** The Python engine, its viewer and the Python test toolchain are gone; the Node runtime is the only
  engine (ADR 0066). Golden data the tests still need is frozen as committed fixtures.

### Fixed

- External evidence (daemon job files) keeps the time its source recorded instead of the time it was read, and a session
  that was resumed after a finished job is no longer stuck as completed (ADR 0069).
- Token usage and file links are committed in the same transaction as the read cursor, so a crash can no longer lose usage.

### Security

- A user machine runs no `npm install` and no build: what runs is the committed bundle, which `bundle:check` compares with a
  fresh build, and its third-party code is named in `bundle/THIRD-PARTY-NOTICES.txt` (ADR 0063).

### Migration

- Stop the monitors that run, install, then convert each workspace made before 4.0: `migrate-workspace --task <slug>` shows
  what would change and writes nothing; `--apply` backs the files up first and then converts (ADR 0068).
- There is no fallback to the Python engine inside the product.

### Not yet in 4.0

All of these arrived after the tag; see Unreleased above.

- Hooks installer (live hook events; the hook entry point exists, but nothing installs it).
- Panels (machine, git, ledger, chain log, logs) and the attempts reader (`chain_log` and `attempts` are validated but not read).
- Search, analytics, alerts and export.
- The read-only MCP server.
- The UI redesign and the Vietnamese UI (i18n).
- The diagnostics bundle command.
- `migrate-workspace --all` (convert one task at a time with `--task`).

### Known issues

- macOS is not verified automatically; the POSIX suites ran in Linux containers (see `docs/platform-support.md`).

## Earlier versions

- **3.0.0**: the Node runtime (TypeScript engine, SQLite metadata database, HTTP API v3 with server-sent events, React web UI,
  CLI) as a walking skeleton next to the Python engine.
- **2.0.2 (2026-10-11)**: session list first in the sidebar; a demo project builder and a screenshot tool.
- **2.0.1 (2026-10-11)**: much lower CPU use of the machine panel; helper processes open no console window.
- **2.0.0 (2026-10-11)**: Python engine split into modules; evidence-based states (RUNNING, IDLE, COMPLETED, FAILED, UNKNOWN);
  incremental transcript reader with token deduplication; task workspaces with an audit trail; a new UI.
