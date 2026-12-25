# Customizing the Workspace

This document explains how a person or an agent changes the arrangement of panels on the Workspace page, and what a change can
and cannot do. The panels are data: a layout document says which panels there are, where they are and what their settings are.
A person or an agent can change it; only the person applies a change, in the browser. This page is the way in.

Applies to: 4.x

Read next: [customization/store.md](customization/store.md), [layout-host.md](layout-host.md), [data-panels.md](data-panels.md),
[security.md](security.md), [cli.md](cli.md)

A **layout** is one JSON document that says which panels stand where, and with which settings. The **Workspace** page at `/`
draws the layout that is applied ([ADR 0133](decisions/0133-layout-and-workspace-naming.md) fixes the two words). A layout names
no folder, command or session, and applying one never starts, stops or types into a terminal. A terminal whose panel changes
size follows it, as when you resize the window.

## Turning it on

Customization is off until you turn it on in the browser: the **Layouts** menu above the Workspace, "Turn layout customization
on". While it is off the page is the built-in layout `default` (the project list and one terminal), and no layout can be
applied. The menu also switches between layouts, undoes the last change, resets a built-in layout and turns customization off
again. Only the app (`caw start`) has layouts; a task monitor has none.

## What you can change

| Change                                  | How                                                                         |
| --------------------------------------- | --------------------------------------------------------------------------- |
| Size of a split                         | drag a separator, or move it with the arrow keys; the size is saved at once |
| Move, resize, hide, show, add or set up | ask an agent, or `caw layout propose`, then Apply in the browser            |
| A new layout                            | a whole document with a new id, staged the same way                         |
| Which session a terminal slot shows     | the picker of the slot, in the browser; the choice is kept in memory only   |
| A panel over sessions, agents or usage  | the data panel `caw.data`: a source, a query and a view (`caw customize`)   |

A data panel is a table, a list or figures over data the monitor already has ([data-panels.md](data-panels.md)). A panel
runs no code of yours, and a layout names no command, process or session.

The panel types, their settings and the limits are printed by the installed command, so they match the version you run:

```bash
caw customize                      # the guide: what can change, the golden path, the ops and the limits
caw customize catalog panels       # the panel types; add an id for its settings and an example op
caw customize catalog sources      # the data sources of a data panel
caw customize catalog examples     # the shipped layouts and op files
caw customize schema ops           # the JSON Schema of the operations
```

You cannot change the header, the sidebar, the colours or the styles, run your own code in a panel, or give a panel files,
processes or a network. The agent says so instead of inventing a panel.

## The way of a change

1. An agent asks the installed program what there is: `caw customize` prints the guide, `caw customize catalog` the panel
   types, `caw customize catalog sources` the data sources.
2. It stages a proposal with `caw layout propose`. Nothing on the page changes.
3. You see the proposal in the app window, preview it, and apply or reject it.
4. `caw layout verify` says what the browser drew. An applied change can be undone.

### Asking an agent

The skill of the repository sends an agent to `caw customize` first. The agent looks at the applied layout, stages a change and
waits for you:

```bash
caw layout show                                   # the applied layout as a picture and a document
caw layout propose --op '{"op":"hide","panel":"health"}' \
  --request "hide health" --assume "the health panel"
caw layout wait PID --timeout 90                  # ends when you apply or reject it
caw layout verify --wait 15                       # what the browser actually rendered
```

The page shows a **proposal bar** with who proposed, the request, the assumptions and the changes in words, and offers Preview,
Apply and Reject. A preview draws the candidate with every terminal as a frame, so nothing runs. After an apply you can undo
from the notice (30 seconds) or from the menu at any time.

The command line has no verb that applies, undoes, resets or switches. `verify` answers `ok`, `degraded`, `mismatch` or
`no_client` (no browser is open); the agent reports the verdict and never says "done" without `ok`.

## Where the files are

The layouts, the applied revisions and the proposals are files under `<CAW_HOME>/instances/user/customize/`. You may copy, edit
or delete the working copies in `layouts/`; an edit of the applied layout is not live until you apply it. The details, and what
the app does when a file is wrong, are in [customization/store.md](customization/store.md).

## Where to read more

| You want to                                        | Read                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------ |
| know where a layout is kept and what happens to it | [customization/store.md](customization/store.md)                               |
| add a data panel or a data source                  | [data-panels.md](data-panels.md)                                               |
| judge what a data panel can do                     | [customization/data-panels-security.md](customization/data-panels-security.md) |
| see which test proves what                         | [customization-requirements.md](customization-requirements.md)                 |

## When something is wrong

| You see                             | It means                                                                           |
| ----------------------------------- | ---------------------------------------------------------------------------------- |
| a card in place of a panel          | the type is unknown or not available here, or its settings have errors             |
| "crashed" on a panel                | it threw; three crashes within 60 seconds switch it off until the page is reloaded |
| the previous or the built-in layout | the new one could not be drawn; the server rolls an applied one back once          |
| a proposal you did not ask for      | someone edited a layout file or another agent staged it: read it before Apply      |

To start over, use "Reset to the built-in layout", or stop the app and remove `customize/`.

## Status

This is release 1 of the layout system. What is proven, and what is still open, is in the tables of
[customization-requirements.md](customization-requirements.md). In short: no agent run with a real model is recorded yet, and
of the security audit the measurement of the load benchmark and finding F6 (many proposal files hide newer proposals) are
still open.

## Safe to change independently

- The wording of this page.

## Change together

- A new page about the customization and a row of the table in [Where to read more](#where-to-read-more).

## Invariants

| Invariant                                                                                | Proof                                                                                                               |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| A change of layout starts and stops no process                                           | `runtime/packages/server/test/terminal/layout-lifecycle.pty.test.ts`                                                |
| Only the person applies, undoes, resets or switches; the command line has no verb for it | [customization/store.md](customization/store.md#who-may-change-it), `runtime/tests/tooling/layout-boundary.test.ts` |
| An invalid document never replaces the applied one                                       | `runtime/packages/engine/src/customize/store.test.ts`                                                               |
| A data panel reads only the reviewed sources                                             | [customization-requirements.md](customization-requirements.md)                                                      |
| Every command of the guide and the recipes exists                                        | `runtime/packages/cli/src/customize/docs-commands.test.ts`                                                          |
