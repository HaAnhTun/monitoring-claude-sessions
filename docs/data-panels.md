# Data panels

A data panel is a panel of the Workspace page that draws data the monitor already has: a table, a list or a strip of
figures. It runs no code of yours and can change nothing. This page says what such a panel can read, the keys of its config, how to add a
data source safely and where the limits are.

Applies to: 4.x

Read next: [customization.md](customization.md), [customization/data-panels-security.md](customization/data-panels-security.md),
[security.md](security.md#data-panels)

## What it is

The panel type is `caw.data` (ADR [0131](decisions/0131-data-panels-in-the-layout.md)). Its whole description is the
`config` of its entry in the layout document, so it is changed, shown for approval, applied and undone like any other part of
a layout. The page asks the source itself with `GET` requests; no route of the server resolves a panel
(ADR [0132](decisions/0132-data-panel-load-and-data-path.md)).

## Getting one

Turn layout customization on in the layout menu of the Workspace page (it is off after an installation). Then ask an agent
for the panel. The agent reads what it may use from the installed program and proposes a change:

```text
caw customize --section data       how a config is written, with an example
caw customize catalog sources      the sources; with a source id: its query keys and fields
caw layout propose ...             stages the change; nothing is drawn yet
```

You see the proposal in the app window, with a line for each data panel it adds or changes: its source, its data class, how
often it asks, the fields it shows and the query it sends.

The applied layout does not change until you press Apply. Preview draws the proposed layout, and a data panel in it is
live: it asks its source and shows the data, also the words of a D2 source. Only the panels that can act are drawn as
labelled frames that load nothing. So a preview already puts the data of a proposed panel on the screen.

An edit by hand of the file of the applied layout, made while the app runs, also ends as a proposal
([customization/store.md](customization/store.md)). A saved layout that is not applied gets no proposal when its file is
edited: switching to it applies its file as it is, within the allow-list, with no consent line. There is no editor for a
data panel in the page.

## Config

| Key              | What it holds                                                           |
| ---------------- | ----------------------------------------------------------------------- |
| `source`         | the id of one source of the table below                                 |
| `query`          | the query keys of that source; the route filters and sorts              |
| `refreshSeconds` | how often the panel asks: 5 to 300 seconds, 10 by default               |
| `view`           | a `table` of at most 8 columns, a `list`, or `stats` of at most 8 tiles |
| `empty`          | the text shown when there is no row                                     |

A column or a part of a list names a field and how it is drawn; it may cut the text (`maxChars`) and, through a field that
holds a session id, open that session. A tile counts, adds, averages or compares the rows that were fetched, or shows one value of the
answer, and may keep only the rows whose field equals a value. A table or a list has no sort, group, filter or arithmetic of
its own, and no view sorts or groups. A title or a label is one text, or `{"en": "...", "vi": "..."}`.

```json
{
  "source": "agents",
  "query": { "state": "active", "limit": 20 },
  "view": {
    "kind": "table",
    "columns": [
      {
        "field": "label",
        "render": "text",
        "title": "Agent",
        "link": { "session": "sessionId" }
      },
      { "field": "state.state", "render": "state", "title": "State" },
      { "field": "usage.total", "render": "tokens", "title": "Tokens" }
    ]
  },
  "empty": "No agent is active"
}
```

A config that names an unknown source, query key or field is refused with a finding that says which, and often carries a fix.

## What a panel can read

Ten sources, each a `GET` route that any program of the machine can already call without a sign-in. Class D1 is counts,
states, tokens, times, health, fixed words, and model, tool and MCP server names as the transcript gives them. Class D2 also
holds labels, titles and summaries, which may carry words of your prompts, and folder names.

| Source         | Class | Rows at most | What it gives                                       |
| -------------- | ----- | ------------ | --------------------------------------------------- |
| `sessions`     | D2    | 100          | sessions with their state, counts and tokens        |
| `agents`       | D2    | 100          | main agents, subagents and workflow agents          |
| `events`       | D2    | 100          | recent prompts, tool calls and errors, summarized   |
| `work-items`   | D2    | 100          | pieces of work with their board state               |
| `usage`        | D1    | 50           | tokens and estimated cost per model, and the totals |
| `usage-series` | D1    | 200          | tokens per hour or per day                          |
| `tools`        | D1    | 50           | calls, outcomes and durations per tool              |
| `overview`     | D1    | 20           | the headline figures and the alert counts           |
| `health`       | D1    | none         | single figures of the monitor, so tiles only        |
| `alerts`       | D1    | 50           | alerts with a fixed sentence as title               |

Reading is default deny: a field of an answer is readable only if the table of the source lists it. No source takes a
session, a project, a work item, an agent, a paging cursor or an absolute time, so a config points at no one thing of yours.
`usage` groups by model or not at all, and `events` takes no search text.

## What you see

- The first line of the panel is fixed: it says that this is a data panel and which source it reads.
- A failing refresh keeps the last answer and says that it is stale; after the retries it says that it failed and how old
  the shown data is.
- When there is more data than was fetched, the panel says so, and a count, a sum or a maximum is marked as a lower bound.
- A panel that is hidden, or in a hidden browser tab, asks nothing. At most 2 requests of all data panels of a page are in
  flight. Panels with the same source and query share one request, at the shortest of their intervals.
- A panel that crashes three times within a minute is switched off until the page is reloaded.

## Adding a source

A new source widens what every data panel can read, so it is a change of the product with a review, never a setting.

1. Review the route first. It must be a `GET` route with the access `open`, and it must answer no transcript text, no
   terminal output and no write. Decide its data class from the most sensitive thing it can answer.
2. Write its table in `runtime/packages/shared/src/layout/data/sources/`: class, rows, query keys with their value rules, and
   the readable fields. Exclude every other leaf of the response, each with a reason.
3. Register it: `DATA_SOURCE_IDS`, the reviewed list of `runtime/packages/shared/src/layout/data/sources-drift.test.ts`, the
   endpoint in `runtime/packages/web/src/layout-host/data/source-endpoints.ts` and the classification in
   `runtime/packages/server/test/data-panels-adversarial.int.test.ts`. Run `npm run customize` in `runtime/`.
4. Add its row to the table above; a test holds this page to the source tables.
5. Have the security review done, and record it: what the source can now show, and the probes that were run.

The drift test fails for a field, a query value or a route that no table has decided, also when the API itself grows.

## Limits to know

- The list of sources is the ceiling. Approval is consent and audit, not a boundary: see
  [customization/data-panels-security.md](customization/data-panels-security.md).
- A panel over a D2 source puts words of your prompts on the screen.
- A data panel is listed with every read permission of its panel type, not only the one of the source it reads.
- The search key `q` of `sessions` matches nothing yet: the column it searches is not filled. Such a panel shows its empty
  text.
- A list that its route cuts without saying so, such as the tool figures at their `limit`, is not marked as partial.
- The effect of many data panels on the terminals has a benchmark, but no recorded figure from a quiet reference machine.

## Later, not built

- **Folder mods** (`caw.mod/1`: a manifest, approvals, permissions derived from it and update proposals). Trigger: a real need
  to share panels between people, which a config in a layout does not meet.
- **A keep-alive pool** for hidden panels, so that a hidden terminal keeps its scrollback. Trigger: people report lost
  scrollback, after the spike has shown that an element can move in the page without losing its state (item 2 of the layout
  spike). Today a hidden terminal attaches again from the replay of the server
  (ADR [0126](decisions/0126-workspace-page-hosts-a-layout-and-view-lifetime.md)).

## Invariants

| Invariant                                                     | Proof                                                           |
| ------------------------------------------------------------- | --------------------------------------------------------------- |
| A source reads an open `GET` route, and each field is decided | `runtime/packages/shared/src/layout/data/sources-drift.test.ts` |
| The table of this page is the table of the code               | `runtime/tests/tooling/data-panel-docs.test.ts`                 |
| The requirement rows name tests that are there                | `runtime/tests/tooling/data-panel-docs.test.ts`                 |

## Safe to change independently

- The wording of the sections above the invariants; the source table and the limits follow the code.

## Change together

- A source or a limit of the code, and this page.
- A key of the config, the table of [Config](#config) and the section the agent reads
  ([customization/data-panels.md](customization/data-panels.md)).
