# UI guide (4.0)

This document explains the pages of the web UI, the state words and their evidence, filters, shortcuts, language and display
settings, the address bar and the empty states.

Applies to: 4.x

Read next: [attention.md](attention.md), [session-restore.md](session-restore.md), [agent-control.md](agent-control.md),
[data-model.md](data-model.md)

Open the app with `caw open`; the monitor of one task has its own address, printed by `caw start --task <slug>`. The pages are
read-only about the monitored sessions: only the Workspace, the resume button of a session page and agent control act, and
only on terminals of the app. Pages and
their code are under `runtime/packages/web/src/`.

## Frame

- **Top bar** (`shell/TopBar.tsx`): the instance title, one **Live** control (the worse of the connection and the ingestion; it
  opens a panel with Connection, Ingestion, Server and Errors), "updated N ago" while the data is stale, Refresh ("Retry now"
  while the monitor cannot be reached) and the Preferences menu. On the app a chip for agent control stands beside Live.
- **Sidebar** (`shell/SidebarNav.tsx`): the pages with their counts ("3 active", "2 alerts"), Settings at the foot. On a session
  page, from 1200 px, a list of sessions with errors and active sessions lets you switch.
- When another instance answers on the same address, the page drops the data of the earlier one and says so. On the app, a
  notice also says when the running code is older than the files on disk and offers the restart command (no restart button).

## Pages

| Page      | Address                | What it shows                                                                                                                                                                                                                          |
| --------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace | `/`                    | the project column and the terminal pane: start, stop, resume and restore terminals. App only; a task instance goes to Overview                                                                                                        |
| Overview  | `/overview`            | the attention strip, sessions that need attention, sessions running now, figures with their source and rule, newest errors and events, an ingestion summary, then the enabled panels (Git, Machine, Attempts, Ledger, Chain log, Logs) |
| Sessions  | `/sessions`            | all sessions with filters, sorting and a choice of columns; "Attention first" orders the rows that are loaded                                                                                                                          |
| Session   | `/sessions/:sessionId` | header with state and evidence, four tiles, Details, and the tabs Transcript, Errors, Agents, Tokens, Events                                                                                                                           |
| Activity  | `/activity`            | events of all sessions, newest first                                                                                                                                                                                                   |
| Tasks     | `/tasks`               | the work items in six columns (working, waiting, completed, failed, stale, unknown) with the evidence of each placement                                                                                                                |
| Analytics | `/analytics`           | token totals, trend charts, usage per model, session, project or task, tool frequency                                                                                                                                                  |
| Search    | `/search`              | search over every transcript; listed only when the instance offers it, and it says what it did not search                                                                                                                              |
| Settings  | `/settings`            | Health, Configuration, Preferences, Data and retention, About. Read-only: it shows the commands that change things                                                                                                                     |

`/health` opens the health section of Settings. An old link `/#sid=<id>&agent=<agent>` opens the transcript of that session
(`app/LegacyHashRedirect.tsx`).

## State words and evidence

The badge always has a word, never a colour alone (`lib/lifecycle-display.ts`). The rules behind each state are in
[data-model.md](data-model.md).

| State           | Word                              | Meaning on screen                                                                  |
| --------------- | --------------------------------- | ---------------------------------------------------------------------------------- |
| `working`       | Working                           | a turn is in progress and the monitor saw it start                                 |
| `running`       | Running                           | writing, without a known turn                                                      |
| `waiting_tool`  | Waiting for tool                  | a tool has been open a while                                                       |
| `waiting_agent` | Waiting for subagent              | waits for its subagents or background work                                         |
| `waiting_input` | "Needs you" or "Ready for prompt" | needs a decision or an answer, or has an empty prompt (the rule decides, ADR 0107) |
| `turn_ended`    | Turn ended                        | the turn is over; completion is not proven                                         |
| `completed`     | Completed                         | the session ended normally                                                         |
| `failed`        | Failed                            | the session ended with an error                                                    |
| `stale`         | Stale                             | quiet for a long time, probably abandoned                                          |
| `unknown`       | Unknown                           | not enough evidence                                                                |

**Observed or inferred.** An observed state was recorded by something (a transcript record, a hook, the registry, a job). An
inferred state is a conclusion, mostly from silence: the badge has a dashed ring and a tinted fill, an inferred `working` or
`running` state gets a question mark, and one line under it says "inferred, quiet 18m" or shows the first evidence item
(server text, in English). The tooltip gives the basis and the confidence in words (`lib/state-evidence.ts`, ADR 0074). A token
figure that is only a lower bound says so where it is shown.

The Workspace adds the signals of the attention center: tab title, tab icon, the "Needs you" strip and, if you turn it on, a
system notification ([attention.md](attention.md)).

## Filters and the address bar

The filters of a page live in its address, so that a link or Back restores them (`lib/url-state.ts`). Defaults are left out; an
unknown or invalid value is ignored and the default is used.

| Page      | Keys                                                                                                                                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sessions  | `q`, `state` (`active` stands for running, working, waiting for tool and waiting for subagent), `project`, `task`, `model`, `errors`, `attn`, `range` or `from` and `to`, `tokMin`, `tokMax`, `sort`, `dir`, `unmatched` |
| Session   | `tab`, `agent`, `i` (entry to jump to), `kinds`, `tq`, `tool`, `terr`, `types`                                                                                                                                           |
| Activity  | `types`, `session`, `project`, `tool`, `severity`, `q`, `range` (24 hours by default)                                                                                                                                    |
| Tasks     | `q`, `state`                                                                                                                                                                                                             |
| Analytics | `range` (7 days by default), `by`, `bucket`                                                                                                                                                                              |
| Search    | `q`, `kinds`                                                                                                                                                                                                             |
| Settings  | `section`                                                                                                                                                                                                                |
| Workspace | `session` (the selected terminal)                                                                                                                                                                                        |

The default time range of Sessions follows `window_hours` of the instance. A search needs at least two characters. Live updates
patch rows in place; a session that is new to a filtered or scrolled list is announced with a "Refresh" offer instead of
reordering the list.

## Shortcuts

`?` opens the list of shortcuts. A single-key shortcut does nothing while you type, while a dialog is open or inside the
terminal, where every key belongs to the program (`lib/shortcuts.ts`).

| Key                              | Where                   | Action                                                        |
| -------------------------------- | ----------------------- | ------------------------------------------------------------- |
| `?`                              | everywhere              | show the shortcuts                                            |
| `/`                              | pages with a search box | focus it                                                      |
| `Esc`                            | dialogs, search         | close a dialog, clear the search box, cancel a running search |
| Up, Down, Home, End              | sidebar                 | move through pages and the session list                       |
| `j`, `k`                         | Sessions                | next or previous row                                          |
| `f`, `]`, `[`                    | transcript              | follow, next error, previous error                            |
| `t`                              | Workspace               | focus the terminal                                            |
| `n`                              | Workspace               | next session that needs you                                   |
| `Ctrl+Shift+Space`               | terminal                | leave the terminal                                            |
| `Ctrl+C`, `Ctrl+V`               | terminal                | copy the selection, paste                                     |
| `Shift+Enter`                    | terminal                | new line in the prompt (ADR 0110)                             |
| `Shift+PageUp`, `Shift+PageDown` | terminal                | scroll                                                        |

## Language, theme and density

| Setting  | Values                                                 | Where                      |
| -------- | ------------------------------------------------------ | -------------------------- |
| Language | Automatic (the browser languages), English, Vietnamese | Preferences menu; ADR 0072 |
| Theme    | Automatic, Light, Dark                                 | Preferences menu           |
| Density  | Comfortable, Compact                                   | Preferences menu           |

The choice of this browser wins over `ui.theme` and `ui.density` of the configuration, which win over the built-in values
(`state/prefs-store.ts`). Settings, Preferences also holds the transcript defaults and the terminal renderer, cursor, right
click and copy on select. Preferences are kept in this browser only (`lib/prefs.ts`, ADR 0036). Text from the server, such as
evidence lines and transcripts, is not translated.

## Empty states

| Where                         | What it says                                                                                                                       |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Sessions, none at all         | lists the possible causes (no transcripts folder, no matching rule with unmatched hidden, the time range) and marks the likely one |
| Sessions, filtered to nothing | "No session matches these filters", with Clear filters                                                                             |
| Overview, Activity, Analytics | no data in the time range, with a way to widen it or to check ingestion health                                                     |
| Tasks                         | how a board fills: tasks declared in `board.items`, recorded attempts, session labels                                              |
| Search                        | what it searches; on an instance without it, where to search one transcript                                                        |
| Workspace                     | "No projects yet" (pick a folder), "No session selected", "This session is not running"                                            |
| Workspace, not signed in      | "Access link needed": run `caw open`; the monitor pages keep working without it                                                    |

## Invariants

| Invariant                                                          | Proof                                                                                                  |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Every route has a page case with one main landmark and one heading | `runtime/packages/web/src/app/pages.contract.test.tsx`                                                 |
| Status is never colour alone                                       | `runtime/packages/web/src/components/StateBadge.test.tsx`                                              |
| Both catalogues have the same keys and placeholders                | `runtime/packages/web/src/i18n/catalogue.test.ts`                                                      |
| Components hold no literal user text                               | `runtime/packages/web/src/i18n/no-literal-text.test.ts`                                                |
| Parsing the address never fails                                    | `runtime/packages/web/src/lib/url-state.test.ts`                                                       |
| Transcript text is rendered as text, never as HTML                 | `runtime/tests/tooling/lint-rules.test.ts`, `runtime/packages/web/src/transcript/ToolUnitRow.test.tsx` |

## Safe to change independently

- The layout and styling of one page, within the design tokens ([design-system.md](design-system.md)).
- The wording of a catalogue entry, in both languages.

## Change together

- A new page: `app/routes.tsx` (table and registry), its title in both catalogues, the sidebar icon and this table.
- A new filter: its codec in `lib/url-state.ts`, the request it sends and this table.
- A new shortcut: `SHORTCUT_HELP` in `lib/shortcuts.ts`, the component that registers it and this table.
- A new state: the display table, both catalogues and [data-model.md](data-model.md).
