# Architecture (4.0)

Claude Agent Workspace (CAW) is a local web app with two parts. The **monitor** reads the transcripts of Claude Code sessions and
never writes to them and never starts, stops or signals a session. The **terminal** starts, writes to and kills the `claude`
processes the application itself started, and nothing else (ADR 0079). Both bind `127.0.0.1` only and have one engine: the Node
runtime. The skill (`skills/claude-agent-workspace/`) is an optional integration of the app; the CLI is `caw` (`mcs` is its alias,
ADR 0105). Transcripts and terminal output contain private data (prompts, file contents, possibly secrets): the pages show them, so
the port must never be exposed ([security.md](security.md)). Decisions are recorded in [decisions/](decisions/).

## Repository layout

```
.claude-plugin/                 plugin.json and marketplace.json (the plugin "agent-workspace", ADR 0061 and 0105)
install.mjs                     install path B: copies the skill folder into a skills folder, migrates an old one (ADR 0106)
start.bat, stop.bat             start and stop the app on Windows; install-skill.bat runs install.mjs
skills/claude-agent-workspace/  the self-contained skill folder that both install paths ship (ADR 0062)
  SKILL.md                      how an agent operates the app and its monitor tasks
  scripts/caw.mjs               the launcher (Node floor check, then the bundle or a checkout build)
  scripts/mcs.mjs               alias of caw.mjs under the old name
  scripts/mcs-hook.mjs          stable hook entry point (`caw hooks install` is opt-in)
  compat/                       the two forwarding scripts that the installer puts at the old skill folder
  bundle/                       committed build: mcs-cli.mjs, mcs-server.mjs, mcs-hook.mjs, web/, migrations/, native/, notices
  config/defaults.json          shared monitor defaults; runtime/defaults.json: runtime section defaults
  reference/                    agent reference: configuration, troubleshooting, transcript format, events and wait, commands, delegation
runtime/                        npm workspace with the TypeScript sources (developers only)
  packages/shared               contracts: zod schemas, API route registry, protocol ids, environment variable list
  packages/engine               configuration, workspaces, transcript ingestion, lifecycle, SQLite, queries, operations,
                                the terminal service (`terminal/`), folders and the terminal-to-session link
  packages/server               HTTP server (express), API routes, server-sent events, the terminal WebSocket (`terminal/`),
                                control channel, static web assets
  packages/cli                  the `caw` commands, the MCP server and the hook handler
  packages/web                  the React web UI (built with Vite), the Workspace page with xterm in `src/terminal/`
  packages/testkit              test helpers: synthetic Claude homes, demo data, the fake claude, frozen fixtures
  scripts/                      build, bundle, gates, Docker POSIX harness, schema and document generation
  tests/                        isolation, resilience, security and tooling (repository rules) suites
  bench/                        benchmarks
schemas/                        generated JSON Schemas (CLI envelope, API, workspace files)
docs/                           user and developer documentation, ADRs (decisions/), design notes (design/)
```

The `mcs-*` file names of the bundle, the hook copy and the control channel are frozen identifiers, not the product name
(ADR 0105).

Task workspaces live in the monitored repository, not in the skill: `<repo>/.claude/monitor/tasks/<slug>/` (see
[configuration.md](configuration.md)). A per-user folder `CAW_HOME` (default `%LOCALAPPDATA%/mcs` on Windows,
`${XDG_STATE_HOME:-~/.local/state}/mcs` elsewhere) holds the workspace of the app (`instances/user/`), locks, route files and the
hook copy.

## Process model

```
node scripts/caw.mjs <command>        launcher: Node >= 22.22.0, then imports bundle/mcs-cli.mjs in-process
        | start
        v
detached server process (bundle/mcs-server.mjs): one for the app (the user instance), one per monitor task
  |-- ingest service: tails transcripts, registry and job files --> SQLite (<workspace>/data/monitor.db, node:sqlite)
  |-- lifecycle: derives the state of every session, agent and workflow from facts
  |-- HTTP API /api/v3/* + /api/v3/stream (SSE) + static web UI   on 127.0.0.1:<port>
  |-- control channel (named pipe or Unix socket) for stop, status, identity checks and the access code
  `-- user instance only: access service, terminal service and terminal WebSocket
```

**The user instance** (`caw start` without `--task`, ADR 0091) is an ordinary workspace of kind `user` in `<CAW_HOME>/instances/user/`,
first port 7690. It reads every project folder of the Claude home and is the only instance that can start terminals. **A task
instance** (`caw start --task <slug>`) watches one repository and is read-only. The same code serves both; what the server boots
differs by kind.

**The terminal bridge** (user instance, Windows):

```
browser (xterm.js)  <-- WebSocket caw.terminal.v1 -->  server/src/terminal  <-->  engine/src/terminal  <-- pseudo console -->  claude
                        cookie, exact Origin             gateway, batching          manager, session,        @lydell/node-pty
                                                                                    replay buffer
```

The engine owns the processes: it resolves `terminal.command`, builds the environment of the child, keeps a replay buffer in memory
(1 MiB by default), records the root process ids in `<CAW_HOME>/terminals/` so that a later start can end what a crashed app left
behind, and links a terminal to the session that `claude` then writes (ADR 0083, 0090). Closing a browser tab leaves the session
running; stopping the app ends every terminal.

`start` waits until the server answers its health route and writes `state.json`; a second `start` for the same workspace reports
the running one. `stop` asks the server through the control channel and kills a process only after it verified the process
identity; with live terminals it refuses with exit code 3 unless `--force`. `status` compares the code stamp of the running server
with the files on disk (`outdated`).

## Data flow

```
Claude Code -- writes --> <claude home>/projects/<project>/<session>.jsonl, <session>/subagents/**, workflows
                          <claude home>/sessions/<pid>.json (registry), <claude home>/jobs/<id>/state.json (daemon jobs)
        | read-only, incremental (byte offsets, truncation and replacement detected)
        v
ingest writer: events, tool calls, token usage (deduplicated by message.id), file links, cursor -- one transaction
        v
lifecycle facts --> session / agent / workflow state with evidence, basis and confidence
        v
query layer --> HTTP API (api.md) --> web UI (polling plus server-sent events)

browser keys  --> terminal WebSocket --> terminal service --> claude          (not stored by the app)
claude output --> terminal service --> replay buffer (memory) --> WebSocket --> xterm.js
```

The task board (`work_items`) is derived from the sessions, the attempts of the chain log and `board.items`: after every
committed change of a session or of the attempts, one job on the ingest writer derives it again, at most once a second
(`engine/src/ingest/work-item-board.ts`). A session that the job links, unlinks or moves is announced again (`session/upsert`),
because its `workItemIds` are read from those links.

The claude home is `CLAUDE_CONFIG_DIR` when set, else `~/.claude`. `transcripts_dir: "auto"` finds the project folder of the
repository from its path; the user instance reads every project folder (`projects.scope`). The database holds metadata only (ids,
times, states, counts, file references): transcript text is read from the transcript file on request and is never copied into the
database (ADR 0016, 0022). The app writes what you type and what a terminal prints to no file and no database; `claude` itself
records the conversation in its transcript.

Two files about terminals can survive a restart. The restore list (`data/terminal-restore.json` of the instance, ADR 0113) holds
session ids, folders and times; `terminal.restore: off` writes none. The child registry (`<CAW_HOME>/terminals/`, ADR 0083) holds
only process ids and start times, is left behind only when the app did not stop cleanly or could not end a process, and is
written whatever `terminal.restore` says.

## State model

Execution state, monitor health and data freshness are three separate things.

- **Execution state** per session and agent: `running`, `working`, `waiting_input`, `waiting_tool`, `waiting_agent`, `turn_ended`,
  `completed`, `failed`, `stale`, `unknown`, each with evidence, a basis (observed or inferred) and a confidence. The CLI and the
  compatibility health route map them to `RUNNING`, `IDLE`, `COMPLETED`, `FAILED`, `UNKNOWN`. A transcript alone never proves
  completion: a finished turn is `turn_ended` (`IDLE`). `completed` and `failed` need external evidence (a finished daemon
  job, or a finished attempt read from `chain_log` and `attempts`). External evidence keeps the time its source recorded (ADR 0069).
- **Monitor health**: `/api/v3/health` (runtime, database, ingestion, recent errors).
- **Data freshness**: measured by the page per data source.

## Attention, events and wait

What a session asks of the person is read from the lifecycle rule that decided its state, not from the state alone: `S-6b` and
`S-8b` are both `waiting_input`, and only the first blocks an agent (ADR 0107).

- **The classifier** (`shared/src/attention.ts`) is one pure table, `ATTENTION_RULES`, from rule id to posture (`needs_you`,
  `failed`, `ready`, `working`, `ended`, `unknown`). The web UI and the CLI read the same table. `unknown` and `stale` are never
  promoted. A drift guard, `engine/src/lifecycle/attention-rules.test.ts`, fails when the rule ids of the lifecycle and of the
  table differ, so a new rule cannot ship unclassified. The signals of the page: [attention.md](attention.md).
- **The follower** (`engine/src/reader/change-feed.ts`) is what `events` and `wait` read: the durable stream of a running
  instance, on loopback, checked against the instance identity, reconnected from the last change it saw. It only reads (ADR
  0108). The wait itself is a pure machine (`shared/src/wait-machine.ts`); `completed` is decided by the completion check alone.
  See [watching.md](watching.md).
- **The hook marker table.** Another agent tool may run the hooks of Claude Code, and its sessions never get the events that
  would end them. The hook handler drops a payload only when it carries a key of `FOREIGN_CALLER_MARKERS`
  (`cli/src/hook/main.ts`, today `cursor_version`) **and** names an event that is not one of the installed Claude Code events.
  Any doubt keeps the event. A dropped payload leaves a `FOREIGN_CALLER` line in the handler log, at most one an hour
  (ADR 0109). `CAW_TERMINAL`, the session name that a terminal of the app gets, is a hint for tools and never an authorization
  (ADR 0115).

## Restore and agent control

Sessions die when the instance stops, and are offered for restore from a metadata-only list (ADR 0113, [session-restore.md](session-restore.md)): a session id, its
folder and two times. `engine/src/terminal/restore-store.ts` holds the file, `restore-recorder.ts` the rules about what is kept, `restore-service.ts` the boot and
the list, and a restore is the browser's call of the resume route: there is no new way to start a process.

Agent control ([agent-control.md](agent-control.md), ADRs 0116 to 0119 and 0137) is off at every start. `engine/src/terminal-control/` is the plane: the grant store,
the switch, the audit, the readiness table, the prompt encoder and sequence, the turn watcher, the result reader, the settings check and `control-service.ts`, which
joins them over the terminal service. The server has two route families that never mix: a person's under `/api/v3/terminal/control/` (session cookie) and an
agent's under `/api/v3/control/` (the secret of a grant, no `Origin`), guarded by `server/src/http/grant-guard.ts`. The `term` commands of the CLI are clients of
the second family. None of it gives the monitoring pages or the MCP server a power over a terminal. It does not protect a session from a prompt-injected agent
inside a terminal of the app.

## Security posture

The full threat model, with the test or file behind each claim, is [security.md](security.md). In short:

- Loopback bind only; `Host` and `Origin` validation against DNS rebinding and cross-site requests (a safeguard, not
  authentication).
- A task instance is read-only: every route is a `GET` apart from a body-less ingest nudge.
- On the user instance, starting, typing into and ending a terminal, and reading transcript content, need a sign-in: a one-time
  access code, minted over the control channel, is exchanged for an HttpOnly cookie (ADR 0084, 0085, 0094). Every route declares
  who may call it (`open`, `reader`, `ticket`, `session`), and the route adapter builds the guard chain from that declaration.
- The terminal acts only on processes it started. The MCP server never touches a terminal; the skill does so only through
  `term`, under a grant of agent control that a person created. The routes of an agent need the secret of that grant instead
  of the cookie (ADR 0116, [agent-control.md](agent-control.md)).
- Ids are validated and resolved through directory listings, never joined from client input; the web UI is served with a strict
  Content Security Policy and loads nothing from the network; transcript text is rendered as text, never as HTML. The product has
  no outbound network code. See ADR 0045.

## Shipping

Users run the committed bundle; they never run npm or a build. The bundle is built with rolldown from the sources and is
deterministic: `npm run bundle:check` rebuilds it and compares (ADR 0063). There is one native dependency, the terminal's
`@lydell/node-pty` (ADR 0080): its Windows x64 and arm64 files ship in `bundle/native/<target>/`, are pinned by sha256 and are
loaded by path, not part of the bundled code (ADR 0082). On every other system the monitor works and the terminal says that it is
not supported. SQLite is Node's built-in `node:sqlite` behind the single driver seam `engine/src/db/driver.ts` (ADR 0064), and the
terminal WebSocket uses `ws` (ADR 0081).

## Where to change what

| Goal | Edit |
|---|---|
| New monitor config key | `skills/claude-agent-workspace/config/defaults.json`, the schema in `engine/src/config`, `docs/configuration.md` and the skill's `reference/configuration.md` |
| New runtime section key | `shared/src/config/runtime/<section>.ts`, `npm run docs:gen`, the table in `docs/configuration.md` and the skill's `reference/configuration.md` |
| New key of the `terminal`, `app` or `projects` section | `shared/src/config/runtime/terminal.ts`, `app.ts` or `projects.ts`; a key that `caw config set` should know also in `cli/src/commands/config-user.ts` |
| New environment variable | `shared/src/env.ts` (`DOCUMENTED_ENV_VARS`), `npm run docs:gen` |
| New state rule | `engine/src/lifecycle` and its tests, and its row of `ATTENTION_RULES` in `shared/src/attention.ts` |
| New wait condition or event line | `shared/src/cli/watch.ts`, `shared/src/wait-machine.ts`, `npm run schemas`, the skill's `reference/events-and-wait.md` |
| New foreign hook caller | `FOREIGN_CALLER_MARKERS` in `cli/src/hook/main.ts` and `cli/src/hook/foreign-callers.test.ts` |
| New API route | `shared/src/api/routes.ts` (with its `access` and its row of `ACCESS_POLICY`), a handler in `server/src/routes`, `npm run schemas` |
| Folders of the Workspace | `engine/src/folders`, `engine/src/link` (terminal to session), `server/src/routes/folders.ts`, `shared/src/folders` |
| Terminal behaviour | `engine/src/terminal`, `server/src/terminal`, `web/src/terminal`, the schemas `shared/src/api/terminal.ts`; the real-terminal tests are `npm run test:pty` |
| New command | `cli/src/commands`, `npm run docs:gen`, the `CLI_COMMANDS` list of `tests/tooling/plugin-layout.test.ts` when `SKILL.md` teaches it |
| New control operation or verb | `shared/src/api/control.ts` and `protocol/control-grants.ts`, `engine/src/terminal-control`, the route in `server/src`, an exit code in `shared/src/cli/term-results.ts`, the adversarial cases, `docs/agent-control.md` |
| What the restore list keeps | `engine/src/terminal/restore-recorder.ts` and its tests, `shared/src/api/restore.ts` |
| Web UI | `packages/web/src` |
