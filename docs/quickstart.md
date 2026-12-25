# Quickstart

A first run in five minutes, with the program already installed ([install.md](install.md)).

In the commands, `caw` is `node "<skill folder>/scripts/caw.mjs"` (see [install.md](install.md#the-caw-command)).

## Ask Claude

With the plugin or the installed skill, say what you want: "monitor my running sessions", or "start the Claude Agent
Workspace". The skill then runs the commands below for you: it looks at your sessions, creates a monitor task or starts the
app, checks the result and gives you the address. It never types into or ends a terminal session on its own, it installs no
hooks without your agreement, and it does not open a browser. To get into the app's page you run `caw open` yourself.

## By hand: the app

One app per user: your projects and sessions, and terminals that run `claude` (Windows).

```bash
caw start        # starts in the background and opens the browser with a one-time access code
caw status       # address, process id, live terminals, autostart
caw open         # opens the page again with a new code
caw stop         # refuses while terminals are live; --force ends them
```

The first port is 7690; the next free one is used when it is busy. In the page choose a folder and press "New session".

## By hand: a monitor task

A monitor task watches one repository, read-only, without any terminal. Run these from the repository (or add
`--repo PATH`). The example labels sessions whose first prompt holds `STEP=<something>`.

```bash
caw discover                                   # recent sessions and their first prompts
caw init --name "Nightly build"                # creates .claude/monitor/tasks/nightly-build/
caw configure --task nightly-build --reason "only the build sessions" \
  --set 'session_rules=[{"match":"STEP=([A-Z0-9]+)","label":"build step {1}"}]'
caw check --task nightly-build                 # validates the files and every pattern
caw start --task nightly-build                 # prints the address, for example http://127.0.0.1:8765
caw verify --task nightly-build                # the running monitor answers with valid data
caw status --task nightly-build                # address, sessions by state, recent errors
caw stop --task nightly-build
```

Open the printed address in a browser. A task monitor has no sign-in, so do not forward its port. Nothing listed means no
session matched: check the first prompts in `discover`, then the rule and `window_hours`
([configuration.md](configuration.md)).

## A tour of the pages

| Page                 | What it shows                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------- |
| Workspace (app only) | your projects and their sessions, the terminals, "New session", resume                                        |
| Overview             | headline numbers, newest events, open alerts and the panels (git, machine, logs, ledger, chain log, attempts) |
| Sessions             | every listed session with its state, how that state is known, tokens and errors                               |
| Session              | one session: state and evidence, agents, timeline, tool calls, token use and the transcript                   |
| Activity             | events across sessions                                                                                        |
| Tasks                | the work items of the board                                                                                   |
| Analytics            | token use over time, by model, session, day and tool, with cost when prices are configured                    |
| Search               | full text search over the transcripts                                                                         |
| Settings             | health, effective configuration, preferences (theme, language), data and retention                            |

Two things to know before reading a state: a state says how it is known (observed in the transcript, or inferred), and a
quiet session is never called finished. Only external evidence, such as a finished daemon job or a finished attempt of a
chain log, completes a session.

## Where to go next

- [configuration.md](configuration.md): rules, panels, limits, pricing and alerts.
- [cli.md](cli.md): every command.
- [operations.md](operations.md): run, back up, recover and upgrade.
- [mcp.md](mcp.md): give Claude Code the data of a monitor as tools.
- [ui-guide.md](ui-guide.md): the pages, the state words and their evidence, filters and shortcuts.
- [data-model.md](data-model.md): how a state, a token total and a completion are derived.
- [hooks.md](hooks.md): the optional live events, which change a Claude Code settings file.
