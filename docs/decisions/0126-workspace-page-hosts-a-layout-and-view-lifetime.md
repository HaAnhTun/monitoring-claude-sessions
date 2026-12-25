# 0126 The Workspace page hosts a layout; a view lives while it is shown

Status: Accepted (CAW, 2026-12-25). Owner: web layout host (CAW-123). Amends ADR 0096 (the workspace layout) and spec decision Q8. Related: 0101 (bundle budgets), 0120
(the layout document), 0122 (slots), 0123 (layout routes), 0124 (panel registry), 0125 (layout renderer), 0127 (browser pipeline).

## Context

ADR 0096 and Q8 fix the Workspace as two columns: projects and sessions left, the terminal right. A layout document can now describe other arrangements of panels, and the page
needs one code path that draws any of them, without a layout ever being able to start, stop or write to a process. The design had a keep-alive pool of views (a 30 s linger, at
most 4 mounted terminals). The review of that design cut it (F-02): the server replays the screen of a terminal that attaches again (design 04 D9), which never touches its
process, so the pool buys only scrollback at the price of a second lifetime for every view.

## Decision

1. **One code path.** `/` draws a layout document through `layout-host/LayoutHost.tsx`. The two columns of Q8 are the built-in layout `default` of `@mcs/shared/layout`: the
   project list in a column of 320 px (280 px while the window is narrower than 1280 px), the terminal in the rest. The column can now be resized.
2. **Which document.** While customization is off (the default), and while the server gives no answer, the built-in default; `useServerLayout` asks again every 60 s. While it is
   on, the applied document of the server, checked by the layout rules in the page. A document with an error, or one whose drawing throws outside every panel, gives way to the
   last one that was drawn, else to the built-in default, and if even that cannot be drawn the panels stand side by side without the splitter library.
3. **One visibility policy** (`visibility.ts`). A shown panel is mounted and a hidden one (inactive tab) is unmounted at once. There is no pool, no linger and no cap of mounted
   views. At most two terminals are shown; a third, and a second terminal of the same session, show a card in words. A panel that keeps crashing stays off until the page is
   loaded again. A preview draws the panels that may act as frames and mounts nothing of them.
4. **The project list.** Below 1024 px, beside a terminal that follows the selection, it is the overlay it was (the button of the terminal header opens it) and takes no room in
   the layout. A terminal that the breaker switched off, or that the cap refuses, has no header: beside it the list stays in the layout. Folded by the person, or absent because terminals cannot run, its slot takes no room. The stored fold applies only while the list has a slot of its own beside
   the shown terminal of the selection, whose header holds the button that unfolds it; elsewhere (no such terminal, a list in a tab) the list is shown. In a layout without such a terminal it is an ordinary panel. Below 900 px
   the other panels are one tab group in document order (ADR 0125), so the default page stays one pane.
5. **What no layout can take away.** The "Needs you" strip and a way to start a session: the project list has both; while no list can be used, the host draws the strip and a
   "New session" button above the layout. A list in an inactive tab, one that shows its crash card or that the crash breaker
   switched off, a preview frame and a drawer without a button to open it do not count. A terminal whose crash card is showing has no header, so a drawer beside it has no button: it stays a drawer (a column or
   a tab would mount the terminal anew) and the host draws both, and a folded column is shown until the header is back.
6. **One `h1`.** The first shown terminal of the selection owns it (and the id `terminal` of the skip link). While it is not there yet (its chunk loads), and in a layout without
   such a terminal, the host draws a hidden heading; the focus a navigation gave it moves to the heading that replaces it.
7. **A size floor** stays with the terminal panel (ADR 0124): a box under 160 by 64 px mounts no view, so no sliver resizes a process.

## Consequences

- A change of the document mounts its groups and panels anew, and so does crossing 900 px. A change of the amounts of sizes only mounts nothing anew (CAW-125), so a resize of
  the person keeps the views and their sockets. A terminal that is mounted anew attaches again from the replay; the process, its pid and its screen stay.
  Scrollback beyond the replay is lost. A keep-alive pool is a later package, to be built if spike item 2 holds and people report lost scrollback. The focus is not given back to
  a panel after a move.
- All JS grows by the layout chunk, one chunk per panel and the layout rules of `@mcs/shared/layout`; the limit of ADR 0101 is 546 kB.
- The CSS of the page no longer has a grid of two columns: the widths are those of the document.
- The attention strip of a layout without a project list stands above the layout, not inside a column.

## Alternatives rejected

- **A keep-alive pool with portals** (design G2 section 7.4). More code and a second lifetime per view, for scrollback only.
- **The old page beside a layout page.** Two code paths to keep equal, and the default layout would never be tested by use.
- **The strip as a panel.** A layout could then hide the sessions that wait for the person.

## Evidence

- `packages/web/src/layout-host/`: `visibility.test.ts` and `LayoutHost.test.tsx` (LH-15, LH-16, LH-18), `layout-host.fuzz.test.tsx` (LH-17, 200 seeded sequences, no process
  route and no write).
- `packages/web/e2e/terminal/specs/layout-host.spec.ts` (LH-19, LH-20): a real pseudo console and the built app.
- `packages/web/src/pages/workspace/WorkspacePage.test.tsx` passes with its cases unchanged.
