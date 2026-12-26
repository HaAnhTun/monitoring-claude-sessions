# Browser proofs of the layout host

What the layout host does in a real browser: the life of a terminal while its layout changes, and keyboard and accessibility.
It covers the browser layer; the engine and server layers are in [the lifecycle audit](layout-lifecycle-audit.md). The design
is [ADR 0126](../decisions/0126-workspace-page-hosts-a-layout-and-view-lifetime.md) and
[ADR 0127](../decisions/0127-browser-pipeline-polling-preview-undo-and-client-body-limit.md).

## Method

Playwright drives the built app in Chrome against one real instance per spec file: a real pseudo console, the fake claude of
the testkit and, for a panel crash, the chunk of one panel answered with a module that throws. The suites run on Windows only:

```bash
npm run build
npx playwright test -c packages/web/e2e/terminal/playwright.config.ts layout-lifecycle layout-a11y
```

Every assertion is a measurement: the answer of `/pid`, the sockets of the page and the viewers of the server, the columns
and rows of the terminal, the resize frames the page sent, the verdict on its render report, the focused element, the rules
of axe and the facts of `e2e/qa/measure.ts`. No screenshot is compared.

After a gesture the lifecycle spec asks for all of these at once: the same program, one socket for each visible terminal, at
least 80 columns, at most one resize frame and that of the size the terminal ends with, and the verdict `ok`.

## Lifecycle (`layout-lifecycle.spec.ts`)

| Id     | Gesture                                                                                                  |
| ------ | -------------------------------------------------------------------------------------------------------- |
| AUD-50 | A smaller window and back, a separator, a move, a tab switch, hide and show, a switch of layout and back |
| AUD-51 | A reload, the browser tab closed and opened again, the Overview page and back                            |
| AUD-52 | A panel that crashes, twice more until the breaker switches it off; the terminal is never mounted anew   |
| AUD-53 | A window of 899 px (one tab group) and back                                                              |
| AUD-54 | A proposal waiting, previewed (no socket, no resize), applied and undone, in English and Vietnamese      |
| AUD-55 | A second browser follows each change with one socket of its own                                          |

## Keyboard and accessibility (`layout-a11y.spec.ts`), in English and Vietnamese

| Id     | What                                                                                                                          |
| ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| AUD-60 | Tab reaches the layout menu, the proposal buttons and the separators; arrows, Home, End; the tab group; focus after a preview |
| AUD-61 | The New session control of a layout without a project list starts a session by keyboard                                       |
| AUD-62 | axe and `measure` on the proposal bar, a smaller window, the preview, the undo notice and the narrow window, in both themes   |
| AUD-63 | Forced colours keep the separators, their focus mark and the chosen tab; reduced motion leaves no endless animation           |
| AUD-64 | A crash card and a refused proposal pass axe and use the page font                                                            |

## Views of the QA harness

`e2e/qa/views.ts` has four views with customization on: `layout-tabs`, `layout-two-terminals`, `layout-proposal` and
`layout-preview`. Each has a terminal side, so the browser contract suite (`e2e/qa/contract.ts`) walks them at every window
size, theme and language; below 900 px they are the narrow tab group.

## What the proofs found and fixed

| Finding                                                                                                                                                                | Fix                                                         | Regression test                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------- |
| A terminal that was mounted anew sent two sizes (135 then 136 columns): the DOM renderer rounds the cell size from the columns of the moment                           | One fit runs until the proposal holds and sends one size    | AUD-56 (`useTerminalConnection` tests) |
| A window that did not own the size took it back when a layout change removed its focused terminal: ConPTY asks for focus reports, and the blur report counted as a key | A focus report goes to the program and takes no size        | AUD-57, AUD-55                         |
| The body of a panel that scrolls could not be reached by keyboard (axe `scrollable-region-focusable`)                                                                  | A body that holds more than it shows is a named stop of Tab | AUD-65 (`InstanceFrame` tests), AUD-62 |
| The error of a crash card and the codes of a refused proposal were in the browser's monospace font                                                                     | `<code>` of the host takes the page font                    | AUD-64                                 |
| A card in a panel that was too short shrank and cut its rows (`clippedText`)                                                                                           | The card keeps its height and the panel scrolls             | view `layout-proposal` at 1024 px      |

## Recorded, not fixed

- The layout bar is drawn whenever the server answers the layout route, with customization off too (the row holds the
  Layouts menu). It adds about 35 px above the terminal and the project list of every Workspace page, so the contract rules
  `terminalTop` and `listFirstRowTop` (design 05 section 7.4) fail on the Workspace views, old and new alike, and the pins of
  `KD-terminal-top` read as grown. A waiting proposal adds about 123 px more. Where the menu goes is a design decision.
  Settled later (ADR 0101 decision 5): the tops are counted from under the menu row, and the state of a waiting proposal and
  the tab list of a narrow window are accepted and pinned.
- A move gives both sides of a row the same weight, so the project list loses its width in pixels. In a 1280 px window the
  moved terminal then has 76 columns: its floor of 600 px (`TERMINAL_MIN_WIDTH_PX`) is about 75 columns at the default font.
  The lifecycle spec moves the terminal in a 1440 px window, where it keeps 87.
- StrictMode mounts twice in a development build only. The browser tests run the built app; the StrictMode cases are in the
  component tests of the host (`LayoutHost.test.tsx`).
- Not covered: Linux and macOS (terminals are Windows only), a real Claude Code, and what a screen reader speaks.
