# The layout host

This document explains how the Workspace page draws a layout: what it mounts, what it does when a panel or a layout fails, and
how to repeat the checks the splitter library stands on.

Applies to: 4.x

Read next: [customization.md](customization.md), [design-system.md](design-system.md#layout-host), [ADR
0126](decisions/0126-workspace-page-hosts-a-layout-and-view-lifetime.md), [ADR
0127](decisions/0127-browser-pipeline-polling-preview-undo-and-client-body-limit.md)

The code is in `runtime/packages/web/src/layout-host/`; the panels are folders in `runtime/packages/web/src/panels-registry/`
(its `README.md` says how to add one). Every number below is a constant of `layout-host/constants.ts`.

## Which document is drawn

| Situation                                        | Drawn                                                 |
| ------------------------------------------------ | ----------------------------------------------------- |
| customization off, or the server gives no answer | the built-in `default`, compiled into the page        |
| customization on                                 | the applied document of `GET /api/v3/layout`          |
| `?preview=<pid>` and the proposal has a document | the candidate, as an inert preview                    |
| the document has an error, or drawing it throws  | the last one that was drawn, else `default`           |
| even that cannot be drawn                        | the panels side by side, without the splitter library |

The page polls `GET /api/v3/layout` every 2 seconds while visible and asks again every 60 seconds while customization is off.
There is no `?safe=1` flag and no other switch in the address: turning customization off in the Layouts menu is the way back to
the built-in layout.

## What is mounted

One policy, `layout-host/visibility.ts`:

- A shown panel is mounted. A panel behind a tab is unmounted at once: there is no pool, no linger and no cap of mounted views.
- A terminal that comes back attaches again and the server replays the end of its output
  ([ADR 0126](decisions/0126-workspace-page-hosts-a-layout-and-view-lifetime.md)). The process, its pid and its screen are
  untouched; scrollback beyond the replay is lost.
- At most two terminals are shown. A third, or a second terminal of the same session, shows a card in words.
- A preview draws a panel that may act as a frame and loads no module of it.
- A box under 160 by 64 px mounts no terminal view, so no sliver resizes a process.
- A change of the document mounts its groups anew. A change of the amounts of sizes only mounts nothing anew, so a resize
  keeps the views and their sockets.
- Below 900 px the whole layout is one tab group in document order.

The project list, the "Needs you" strip and a way to start a session cannot be taken away by a layout: while no list can be
used, the host draws the strip and a "New session" button above the layout. A terminal that follows the selection owns the one
`h1` and the id of the skip link.

## Panels and failures

Each panel instance has its own error boundary. An exception ends at its card and touches no other panel. Three crashes of one
instance within 60 seconds switch it off until the page is loaded again. An unknown or unavailable type, or a config with
errors, shows a placeholder card and keeps its config in the document.

## What the page writes

- **A resize of the person** is written as `resize` operations with the hash of the layout it was made on, 600 ms after the
  last move, without a proposal. A layout that changed elsewhere wins and the page says the size was not saved.
- **A render report** tells the server what was drawn (`POST /api/v3/layout/report`): the hash and the phase of each panel. It
  holds no session name. A report that a layout cannot be rendered makes the server roll it back once to an earlier one.
- **A slot** binding (which session a `bind: slot` terminal shows) is sent to the server, which keeps it in memory only.

`caw layout verify` judges these reports and answers `ok`, `degraded`, `mismatch` or `no_client`.

## How to re-run the spike checks

The splitter library (`react-resizable-panels`) is used on the owner's verdicts in the spike results that
[ADR 0125](decisions/0125-layout-renderer-dependency-and-budget-row.md) links. `layout-host/spike-gate.test.ts` fails while a
row the renderer stands on has no verdict. Run the spikes again after a bump of the library or of React:

1. In a folder outside the repository: `npm install react-resizable-panels@<version> --ignore-scripts --legacy-peer-deps
--save-exact`.
2. From `runtime/`, on Windows, after `npm run build`, with `LAYOUT_SPIKE_DIR` naming that folder:

```bash
npx playwright test -c packages/web/e2e/spikes --workers=1 --output="$LAYOUT_SPIKE_DIR/playwright"
```

3. Read `$LAYOUT_SPIKE_DIR/results/*.json`. The specs only measure; the owner writes the verdicts.

The library is imported by the renderer only, behind one adapter (`layout-host/layout-adapter.ts`), so it can be replaced.

## Invariants

| Invariant                                                 | Proof                                                                      |
| --------------------------------------------------------- | -------------------------------------------------------------------------- |
| A shown panel is mounted, a hidden one is not             | LH-15, `runtime/packages/web/src/layout-host/visibility.test.ts`           |
| A move keeps one socket per terminal and the same program | LH-20, `runtime/packages/web/e2e/terminal/specs/layout-host.spec.ts`       |
| A panel that throws leaves the terminal mounted           | AUD-52, `runtime/packages/web/e2e/terminal/specs/layout-lifecycle.spec.ts` |
| Whatever a layout does, the page calls no process route   | LH-17, `runtime/packages/web/src/layout-host/layout-host.fuzz.test.tsx`    |
| The splitter library is imported by the renderer only     | LH-06, `runtime/packages/web/src/layout-host/LayoutRenderer.test.tsx`      |
