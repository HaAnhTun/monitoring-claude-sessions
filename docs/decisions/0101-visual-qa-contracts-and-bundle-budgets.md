# 0101 Browser contracts of the visual system and the bundle budgets

Status: Accepted (CAW, 2026-12-24). Owner: web design system. Closes ADR 0071 decision 12 (budgets, to be reviewed when the last UI work
had landed) and ADR 0073 decision 12 (the executable responsive contract). Amends the bundle budget numbers of ADR 0039, 0097, 0107 and
0135 (only the initial JS limit changed then; the All JS limit changed with CAW-123, decision 7). Related: 0100 (the visual system), 0096 (the workspace layout), 0099 (the access flow), 0126 (the layout host). The
tokens, the contrast figures and the how-to of the harness are in [`docs/design-system.md`](../design-system.md).

## Context

ADR 0100 changed the colours, the font and the scale of every page and added a terminal. Unit tests on a simulated DOM cannot see the
result: overflow at a narrow window, a Vietnamese mark cut off by a fixed row, a proportional font that slipped in, a terminal with too
few columns. ADR 0073 stated a responsive contract in numbers but nothing ran it. The bundle budgets were set before the terminal and the
attention center existed, and ADR 0071 asked for them to be reviewed once the UI work had landed.

## Decision

1. **The contracts run in a real browser.** `packages/web/e2e/qa/{responsive,keyboard,locale,theme}.spec.ts` with `contract.ts` drive the
   installed Chrome against an instance on synthetic data. The pages are the base view of every route, the other tabs of the session page,
   the other sections of Settings and every state of the Workspace. A unit test (`src/app/pages.contract.test.tsx`) holds that list against
   the route table, so a new route without a contract page fails first. They are a gate run on demand, not a step of `npm run ci`.
2. **Matrix.** 1440x900, 1024x768 and 600x900; the Workspace pages also 1920x1080 and 1280x720; light and dark; English
   (`responsive.spec.ts`) and Vietnamese (`locale.spec.ts`). No assertion depends on a fixed wait.
3. **Measurements and assertions.** A rule reads numbers from the drawn page, not a comparison of pictures.

   | Check                  | Rule                                                                                                                                                                                                                                   |
   | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | horizontal page scroll | none                                                                                                                                                                                                                                   |
   | text contrast          | no visible text below 4.5:1 (3:1 for large text)                                                                                                                                                                                       |
   | font                   | no text outside the monospace stack                                                                                                                                                                                                    |
   | text size              | no text below 11 px                                                                                                                                                                                                                    |
   | clipping               | no element whose text is cut off at the bottom                                                                                                                                                                                         |
   | 1024 px                | no clipped table column; no row above the row limit                                                                                                                                                                                    |
   | first rows (1440x900)  | first sessions row and first transcript row above their limits                                                                                                                                                                         |
   | 600 px                 | at least 3 transcript rows in view                                                                                                                                                                                                     |
   | Workspace              | first project row above 110 px; terminal top above 96 px, both under the layout bar (at most 36 px); at least 80 columns                                                                                                               |
   | keyboard               | at most 10 Tab stops before `main`; a visible focus ring on the first 14 stops; menus and popovers return the focus; dialogs keep it; a replaced heading keeps it; single-key shortcuts are silent in a text field and in the terminal |
   | motion                 | reduced motion stops every repeating animation                                                                                                                                                                                         |
   | theme                  | in both themes the resolved terminal colours and `--bg` in Chrome equal `tokens.css`, also after a switch; the stored theme and density are on the document from the first frame                                                       |
   | language               | the choice holds on every page and after a reload, and no English catalogue text stays on a Vietnamese page                                                                                                                            |

4. **Forced-colours column.** One extra column, 1440x900, light, `forced-colors: active`, for the style guide, the Sessions page and the
   Workspace. Its rule: every state dot still draws a disc or a ring that is not the canvas colour.
5. **Ratchet.** A limit on a first row or a row height is the value of the first measured run plus 24 px, and never looser than the bound
   it replaces. Values of the first run (2026-11-22), worst over every page and both themes:

   | Measurement                               | Measured                     | Old bound | Limit in force                                  |
   | ----------------------------------------- | ---------------------------- | --------- | ----------------------------------------------- |
   | tallest row at 1024 px                    | 75 px                        | 80 px     | 80 px (75 + 24 is above the old bound)          |
   | top of the first sessions row, 1440x900   | 250 px                       | 280 px    | 274 px                                          |
   | top of the first transcript row, 1440x900 | 283.5 px (en), 309.5 px (vi) | 300 px    | 300 px; the Vietnamese value is a pinned defect |

   Since the layout system (ADR 0127, decision 6) the user instance has one more row above the layout, the layout bar, also while
   customization is off; it measured 35.5 px. The two Workspace tops, and the pins of the top of the terminal, are counted from under
   that row, so their limits and measured values stand. The row itself is held to 36 px. Nothing else gets the allowance: with a
   proposal, a preview, an error, the "Needs you" strip or a button above the layout the whole height counts, and a project list
   that lies over the page is measured from the top of the page. From the top of the page the two limits are therefore up to 36 px
   more than the numbers of this table.

   **Two states of the layout host are accepted and pinned** (owner, 2026-12-26). With customization on, two states do not meet
   the tops. A change that waits stands above the layout at every size until the person applies or rejects it (terminal top
   253 px and first project row 264 px at 1440 and 1024 px, terminal top 348.5 px at 600 px). At 600 px a layout with more panels
   than the built-in one is a tab group, and its tab list stands above the terminal (190.5 px under the layout bar). Both are
   pinned for exactly those views and sizes in `KNOWN_DEFECTS` (decision 6), in both languages and themes. The limits of 110 px
   and 96 px do not change. The alternative, to draw the change that waits so that it moves nothing, was not taken.

   The design values have no ratchet: 110 px, 96 px, 80 columns, 10 Tab stops, 3 transcript rows. The same run saw 83 columns at 600 px
   (96 at 1024, 127 at 1280, 150 at 1440, 218 at 1920) and at most 7 Tab stops.

6. **Known defects are pinned, not hidden.** Where the product breaks a rule today, `KNOWN_DEFECTS` in `contract.ts` names the page, window
   size, language and measured value. A pinned count must stay exact, a pinned length may not grow by more than 24 px, and a pin that no
   longer shows fails the run. Every page and size without a pin is held to the strict rule.
7. **Bundle budgets**, gzip, measured on a fresh build (2026-12-24) and enforced by `scripts/check-bundle-budget.mjs` after every build:

   | Row                            | Measured | Limit      | Change          |
   | ------------------------------ | -------- | ---------- | --------------- |
   | Initial JS                     | 191.2 kB | **221 kB** | from 200 kB     |
   | All JS (without the GPU chunk) | 496.5 kB | **546 kB** | from 446 kB     |
   | Terminal chunk                 | 94.9 kB  | 105 kB     | none (ADR 0135) |
   | Terminal GPU chunk             | 30.6 kB  | 34 kB      | none (ADR 0135) |
   | Layout chunk                   | 17.5 kB  | 20 kB      | new (ADR 0125)  |
   | CSS total                      | 19.7 kB  | 30 kB      | none (ADR 0097) |
   - **Initial JS.** The rule: keep 200 kB only while the measured value is at most 170 kB; otherwise the limit is the measured value plus
     30 kB, never above 230 kB. The attention center (ADR 0107: its host, stores and strip load with the shell) is part of the initial set,
     and this stage of the program needs the headroom.
   - **All JS.** The owner decision of 2026-12-25 replaces the one of 2026-12-24 that held the row at 446 kB: the row may be raised as
     the layout and control screens need it, each time to the measured value plus 10 percent, never above 600 kB, and each raise is
     recorded here. The first raise: agent control in the browser (ADR 0116) together with the fixes that landed beside it measured
     446.7 kB, so the limit became 492 kB. The second raise: CAW-123 draws the Workspace through the layout host (ADR 0126), which
     loads the layout chunk, one chunk per panel and the layout rules: 496.5 kB measured, so the limit is **546 kB**. The limit of
     the initial JS does not change.
   - **Per-chunk cap.** The cap on the terminal is the "Terminal chunk" row at 105 kB, computed from the module graph of the build manifest.
     An earlier plan named 110 kB on files called `terminal-*`; the tighter limit in force is kept, and no rule reads file names. The build
     also fails when xterm.js or its WebGL renderer reaches the initial set.
   - **No later change of a limit.** A later package that goes over a limit does not raise it: it splits the code with `React.lazy` (which
     helps the initial set) or removes code. Splitting does not lower All JS. The one exception is the All JS row under the rule above, after
     the package has tried to make its code smaller.

8. **Tests of the gate.** `packages/web/src/test/bundle-budget.test.ts` feeds `checkBudget` a synthetic `dist` (over budget, over a chunk
   cap, no manifest); `tests/tooling/web-bundle-budget.test.ts` pins the limits and covers the manifest graph and the page audit.

## Consequences

- All JS had 49.5 kB (about 10 percent) of room when the second raise was measured. The joined build of the layout system and agent
  control then measured 529.4 kB, so 16.6 kB of room is left. A package that needs more raises the limit by the same rule, up to
  600 kB.
- Room made later without a new limit (CAW-195): the restore UI (ADR 0113) took All JS to 446.3 kB. The web build now replaces zod's two
  JSON Schema generator modules, which the browser never calls for a JSON Schema, with stubs (`zodWithoutJsonSchema` in
  `vite.config.ts`): 441.2 kB, initial JS 187.8 kB. One function of those modules, `aggregateChecks`, stays real, because zod reads the
  public limit and format properties of a schema through it (`maxLength`, `maxValue`, `format` and the like). In a built page
  `toJSONSchema` (of a schema and `z.toJSONSchema`) and `~standard.jsonSchema` throw; tests, the dev server and `schemas/**` use the
  real modules.
- Room made later without a new limit (CAW-103): agent control in the browser needed more. The web build now also leaves out two
  things that the browser never reads. zod's English messages (`zodWithoutMessages`, about 0.8 kB): in a built page every zod
  issue says only `Invalid input`; the path of the issue stays. The `summary` and `errors` of each route in the registry
  (`routesWithoutDocs`, about 2.9 kB): in a built page `routes.*.summary` is an empty string and `routes.*.errors` an empty list.
  Tests, the dev server, the server, `docs/api/reference.md` and `schemas/**` use the unchanged sources. All JS then measured
  445.7 of 446 kB, initial JS 182.4 kB, so about 0.3 kB of room is left.
- The first raise of the All JS row (decision 7): the joined build measured 446.7 of 446 kB. Making the code smaller was measured
  first. Removing six message keys that no view reads and leaving the routes of a grant out of the web build gave 446.2 kB. Marking
  every contract schema as free of side effects in a third build rewrite gave 445.8 kB: 0.2 kB of room for more build-only code.
  That was not judged reasonable, so no code was changed for the budget.
- The initial limit allows about 30 kB of growth in what every first load pays. It is served from loopback, and the growth is visible in
  the table that each build prints.
- The browser suite needs an installed Chrome and several minutes, so it does not run in `npm run ci`. A layout change can pass the CI
  gates and fail the contract; whoever changes layout runs the specs.
- The measurements have limits: a background image or gradient is not read by the contrast check, and the pixel values depend on the
  fonts of the machine. The ratchet slack of 24 px absorbs small differences; a machine with other fonts may still differ.
- The pinned defects (clipped boxes of the Workspace, the first project row, the top of the terminal, the Vietnamese transcript row) stay
  open until a package fixes them and removes the pins.

## Alternatives rejected

- **All JS = measured plus 10 percent** (about 485 kB): rejected on 2026-12-24, above the total with the GPU chunk that the owner
  accepted in ADR 0107; the owner decision of 2026-12-25 made it the rule, with a ceiling of 600 kB (decision 7).
- **Initial JS kept at 200 kB:** 8.8 kB of room for the rest of the stage.
- **A second cap on chunks named `terminal-*`:** the build has no chunk of that name, so the rule would pass on everything; the manifest
  graph already measures the terminal whatever the bundler calls its files.
- **Keeping the responsive contract as prose** (ADR 0073 decision 12): nothing would fail when a page broke it.

## Evidence

- `packages/web/e2e/qa/contract.ts` (`MEASURED`, `LIMITS`, `KNOWN_DEFECTS`), the four specs and `e2e/qa/measure-script.ts`.
- `packages/web/scripts/check-bundle-budget.mjs` and the table of the build of 2026-12-24 quoted in decision 7; the All JS row is the
  build of 2026-12-25 with CAW-123.
- ADR 0039, 0071, 0073, 0097, 0100, 0107, 0135.
