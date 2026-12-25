# Design system of the web app

The visual system of the web UI: its tokens, its contrast figures, its type rules, the browser harness that checks it and the bundle
budgets. The decisions behind it are [ADR 0100](decisions/0100-caw-visual-system.md) (colour, type, shape, terminal tokens) and
[ADR 0101](decisions/0101-visual-qa-contracts-and-bundle-budgets.md) (browser contracts and budgets).

`runtime/packages/web/src/styles/tokens.css` is the source of every value on this page. When this page and that file differ, the file is
right and this page has to be corrected. All paths below are relative to `runtime/packages/web/` unless they start with `docs/`.

## Rules for a change

- A style sheet consumes tokens. It holds no colour literal (`#hex`, `rgb(`, `hsl(` and the other colour functions) outside
  `tokens.css`, no `font-family` other than `var(--mono)` or `var(--font)`, no `color: var(--faint)` and no `var()` that names no
  token (the few runtime properties are listed by name). `src/styles/tokens-usage.test.ts` checks this.
- A colour is written once: the plain `:root` block holds the light value, the `@supports` block holds `light-dark(light, dark)`.
  There is no second block of dark values.
- A new colour pair that a component draws is added to `src/lib/tokens-contrast.test.ts` first. The test fails below 4.5:1 for text
  and 3:1 for non-text marks, in both themes.
- Font weights are 400, 500 and 600. A `transition` never lists `outline` or `all`.
- Cascade layers are `tokens, base, layout, components, pages`, one file per feature (`src/styles/index.css`).

## Colour tokens

| Token                                                    | Light                             | Dark                           |
| -------------------------------------------------------- | --------------------------------- | ------------------------------ |
| `--bg` page and terminal background                      | `#f5f2ea`                         | `#141414`                      |
| `--surface` sidebar, top bar, cards, popovers            | `#fcfbf7`                         | `#1b1b1b`                      |
| `--surface-2` hover fill, chips, table header            | `#ece8dd`                         | `#242424`                      |
| `--selected`                                             | `#ebe4d2`                         | `#262a2f`                      |
| `--border`                                               | `#ddd8ca`                         | `#2c2c2c`                      |
| `--border-strong`                                        | `#c7c0ac`                         | `#3d3d3d`                      |
| `--control-border` input and toggle boundary             | `#7d7662`                         | `#767676`                      |
| `--text`                                                 | `#2a2723`                         | `#d4d4d4`                      |
| `--strong` titles, selected text                         | `#14110d`                         | `#f0f0f0`                      |
| `--text-muted`                                           | `#5f584a`                         | `#9a9a9a`                      |
| `--faint` decoration and disabled marks only, never text | `#aaa38f`                         | `#5e5e5e`                      |
| `--accent` (= `--focus`) text, controls, focus ring      | `#a84826`                         | `#d97757`                      |
| `--accent-contrast`                                      | `#ffffff`                         | `#141414`                      |
| `--brand` marks only (logo, favicon), declared once      | `#d97757`                         | `#d97757`                      |
| `--selection` text and terminal selection                | `#ddc9b0`                         | `#3a4a5e`                      |
| `--role-user`                                            | `#566882`                         | `#8da2c0`                      |
| `--role-assistant`                                       | `#6b6558`                         | `#a8a8a8`                      |
| `--role-tool`                                            | `#7a6a52`                         | `#b3a58c`                      |
| `--backdrop` dialog scrim                                | `rgb(20 17 13 / 0.35)`            | `rgb(0 0 0 / 0.55)`            |
| `--elev-1`                                               | `0 1px 2px rgb(60 45 20 / 0.06)`  | none (transparent)             |
| `--elev-2`                                               | `0 6px 18px rgb(60 45 20 / 0.14)` | `0 8px 24px rgb(0 0 0 / 0.55)` |

The accent orange marks interaction only (selection bar, primary button, links, focus ring). It is never a state colour. The exact
orange `#d97757` is too light for text on the cream surface, which is why the light theme has a darker `--accent` and `--brand`
keeps the orange.

## State colours

Tokens are `--state-<state>-{dot,fg,bg}`. A tint (`bg`) is the label colour mixed into the surface, 10 % in the light theme and 14 %
in the dark one. The word always accompanies the colour; the dot shape is a second cue.

| State             | Dot, label (light)   | Dot, label (dark)    | Tint light / dark     | Shape                            |
| ----------------- | -------------------- | -------------------- | --------------------- | -------------------------------- |
| working           | `#3d6fd6`, `#2a58b8` | `#7aa2f7`, `#7aa2f7` | `#e7ebf1` / `#282e3a` | solid, slow pulse                |
| waiting for input | `#0e8aa6`, `#0b6b80` | `#5cc8e0`, `#5cc8e0` | `#e4edeb` / `#243337` | ring                             |
| turn ended        | `#7d7766`, `#5b5649` | `#8c8c8c`, `#a8a8a8` | `#ecebe6` / `#2f2f2f` | solid                            |
| completed         | `#2f8f48`, `#1f6b31` | `#6cc785`, `#6cc785` | `#e6ede3` / `#26332a` | solid                            |
| failed            | `#d03a2f`, `#b3261e` | `#e06c75`, `#e8767f` | `#f5e6e1` / `#382829` | solid                            |
| stale             | `#a86e00`, `#8a5a00` | `#e2c070`, `#e2c070` | `#f1ebde` / `#373227` | solid, dashed ring when inferred |
| unknown           | `#8a4cc7`, `#7035a8` | `#c4a2ff`, `#c4a2ff` | `#eee7ef` / `#332e3b` | solid                            |

A badge is an 8 px dot plus a word in the label colour. Only failed, stale and inferred states get the tint, and an inferred state a
1 px dashed border. With forced colours the dots are redrawn in system colours, so they stay visible.

The recency marks of the project folders are aliases, always next to the relative time as text: `--recency-full` (the completed
dot), `--recency-half` (the stale dot), `--recency-none` (`--faint`).

## Terminal tokens

| Token            | Light     | Dark      | Token                   | Light     | Dark      |
| ---------------- | --------- | --------- | ----------------------- | --------- | --------- |
| `--ansi-black`   | `#2a2723` | `#2a2a2a` | `--ansi-bright-black`   | `#6b6558` | `#8c8c8c` |
| `--ansi-red`     | `#b3261e` | `#e06c75` | `--ansi-bright-red`     | `#c4352c` | `#ef8a92` |
| `--ansi-green`   | `#1f6b31` | `#6cc785` | `--ansi-bright-green`   | `#2a7a3d` | `#86d99b` |
| `--ansi-yellow`  | `#7a5200` | `#e2c070` | `--ansi-bright-yellow`  | `#8a5a00` | `#f0d38a` |
| `--ansi-blue`    | `#2a58b8` | `#7aa2f7` | `--ansi-bright-blue`    | `#2f62cc` | `#9bb9fa` |
| `--ansi-magenta` | `#7035a8` | `#bb9af7` | `--ansi-bright-magenta` | `#8a4cc7` | `#cdb4fb` |
| `--ansi-cyan`    | `#0b6b80` | `#56b6c2` | `--ansi-bright-cyan`    | `#08758c` | `#7ccbd6` |
| `--ansi-white`   | `#4a453b` | `#d4d4d4` | `--ansi-bright-white`   | `#14110d` | `#f0f0f0` |

Aliases: `--term-bg` = `--bg`, `--term-fg` = `--text`, `--term-cursor` = `--text`. In the light theme ANSI white and bright white are
dark on purpose, so that a program printing white text on a cream page stays legible. The terminal receives these values as an object
(`src/lib/term-theme.ts`), read through a probe element because `getPropertyValue` returns the unresolved `light-dark()` text.

## Contrast figures

Each row shows the worst ratio of its group, with the surface or tint where it occurs. "Four surfaces" are `--bg`, `--surface`,
`--surface-2` and `--selected`. The figures were computed from `tokens.css` with the parser and the WCAG formula of the token test
(`src/test/css-tokens.ts`). The test gates every single pair; it prints no table, so recompute these rows when a colour changes. Run
the gate from `runtime/`:

```bash
npx vitest run --project web packages/web/src/lib/tokens-contrast.test.ts
```

| Pair                                                                | Minimum    | Light                         | Dark                          |
| ------------------------------------------------------------------- | ---------- | ----------------------------- | ----------------------------- |
| text on the four surfaces                                           | 4.5:1      | 11.72 (selected)              | 9.74 (selected)               |
| strong on the four surfaces                                         | 4.5:1      | 14.84 (selected)              | 12.67 (selected)              |
| muted text on the four surfaces                                     | 4.5:1      | 5.55 (selected)               | 5.13 (selected)               |
| accent text on the four surfaces                                    | 4.5:1      | 4.57 (selected)               | 4.62 (selected)               |
| focus ring on the four surfaces                                     | 3:1        | 4.57 (selected)               | 4.62 (selected)               |
| control border on the four surfaces                                 | 3:1        | 3.57 (selected)               | 3.18 (selected)               |
| role user / assistant / tool on the four surfaces                   | 3:1        | 4.48 / 4.57 / 4.13 (selected) | 5.54 / 6.07 / 5.97 (selected) |
| accent button text                                                  | 4.5:1      | 5.80                          | 5.90                          |
| working label on its tint / on the four surfaces                    | 4.5:1      | 5.51 / 5.20                   | 5.41 / 5.73                   |
| waiting label on its tint / on the four surfaces                    | 4.5:1      | 5.14 / 4.83                   | 6.73 / 7.42                   |
| ended label on its tint / on the four surfaces                      | 4.5:1      | 6.13 / 5.77                   | 5.63 / 6.07                   |
| completed label on its tint / on the four surfaces                  | 4.5:1      | 5.49 / 5.17                   | 6.38 / 6.97                   |
| failed label on its tint / on the four surfaces                     | 4.5:1      | 5.38 / 5.15                   | 4.87 / 5.04                   |
| stale label on its tint / on the four surfaces                      | 4.5:1      | 4.99 / 4.67                   | 7.29 / 8.25                   |
| unknown label on its tint / on the four surfaces                    | 4.5:1      | 6.26 / 5.99                   | 6.25 / 6.85                   |
| text on any state tint (worst)                                      | 4.5:1      | 12.24 (failed)                | 8.60 (stale)                  |
| muted text on any state tint (worst)                                | 4.5:1      | 5.80 (failed)                 | 4.53 (stale)                  |
| state dot on the four surfaces (worst of seven)                     | 3:1        | 3.18 (waiting, selected)      | 4.29 (ended, selected)        |
| terminal text and cursor on the terminal background                 | 4.5:1, 3:1 | 13.29                         | 12.43                         |
| terminal text on the selection                                      | 4.5:1      | 9.24                          | 6.10                          |
| ANSI colours on the terminal background (worst, without dark black) | 4.5:1      | 4.75 (bright green)           | 5.48 (bright black)           |
| brand mark on the surface                                           | 3:1        | 3.02                          | 5.52                          |
| information only: `--faint` on the surface                          | none       | 2.43                          | 2.66                          |
| information only: dark ANSI black (a background colour of programs) | none       | not applicable                | 1.28                          |

The dark theme separates areas with 1 px lines, not fills: surface against page is 1.07:1 and line against page 1.32:1. No text or
control boundary depends on either.

## Type: the monospace stack and Vietnamese

```css
--mono:
  "Cascadia Mono", "Cascadia Code", Consolas, "SF Mono", Menlo,
  "DejaVu Sans Mono", "Liberation Mono", "Courier New", "Segoe UI Symbol",
  monospace;
--font: var(--mono);
```

The whole UI uses this one stack and no web font is shipped. The browser falls back per glyph, so the order matters.

| Font            | Vietnamese letters (of 134) | Terminal glyphs Claude Code draws (of 46) |
| --------------- | --------------------------- | ----------------------------------------- |
| Consolas        | 134                         | 33                                        |
| Courier New     | 134                         | 27                                        |
| Lucida Console  | 42                          | 25                                        |
| Segoe UI        | 134                         | 10                                        |
| Segoe UI Symbol | 32                          | 46                                        |

- Vietnamese is guaranteed on Windows by Consolas, whether or not Cascadia is installed.
- `Segoe UI Symbol` stands after Consolas and Courier New, so Vietnamese never lands on it, and supplies the missing terminal glyphs.
- Lucida Console and every proportional family are never listed (a test checks the order and the exclusions).
- Advance widths differ (Cascadia 0.586 em, Consolas 0.550 em). Size widths in `ch`, `rem` or `minmax(0, 1fr)`, never from one font.
- Consolas has regular and bold only, so weight 500 renders as 400 there. Build hierarchy from colour and weight 600.
- Stacked Vietnamese marks need room: the text scale keeps a line height of at least 1.35, the terminal uses `lineHeight: 1.2`, and
  the browser contract fails on any element whose text is cut off at the bottom.
- `text-transform: uppercase` is not used. Every user-facing text comes from `src/i18n/messages/en.ts` and `vi.ts`.

The coverage figures were measured from the font files of one Windows 11 machine without Cascadia Mono.

## Scale, shape, space, density, focus

| Token                                                                   | Comfortable (default)                                      | Compact    |
| ----------------------------------------------------------------------- | ---------------------------------------------------------- | ---------- |
| `--fs-xs` / `sm` / `md` / `lg` / `xl` / `2xl`                           | 11 / 12 / 13 / 15 / 18 / 24 px                             | same       |
| `--lh-xs` to `--lh-2xl`                                                 | 16 / 18 / 20 / 22 / 26 / 32 px                             | same       |
| `--lh`                                                                  | 1.5                                                        | 1.35       |
| `--fw-regular` / `medium` / `semibold`                                  | 400 / 500 / 600                                            | same       |
| `--radius-sm` / `radius` / `radius-lg` / `radius-pill`                  | 3 / 4 / 6 / 999 px (pill for filter chips only)            | same       |
| `--border-w`                                                            | 1 px                                                       | same       |
| `--d` (factor of `--sp-1` to `--sp-8` = 2, 4, 8, 12, 16, 24, 32, 48 px) | 1                                                          | 0.75       |
| `--ctl-h` / `--ctl-h-inline`                                            | 30 / 24 px                                                 | 26 / 24 px |
| `--row-h` (table, card and timeline rows)                               | 36 px                                                      | 28 px      |
| `--row-h-list` (sidebar and menu rows)                                  | 26 px                                                      | 24 px      |
| `--topbar-h`                                                            | 40 px                                                      | 40 px      |
| `--side-w` / `--side-w-rail`                                            | 240 / 56 px                                                | same       |
| `--list-w` (project list of the Workspace)                              | 320 px from 1280 px, 280 px from 1024 px, an overlay below | same       |
| `--focus-ring`                                                          | `2px solid var(--focus)`, offset 2 px                      | same       |
| `--t-fast` / `--t-med`                                                  | 120 / 200 ms, stopped by `prefers-reduced-motion`          | same       |

- Headings: `h1` 18 px, `h2` 15 px, `h3` 13 px, all 600.
- No interactive target is smaller than 24 px (WCAG 2.2).
- Breakpoints (media queries use the literal values): 1280, 1199 (navigation rail), 1023 (list overlay), 899 (cards and menu
  sheet), 600 (smallest supported width).
- A terminal pane marks focus with an inset 1 px accent line, which covers no column.

## Layout host

The styles of the layout host are one file, `src/styles/layout-host.css`, and every selector in it starts with `.lhost`
(`--lh-*` already names line heights). It uses tokens and system colours only, no colour of its own.

- A separator is `var(--border)`, drawn as a bar between the panels of a row or a column; its keyboard focus is the focus ring.
- A `frame` panel is a card with the status line of the other panels; a `bare` panel is a plain box that scrolls itself. A body
  that holds more than it shows is a named stop of Tab.
- A chosen tab has an accent bar, and a mark that stays in forced colours (AUD-63, `e2e/terminal/specs/layout-a11y.spec.ts`).
- Reduced motion leaves no endless animation; the splitter library ships no style sheet and sets sizes through the CSSOM.

How the host decides what is drawn: [layout-host.md](layout-host.md).

## Visual QA harness

The harness is in `e2e/qa/`. It opens views of the app in the installed Chrome, takes a picture of each and measures the page, so
that a layout can be judged by numbers as well as by eye. It starts its own instance on synthetic data (ports 18500 to 18599) and
never reads the real Claude home. Run one harness command at a time, and not next to a build.

### Run it

From `runtime/`, after `npm ci`. Build first: the instance serves the built web app and runs the built CLI. `MCS_SHOTS_DIR` is
required and must be a folder **outside** the repository.

```bash
npm run build
export MCS_SHOTS_DIR=/path/outside/the/repository      # PowerShell: $env:MCS_SHOTS_DIR = 'D:\shots'
npx playwright test -c packages/web/e2e/qa/playwright.config.ts shots                               # pictures
npx playwright test -c packages/web/e2e/qa/playwright.config.ts responsive keyboard locale theme    # contracts
npx playwright test -c packages/web/e2e/qa/playwright.config.ts qa-selftest                         # the tool itself (empty folder)
```

| Variable              | Read by | Meaning (default)                                                                         |
| --------------------- | ------- | ----------------------------------------------------------------------------------------- |
| `MCS_SHOTS_DIR`       | all     | output folder (required)                                                                  |
| `MCS_SHOTS_VIEWS`     | `shots` | comma-separated view ids (`all`)                                                          |
| `MCS_SHOTS_VIEWPORTS` | `shots` | `WIDTHxHEIGHT` list, width 500 or more (`1440x900,1024x768,600x900`, plus the wide sizes) |
| `MCS_SHOTS_THEMES`    | `shots` | `light`, `dark` (both)                                                                    |
| `MCS_SHOTS_LOCALES`   | `shots` | `en`, `vi` (both)                                                                         |
| `MCS_SHOTS_MODE`      | `shots` | `live` or `fixture` forces the mode (each view's own)                                     |
| `MCS_PW_CHANNEL`      | all     | browser channel (`chrome`; empty for the bundled Chromium)                                |

The view ids are in `e2e/qa/views.ts`. A `live` view runs against the real instance; a `fixture` view gets its API answers, and the
terminal socket, from a fake. The `styleguide` view draws every primitive and state with the real style sheets, and
`styleguide-focus` shows the focus ring on it. Views marked `wide` are also taken at 1920x1080 and 1280x720. The `workspace`,
`sessions` and `styleguide` views are also taken with forced colours.

To check one change, narrow the run:

```bash
MCS_SHOTS_VIEWS=sessions,styleguide MCS_SHOTS_THEMES=dark npx playwright test -c packages/web/e2e/qa/playwright.config.ts shots
```

### Read the output

A picture is named `<view>__<width>x<height>__<theme>__<language>.png` (`light-forced` as the theme for forced colours); the
contract specs put `contract__` in front. `index.json` holds `{ "version": 1, "files": [...] }`, one record per picture. A new run
replaces records of the same file name and keeps the others, so use an empty folder for a clean report.

| Field                                                                                 | Meaning                                                               |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `file`, `view`, `mode`, `state`, `viewport`, `theme`, `locale`, `forcedColors`, `url` | what the picture shows                                                |
| `status`, `error`                                                                     | `failed` when the view could not be opened or measured                |
| `consoleErrors`                                                                       | console errors and uncaught exceptions of the page                    |
| `measure.pageOverflowX`                                                               | px of horizontal page scroll                                          |
| `measure.maxRowHeight`, `measure.firstRowTop`                                         | tallest row and the top of the first row, px                          |
| `measure.tabStopsBeforeMain`, `measure.clippedColumns`                                | Tab stops before `main`; table columns cut off                        |
| `measure.lowContrastTexts`, `worstContrast`, `worstContrastNode`                      | texts below 4.5:1 (3:1 for large text) and the worst one              |
| `measure.nonMonoText`, `tinyText`, `clippedText`                                      | texts outside the monospace stack, below 11 px, cut off at the bottom |
| `measure.terminal`                                                                    | `cols`, `rows`, `top`, `heightRatio` of the terminal, or null         |
| `contract.checks`                                                                     | contract records only: each rule with `value`, `wanted` and `ok`      |
| `contract.problems`, `contract.known`                                                 | what fails the run; the ids of pinned known defects that showed       |

A picture run fails only when a view cannot be shot, so read the numbers: list the records that failed or broke a rule with

```bash
node -e "const index = require(require('node:path').resolve(process.env.MCS_SHOTS_DIR, 'index.json')); for (const f of index.files) if (f.status !== 'ok' || f.contract?.problems.length) console.log(f.file, f.error ?? f.contract.problems)"
```

and look at the pictures of the views you changed. Do not commit pictures.

### When a contract fails

The rules, the limits and the table of known defects are in `e2e/qa/contract.ts`; ADR 0101 states them. Fix the layout. A
violation that stays on purpose is pinned in `KNOWN_DEFECTS` with its page, size and measured value, and the entry goes when the
defect is fixed. Do not raise a limit to get a green run.

## Bundle budgets

`npm run build` runs `scripts/check-bundle-budget.mjs`, which prints a table of gzip sizes, writes `dist/build-report.json` and fails
the build over a limit. The limits and the rule for changing them are in ADR 0101.
