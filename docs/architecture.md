# Architecture (4.0)

A monitor of Claude Code sessions with a terminal for them. The monitoring never writes to transcripts and never starts, stops or signals a session; only the terminal part
starts, writes to and kills the `claude` processes the application itself started (ADR 0079). It binds `127.0.0.1` only and has one engine: the Node runtime. Transcripts contain private data (prompts, file contents, possibly
secrets): the page shows them, so the port must never be exposed. Decisions are recorded in [decisions/](decisions/).

## Repository layout

```
.claude-plugin/                 plugin.json and marketplace.json (the plugin "session-monitor", ADR 0061)
install.mjs                     install path B: copies the skill folder into a skills folder
skills/monitoring-claude-sessions/   the self-contained skill folder that both install paths ship (ADR 0062)
  SKILL.md                      how an agent operates the monitor
  scripts/mcs.mjs               the launcher (Node floor check, then the bundle or a checkout build)
  scripts/mcs-hook.mjs          stable hook entry point (`mcs hooks install` is opt-in)
  bundle/                       committed build: mcs-cli.mjs, mcs-server.mjs, mcs-hook.mjs, web/, migrations/, notices
  config/defaults.json          shared monitor defaults; runtime/defaults.json: runtime section defaults
  reference/                    agent reference: configuration, troubleshooting, transcript format, events and wait, delegation
runtime/                        npm workspace with the TypeScript sources (developers only)
  packages/shared               contracts: zod schemas, API route registry, protocol ids, environment variable list
  packages/engine               configuration, workspaces, transcript ingestion, lifecycle, SQLite, queries, operations
  packages/server               HTTP server (express), API routes, server-sent events, control channel, static web assets
  packages/cli                  the `mcs` commands and the hook handler
  packages/web                  the React web UI (built with Vite)
  packages/testkit              test helpers: synthetic Claude homes, demo data, frozen fixtures
  scripts/                      build, bundle, CI, Docker POSIX harness, schema generation
schemas/                        generated JSON Schemas (CLI envelope, API, workspace files)
docs/                           user and developer documentation, ADRs (decisions/), design notes (design/)
```

Task workspaces live in the monitored repository, not in the skill: `<repo>/.claude/monitor/tasks/<slug>/` (see
[configuration.md](configuration.md)). A per-user folder `MCS_HOME` (default `%LOCALAPPDATA%/mcs` on Windows,
`${XDG_STATE_HOME:-~/.local/state}/mcs` elsewhere) holds locks and route files shared by all tasks.

## Process model

```
node scripts/mcs.mjs <command>        launcher: Node >= 22.22.0, then imports bundle/mcs-cli.mjs in-process
        │ start
        ▼
detached server process (bundle/mcs-server.mjs), one per task
  ├── ingest service: tails transcripts, registry and job files ──> SQLite (<workspace>/data/monitor.db, node:sqlite)
  ├── lifecycle: derives the state of every session, agent and workflow from facts
  ├── HTTP API /api/v3/* + /api/v3/stream (SSE) + static web UI   on 127.0.0.1:<port>
  └── control channel (named pipe or Unix socket) for stop, status and identity checks
```

`start` waits until the server answers its health route and writes `state.json`; a second `start` for the same task reports the
running one. `stop` asks the server through the control channel and kills a process only after it verified the process identity.
`status` compares the code stamp of the running server with the files on disk (`outdated`).

## Data flow

```
Claude Code ── writes ──> <claude home>/projects/<project>/<session>.jsonl, <session>/subagents/**, workflows
                          <claude home>/sessions/<pid>.json (registry), <claude home>/jobs/<id>/state.json (daemon jobs)
        │ read-only, incremental (byte offsets, truncation and replacement detected)
        ▼
ingest writer: events, tool calls, token usage (deduplicated by message.id), file links, cursor ── one transaction
        ▼
lifecycle facts ──> session / agent / workflow state with evidence, basis and confidence
        ▼
query layer ──> HTTP API (docs/api.md) ──> web UI (polling plus server-sent events)
```

The task board (`work_items`) is derived from the sessions, the attempts of the chain log and `board.items`: after every
committed change of a session or of the attempts, one job on the ingest writer derives it again, at most once a second
(`engine/src/ingest/work-item-board.ts`). A session that the job links, unlinks or moves is announced again (`session/upsert`),
because its `workItemIds` are read from those links.

The claude home is `CLAUDE_CONFIG_DIR` when set, else `~/.claude`. `transcripts_dir: "auto"` finds the project folder of the
repository from its path. The database holds metadata only (ids, times, states, counts, file references): transcript text is read
from the transcript file on request and is never copied into the database (ADR 0016, 0022).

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

Loopback bind; `Host` and `Origin` validation against DNS rebinding and cross-site requests (not authentication); every monitoring route is
read-only `GET` apart from a body-less ingest nudge. The terminal is the one active part (ADR 0079): it acts only on processes it started, its write routes and its
WebSocket need the per-start access code (the routes of an agent need the secret of a grant instead, ADR 0116), the MCP server never touches a terminal, and the skill
does so only through `term` under a grant a person created; ids are validated and resolved through directory listings, never joined from
client input; the web UI is served with a strict Content Security Policy and loads nothing from the network; transcript text is
rendered as text, never as HTML. No outbound network code. See ADR 0045.

## Shipping

Users run the committed bundle; they never run npm or a build. The bundle is built with rolldown from the sources and is
deterministic: `npm run bundle:check` rebuilds it and compares (ADR 0063). There is one native dependency, the terminal's `@lydell/node-pty` (ADR 0080; Windows x64 and arm64 prebuilds, loaded by path, not part of the bundled code): SQLite is Node's
built-in `node:sqlite` behind the single driver seam `engine/src/db/driver.ts` (ADR 0064), and the terminal WebSocket uses `ws` (ADR 0081).

## Where to change what

| Goal | Edit |
|---|---|
| New monitor config key | `skills/monitoring-claude-sessions/config/defaults.json`, the schema in `engine/src/config`, `docs/configuration.md` and the skill's `reference/configuration.md` |
| New runtime section key | `shared/src/config/runtime/<section>.ts` |
| New state rule | `engine/src/lifecycle` and its tests, and its row of `ATTENTION_RULES` in `shared/src/attention.ts` |
| New wait condition or event line | `shared/src/cli/watch.ts`, `shared/src/wait-machine.ts`, `npm run schemas`, the skill's `reference/events-and-wait.md` |
| New foreign hook caller | `FOREIGN_CALLER_MARKERS` in `cli/src/hook/main.ts` and `cli/src/hook/foreign-callers.test.ts` |
| New API route | `shared/src/api/routes.ts`, a handler in `server/src/routes`, `npm run schemas` |
| New command | `cli/src/commands`, the `CLI_COMMANDS` list of `tests/tooling/plugin-layout.test.ts` when `SKILL.md` teaches it |
| New control operation or verb | `shared/src/api/control.ts` and `protocol/control-grants.ts`, `engine/src/terminal-control`, the route in `server/src`, an exit code in `shared/src/cli/term-results.ts`, the adversarial cases, `docs/agent-control.md` |
| What the restore list keeps | `engine/src/terminal/restore-recorder.ts` and its tests, `shared/src/api/restore.ts` |
| Web UI | `packages/web/src` |
