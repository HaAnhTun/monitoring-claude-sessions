# 0125 The layout renderer: react-resizable-panels behind one file, and the budget row of the layout chunk

Status: Accepted (CAW, 2026-12-25). Owner: web layout host (CAW-119). Related: 0041 (dependency policy), 0086 (content security policy), 0101 (the bundle budgets in force), 0120
(the layout document), 0124 (panel registry). Measurements and owner verdicts: [`docs/design/layout-spike-results.md`](../design/layout-spike-results.md).

## Context

A layout document is a tree of splits, tab groups and panels. The Workspace page needs splitters that work with a pointer and with a keyboard, keep a column at a fixed width, and
run under a Content Security Policy without inline script or style. Writing that is a few hundred lines of pointer, keyboard and ARIA code; a library does it, but it costs bytes
on a budget with little room, and a library that fails later must be replaceable.

## Decision

1. **The dependency.** `react-resizable-panels` **4.23.0**, exact, in `packages/web`.

   | Fact        | Value                                                                                                                                      |
   | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
   | Purpose     | `Group`, `Panel`, `Separator` and `useGroupRef` (with the type `Layout`) of the Workspace layout; no other part of the package is imported |
   | Licence     | MIT                                                                                                                                        |
   | Weight      | no dependencies (peers: `react`, `react-dom`); 2.7 MB unpacked; the layout chunk that holds it and our renderer is 17.5 kB gzip            |
   | Maintenance | frequent releases: eight minor versions between 2026-10-31 and 2026-11-14                                                                  |
   | Version     | published 2026-11-14, installed on 2026-12-25 with `--min-release-age=7` from the local npm cache; the registry was not asked for a newer  |

2. **One importer.** Only `layout-host/LayoutRenderer.tsx` imports the library (ESLint, static and `import()`, and a test that reads the sources). If the library fails, that file
   gets our own renderer or another splitter; the adapter and the panels stay.
3. **A pure adapter** (`layout-adapter.ts`) turns the document into a render tree: sizes are strings (a number would mean pixels to the library), a fixed child keeps its pixels
   when the group is resized, a child is named by its anchor (`s.<first panel>` for a split), a minimum comes from the document or else from the type, and a group is keyed by the
   document key the host passes and the path of its split.
4. **A fixed child beside weights.** `320px` beside percentages that add up to 100 gives the fixed child less than 320 px (spike, the mixed child). With equal weights the weighted
   children get no size. With unequal weights the renderer measures the group without its separators once, and sets each share from that length (`resolveSizes`). It measures a frame after the mount: the effects of a group run before those of the groups around it, so a nested group has not its final length before that. Among fixed sizes
   only, the last child takes what is left.
5. **Library ids carry the path of their group** (`lhost.<path>.<anchor>`): the library writes them into the page as element ids, and a panel named `terminal` would otherwise
   take over the id of the skip link.
6. **One narrow rule** (`flatten.ts`): below 900 px the whole layout is one tab group in document order. A wide layout that does not fit has no rule in the host; the validator
   refuses it.
7. **Tab groups** hold the active item only. The item the person picks is page state; the document's `active` is what a fresh page shows. A pointer drag shows a preview and resizes
   once on release, so a terminal gets one resize per gesture.
8. **The budget.** `scripts/check-bundle-budget.mjs` has a row **Layout chunk**: what `LayoutRenderer.tsx` fetches that nothing has fetched before it, limit **20 kB** gzip
   (17.5 kB measured plus 10 percent). The build fails when the text of the library is in an initial chunk or in any chunk outside this one, so whoever draws a layout loads the
   renderer with `import()`.

## The arithmetic of all JS

A row of its own cannot make room in the All JS total: the layout chunk counts in both.

| Build (2026-12-25)                                   | Initial JS | All JS   | Layout chunk |
| ---------------------------------------------------- | ---------- | -------- | ------------ |
| this package (nothing loads the renderer yet)        | 186.0 kB   | 445.2 kB | none         |
| the same with a probe that loads the renderer lazily | 186.4 kB   | 463.4 kB | 17.5 kB      |
| limit in force (ADR 0101)                            | 221 kB     | 446 kB   | 20 kB        |

This package raises no limit: what it ships is inside them. The package that first loads the renderer goes over All JS by at least 17.4 kB. By the owner decision of 2026-12-25 it
raises that limit in ADR 0101 to its own measured size plus 10 percent, never above 600 kB, with the tooling test that pins the number. Initial JS stays at 221 kB.

## Alternatives

- **Our own splitter.** No dependency, but the pointer, keyboard and ARIA behaviour would be written and tested here. It stays the fallback.
- **`react-split-pane`.** A second fallback; not weighed by the spike.
- **Taking the layout chunk out of the All JS sum** (as ADR 0135 did for the GPU chunk). The GPU chunk is fetched on some machines only; the Workspace page draws its layout on every
  machine, so its bytes belong in the total.
- **Percentages computed before the group exists.** The width of the separators is a matter of the style sheet; measuring the panels needs no copy of it.

## Consequences

- A change of the document mounts the groups and the panels inside them anew, and so does crossing 900 px: there is no keep-alive pool. A terminal attaches again from the
  server replay (design 04 D9), which never touches its process. A change of the amounts of sizes only is not one (CAW-125): the document key of the host leaves them out, and
  a group whose sizes changed is given the new ones while its panels stay.
- Weighted shares beside a fixed child are set a frame after the group mounts, so the first frame can show other shares.
- A newer release of the library may exist; an update follows ADR 0041.

## Evidence

- `packages/web/src/layout-host/`: `layout-adapter.test.ts`, `flatten.test.ts`, `LayoutRenderer.test.tsx`, `TabGroup.test.tsx`, `spike-gate.test.ts`.
- Chrome, 2026-12-25, a scratch page that imports the renderer: at 1440 and 900 px a `320px` column beside weights of 5 to 3 is 320 px, the other two are 5 to 3 and nothing
  overflows; after the window shrank to 1100 px the column was still 320 px and the ratio the same.
- Chrome, 2026-12-25, the same kind of page, a fixed child beside weights of 5 to 3 two splits down: measured at the mount the fixed child of 200 px got 792 of
  1077 px; measured a frame later it gets 200 px and the others are 5 to 3, also inside another weighted group.
