# UX and accessibility audit of the Workspace, first release

Audit of 2026-12-25 (CAW-89). It covers the workspace UI as built, with the surfaces of this release: the "Needs you" strip, the folder chip, the titles of live rows,
the header of a pane and its link to the monitor, the attention settings, the two words of `waiting_input` in the tiles and lists, and the shortcuts dialog. The restore
and control surfaces of the next stage are not part of it.

## Method

The browser audit is `runtime/packages/web/e2e/qa/ux-audit.spec.ts` (TC-AUDUX-01 to 13), on the QA harness with the fake API and the canned terminal socket, in the
installed Chrome. The views it walks are the entries of `e2e/qa/views.ts` named `workspace-attention`, `workspace-attention-collapsed`, `workspace-attention-header`,
`workspace-shortcuts`, `settings-attention`, `overview-attention-words` and `sessions-attention-words`. Component tests carry the same ids.

- Matrix: 360, 600, 900, 1280, 1680 and 1920 px wide, light and dark, English and Vietnamese (24 columns, 7 surfaces each). 360 px is emulated by the browser context:
  a real headless window has no width below 500 px.
- Per surface and column: horizontal scroll of the page and of the surface, contrast of every visible text (4.5:1, or 3:1 for large text), text below 11 px, text outside
  the monospace stack, and axe-core with its default rules.
- Keyboard: Tab order, one Tab stop per list, arrow keys, the key `n`, skip links, Escape, focus restore, the terminal keeping its keys.
- 200 percent zoom (640x360 and 720x450, which are 1280x720 and 1440x900 at 200 percent), forced colours, reduced motion.
- Token pairs in light and dark are held by `src/lib/tokens-contrast.test.ts`; forced colours use the system colours.
- No literal user-facing text is held by `src/i18n/no-literal-text.test.ts`.

Pictures are written to `MCS_SHOTS_DIR`, outside the repository, and are not committed. Their names are `audit__<view>__<width>x<height>__<theme>__<language>.png`,
`audit__forced__<view>.png` and `audit__zoom__workspace-attention__<size>.png`, with the measured values in `audit-<column>.json` and `audit-zoom-<size>.json`.

axe and these measurements find part of the problems only. **A screen reader was not run**; the manual step with NVDA and Edge is registered with the documentation of
this release.

## Measured values after the fixes

| Surface (view)                  | Lowest contrast, light | Lowest contrast, dark | Page scroll | axe violations | Text below 11 px |
| ------------------------------- | ---------------------- | --------------------- | ----------- | -------------- | ---------------- |
| `workspace-attention`           | 4.99                   | 4.87                  | 0 px        | 0              | 0                |
| `workspace-attention-collapsed` | 4.99                   | 4.87                  | 0 px        | 0              | 0                |
| `workspace-attention-header`    | 4.83                   | 5.13                  | 0 px        | 0              | 0                |
| `workspace-shortcuts`           | 4.99                   | 4.87                  | 0 px        | 0              | 0                |
| `settings-attention`            | 4.99                   | 5.52                  | 0 px        | 0              | 0                |
| `overview-attention-words`      | 4.99                   | 4.87                  | 0 px        | 0              | 0                |
| `sessions-attention-words`      | 4.99                   | 4.87                  | 0 px        | 0              | 0                |

Vietnamese: no surface scrolls sideways and nothing sticks out of one. Reduced motion: no running animation on any surface. Forced colours: every control of every
surface draws a focus outline, and every state dot and activity mark is drawn.

Size of the build (gzip), before and after the fixes; no budget changed:

| Part               | Before   | After    | Limit    |
| ------------------ | -------- | -------- | -------- |
| Initial JS         | 191.2 kB | 191.2 kB | 221.0 kB |
| All JS             | 441.3 kB | 441.8 kB | 446.0 kB |
| Terminal chunk     | 94.9 kB  | 94.9 kB  | 105.0 kB |
| Terminal GPU chunk | 30.6 kB  | 30.6 kB  | 34.0 kB  |
| CSS total          | 19.7 kB  | 19.8 kB  | 30.0 kB  |

All JS has 4.2 kB left below its limit.

## Findings

Severity: **critical** (a person cannot use the application, or can act on the wrong terminal without noticing), **high** (a function cannot be reached or used with the
keyboard or at a supported size or zoom, the focus is lost to the document, or an accessibility gate fails), **medium** (harder to use, with a way around), **low**
(cosmetic or a small cost), **info**. Critical and high findings are fixed; the others are recorded with the reason for accepting them.

No critical finding. Ten high findings, all fixed.

| Id        | Severity | Surface                  | Finding                                                                                  | Status   |
| --------- | -------- | ------------------------ | ---------------------------------------------------------------------------------------- | -------- |
| AUDUX-F1  | high     | skip links               | "Skip to terminal" pointed at nothing while no terminal was open                         | fixed    |
| AUDUX-F2  | high     | strip                    | Every row and button of the strip was a Tab stop of its own                              | fixed    |
| AUDUX-F3  | high     | strip                    | "Mark as seen" and "Dismiss all" dropped the focus to the document                       | fixed    |
| AUDUX-F4  | high     | strip                    | The accessible name of "Mark as seen" did not contain its visible words                  | fixed    |
| AUDUX-F5  | high     | strip, key `n`           | A row of the terminal that was already open did nothing                                  | fixed    |
| AUDUX-F6  | high     | skip links, project list | "Skip to project list" did nothing while the list was closed or folded away              | fixed    |
| AUDUX-F7  | high     | project list             | Focus was lost, or the list could not be brought back, from the notice of the empty pane | fixed    |
| AUDUX-F8  | high     | project list, strip      | At 200 percent zoom the folder list had no height                                        | fixed    |
| AUDUX-F9  | high     | pane header              | A long title broke the name of the terminal over several lines                           | fixed    |
| AUDUX-F10 | high     | attention settings       | "Allow notifications" dropped the focus to the document and said nothing                 | fixed    |
| AUDUX-F11 | medium   | shortcuts dialog         | In a short window the dialog opens scrolled to its end                                   | accepted |
| AUDUX-F12 | medium   | folder chip              | A closed folder with a chip cuts its name to a few letters                               | accepted |
| AUDUX-F13 | medium   | terminal status line     | An ended or reconnected terminal can be announced twice                                  | accepted |
| AUDUX-F14 | low      | tiles                    | What "Needs you" and "Ready for prompt" count is in a tooltip only                       | accepted |
| AUDUX-F15 | low      | titles                   | A cut title is complete only in its tooltip                                              | accepted |
| AUDUX-F16 | low      | attention settings       | The delay field and its group have the same name                                         | accepted |
| AUDUX-F17 | low      | skip links               | On the locked Workspace "Skip to project list" goes to the main region                   | accepted |
| AUDUX-F18 | info     | strip                    | The strip stands below the folder list, not above the filter as first designed           | accepted |
| AUDUX-F19 | info     | pane header              | Below 600 px the header is tall and the terminal has fewer than 80 columns               | accepted |

### Fixed

- **F1.** Evidence: axe `skip-link` and `region` on `a[href="#terminal"]` in `audit__workspace-attention__*`, all 24 columns. The pane carries the target while no
  terminal view does (also the loading line of the view). TC-AUDUX-01 (`TerminalPane.test.tsx`, the matrix).
- **F2.** Evidence: a second Tab stayed in the strip; with five rows it held up to eleven Tab stops. It is now one stop on its most urgent row, with Up, Down, Home and
  End inside. TC-AUDUX-02.
- **F3.** Evidence: the pressed control left with its row and the focus fell to the document. The control that takes its place gets the focus; when the whole strip
  leaves, the folder list does. A focus that is elsewhere is left alone, also when rows leave by themselves. TC-AUDUX-03.
- **F4.** Evidence: axe `label-content-name-mismatch` (serious) on "Mark `<name>` as seen" (WCAG 2.5.3, voice control). The name is now "Mark as seen: `<name>`" in both
  languages. TC-AUDUX-14.
- **F5.** Evidence: Enter on the strip row of the open session left the focus on the row; the same for `n` when only the open session needs the person. TC-AUDUX-05.
- **F6.** Evidence: below 1024 px, and with the column folded away, Enter on the link changed nothing. It now goes to the control that opens the list. TC-AUDUX-04.
- **F7.** Evidence: (a) below 1024 px with nothing selected, Escape closed the overlay and the focus fell to the document; (b) from 1024 px with the column folded away
  and nothing selected there was no control at all to bring the list back. TC-AUDUX-09 and TC-AUDUX-15 (`WorkspacePage.test.tsx`).
- **F8.** Evidence: the folder list was 0 px high at 640x360 and 44 px at 720x450 (`audit__zoom__workspace-attention__*`). Below 600 px of height the column now scrolls
  as one; the list has its whole height (1306 px in the fixture). TC-AUDUX-10.
- **F9.** Evidence: `billing-service-2` stood on four lines at 360 px and on two at 600 px (`audit__workspace-attention-header__*`). The name keeps its width and the
  title takes what is left. TC-AUDUX-13.
- **F10.** Evidence: the button leaves when the browser has answered. The focus moves to the line that says the answer. TC-AUDUX-08.

### Accepted

- **F11.** At 640x360 the dialog focuses its only control, at its end, so the title and the first rows are scrolled out. Nothing is lost: the arrow keys scroll it and
  Escape closes it. Changing where a dialog puts the first focus is a rule of the design system, not of this surface.
- **F12.** With a chip and "no memory data" in one head the folder name shows as little as three letters at the 320 px column. A screen reader reads the whole name, the
  strip names each terminal, and opening the folder removes the chip.
- **F13.** The status line of a terminal is a live region and the same event is also sent to the live region of the page. The words are the same and the announcement is
  polite; removing one of the two needs a check with a real screen reader.
- **F14.** The words "Needs you" and "Ready for prompt" say what is counted; the longer explanation is the tooltip, as for every tile of the monitor.
- **F15.** The title is read whole by a screen reader, and the session page shows it whole.
- **F16.** A screen reader may read the name of the delay twice. Nothing is hidden or wrong.
- **F17.** The locked Workspace has no project list; the link lands on the main region, which holds the unlock form.
- **F18.** Above the filter, the strip pushed the first folder of the list below the limit of the layout contract, so it was moved (CAW-148).
- **F19.** 360 px is below the smallest width of the layout contract, which holds no height of the header there.

## Drift

- The new views with a terminal side are part of the layout contract (`e2e/qa/contract.ts`). The workspace layout fixes (CAW-155) removed the clipped main column
  and the low first project row that the audit had seen on them. One pinned defect is left on one of them: at 600 px the terminal of `workspace-attention-header`
  starts at 134 px, below the Menu bar, as on every terminal view there (`KD-terminal-top`). The same fixes let the count and the time of a folder head wrap under
  its name, so the cut name of F12 no longer shows.
- The strip could not show a failed or finished row in a fixture: what had ended before the page was opened is old news. The audit views make the rows end while the page
  is open.
- A status dot of a system colour is black in forced colours; the check for a drawn dot reads the alpha of the colour, not its last figure.

# UX and accessibility audit of restore and agent control, second release

Audit of 2026-12-25 (CAW-105). It covers what the first audit left out: the restore banner and the rows that are not running, the chip of agent control in the header,
its drawer with the grant table and the activity table, the dialog that creates a grant and its step with the secret, the strip over a terminal, and the tag and the
note of a session row.

## Method

The browser audit is `runtime/packages/web/e2e/qa/ux-audit-b.spec.ts` (TC-AUDUX-20 to 28), on the QA harness with the fake API and the canned terminal socket, in
the installed Chrome. It arranges the control view and the restore list behind the routes of the fake server itself.

- Matrix: 360, 600, 900, 1280 and 1920 px wide, light and dark, English and Vietnamese (20 columns, 6 surfaces each). 360 px is emulated by the browser context.
- Per surface and column: horizontal scroll of the page and of the surface, the chip inside the window, contrast of every visible text, text below 11 px, text outside
  the monospace stack, and axe-core with the rules of the product (`src/test/axe-rules.ts`), a modal dialog judged as `e2e/support/axe.ts` does.
- Keyboard: Tab order of the drawer, Escape, the focus after every button that leaves or is disabled, forced colours with a focus outline on every control.

Pictures are written to `MCS_SHOTS_DIR`, outside the repository, and are not committed. Their names are `audit_b__<surface>__<width>x<height>__<theme>__<language>.png`,
with the measured values in `audit-b-<column>.json`. **A screen reader was not run**; the NVDA step for the drawer is registered with the documentation of this release.
200 percent zoom and reduced motion were not measured again: these surfaces are dialogs and boxes of the design system, which the first audit walked.

## Measured values after the fixes

| Surface            | Lowest contrast, light | Lowest contrast, dark | Page scroll | axe violations | Text below 11 px |
| ------------------ | ---------------------- | --------------------- | ----------- | -------------- | ---------------- |
| `restore-and-rows` | 4.99                   | 5.41                  | 0 px        | 0              | 0                |
| `control-strip`    | 4.99                   | 5.13                  | 0 px        | 0              | 0                |
| `control-drawer`   | 4.99                   | 5.41                  | 0 px        | 0              | 0                |
| `control-paused`   | 4.99                   | 5.41                  | 0 px        | 0              | 0                |
| `control-create`   | 4.99                   | 5.41                  | 0 px        | 0              | 0                |
| `control-secret`   | 4.99                   | 5.41                  | 0 px        | 0              | 0                |

Size of the build (gzip), before and after the fixes; no budget changed:

| Part       | Before        | After         | Limit         |
| ---------- | ------------- | ------------- | ------------- |
| Initial JS | 182 347 bytes | 182 352 bytes | 221 000 bytes |
| All JS     | 445 620 bytes | 445 720 bytes | 446 000 bytes |
| CSS total  | 20 343 bytes  | 20 342 bytes  | 30 000 bytes  |

All JS has 280 bytes left below its limit.

## Findings

Severity as above. No critical finding. Three high findings, all fixed.

| Id        | Severity | Surface       | Finding                                                                                              | Status   |
| --------- | -------- | ------------- | ---------------------------------------------------------------------------------------------------- | -------- |
| AUDUX-F20 | high     | drawer        | Revoke, Pause, Resume and the switch dropped the focus to the document                               | fixed    |
| AUDUX-F21 | high     | grant dialog  | "Create" dropped the focus to the document at the step that shows the secret                         | fixed    |
| AUDUX-F22 | high     | strip         | "Pause all" and "Take over" dropped the focus to the document                                        | fixed    |
| AUDUX-F23 | low      | secret        | The secret was drawn outside the monospace stack of the app                                          | fixed    |
| AUDUX-F24 | medium   | session row   | The note of a script is drawn like the title of a session; no word says a script wrote it            | fixed    |
| AUDUX-F25 | low      | grant dialog  | At the secret the focus is on the dialog, not on "Copy the secret"                                   | accepted |
| AUDUX-F26 | low      | project list  | At 720 px of height the banner and the "Needs you" strip leave the folder list about 200 px          | accepted |
| AUDUX-F27 | info     | modal dialogs | Tab past the last control of a modal dialog goes to the browser, as in every native dialog of Chrome | accepted |

### Fixed

- **F20 and F21.** Evidence: after the key press the focus was on the document: the pressed button is disabled while the request runs, its row or the whole step then
  leaves. The dialog component now takes the focus whenever a drawing leaves it on the document or on a disabled control, for every dialog of the app. TC-AUDUX-22 and
  23, `ConfirmDialog.test.tsx`; red before the fix.
- **F22.** Evidence: "Pause all" removes the whole strip, "Take over" both buttons. The heading of the pane takes the focus when one of them is pressed; not the
  terminal, where the next key would reach the program. TC-AUDUX-24, `ControlStrip.test.tsx`; red before the fix.
- **F23.** Evidence: TC-AUDUX-20 counted one text outside the monospace stack in all 20 columns.
- **F24.** Fixed after the audit (CAW-215), which had accepted it because the size limit had no room for one more word. Evidence: the note and the title were two
  lines of one class. The note line now starts with "script note:" in the language of the page, so the cut of the line never takes it and a screen reader reads it
  with the row. TC-UI-77 (`SessionRow.test.tsx`), TC-AUDUX-26.

### Accepted

- **F25.** The sentence "This secret is shown once" is read first this way; one Tab reaches the button.
- **F26.** The list scrolls and keeps its roving focus; Dismiss takes the banner away.
- **F27.** The page behind is inert: the focus never reaches it (TC-AUDUX-21).

## Drift

- The harness has no view of these surfaces in `e2e/qa/views.ts`; the audit spec arranges them itself, so the layout contract does not hold them yet.
