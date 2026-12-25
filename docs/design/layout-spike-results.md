# Layout spikes S-L1 and H: results

Status: measured on 2026-12-24, **verdicts given by the owner on 2026-12-25** (recorded by the lead from the owner answer). The owner writes `pass` or `fail` in the verdict column; a package never does.
`pending` means unverified, and a package that depends on a row takes its safe default until then.

These are measurements, not product code. When these were measured no `package.json` or lockfile held the splitter library; CAW-119
added it later (ADR 0125).

## What was measured

| Fact | Value |
|---|---|
| Library | `react-resizable-panels` 4.23.0 (`Group`, `Panel`, `Separator`) |
| Published on npm | 2026-11-14 (40 days old on the day of the run; ADR 0041 asks for at least 7) |
| Licence | MIT |
| How it was chosen | The newest version in the local npm cache (metadata of 2026-11-15). **The registry was not queried**, so a newer release may exist: run `npm view react-resizable-panels time` before pinning |
| Where it was installed | A scratch folder outside the repository, `--offline --ignore-scripts --legacy-peer-deps` |
| Environment | Windows 11, Chrome 159 headless, Node 24.14.1, React 19.3.0, zod 4.6.5; the machine was shared with other test runs |
| Instance | A real test instance with the fake claude behind a real pseudo console; scratch pages served on its origin under its own `Content-Security-Policy` header |

## Budget numbers (bytes, gzip)

| Row | Limit | Build today | With a lazy layout chunk | With the layout routes (full schema) | With the layout routes (typed wire document) |
|---|---|---|---|---|---|
| Initial JS | 221,000 | 191,190 | 191,751 (+561) | +1,720 | +1,419 |
| All JS | 446,000 | 441,289 | **457,844 (+16,555), 11,844 over the limit** | +1,739 | +1,339 |
| Terminal chunk | 105,000 | 94,928 | unchanged | unchanged | unchanged |
| CSS total | 30,000 | 19,728 | unchanged | unchanged | unchanged |

"Build today" from the spike's own build equals `dist/build-report.json` of `npm run build` byte for byte.

## Rows

| Item | Criterion | Evidence (one line) | Owner verdict | Fallback if it fails |
|---|---|---|---|---|
| 1. Policy | No `securitypolicyviolation` for the library under the real header, with and without zod `jitless`; baseline of the app's first load | Library: none from load, drag (it adds one constructable stylesheet for the cursor) or keys; the only one without `jitless` is zod's `eval` probe. App: 1 today, **still 1 with `jitless` as the first import of `main.tsx`**, 0 with zod's global config set before any module runs. A deliberate `eval` and inline style were both reported | pass | Own thin renderer. For `jitless`: set the global before the module scripts (see finding 2) |
| 2. Move a live terminal | Same xterm, one socket per terminal | Swapping two slots, swapping back, parking hidden and attaching again: same xterm element, 0 new sockets, 2 open, input still echoed | pass | D9: detach, and attach again from the server replay |
| 3. Focus, scroll, resize frames | Focus and scroll kept or repairable; no resize frame under 80 columns or unlike the final size; at most one per move | One frame per terminal and swap, equal to the fitted size, smallest 92 columns, none while parked or on re-attach (6 frames in the whole run: 2 at connect, 4 for the two swaps). Focus goes to `body` after a move (a `focus()` call is needed). The scrolled-back state stays; a change of width rewraps the lines (another top row), and moving back restores it | pass | D9, or repair with `focus()` and `scrollToLatest()` |
| 4. Keyboard separators | Arrows, Home, End, F6, visible focus | Tab reaches a separator with `:focus-visible` (browser outline); arrows of its axis move 5 percent, the other axis is ignored; Home and End go to the minimum and maximum; **F6 and Shift+F6 cycle only the separators of the same group**, not across nested groups | pass | Own renderer, or `react-split-pane` (`useKeyboardResize`) |
| 5. Spike H: flooding terminals | CPU, frame time, sockets, no `stream_limit` with 2, then 4 | See the table below: no `503`, one socket per terminal, one event stream, no long task; the page's main thread was 78 to 95 percent busy while flooding (four runs) | pass | 2-terminal cap (`MAX_VISIBLE_TERMINALS` stays 2) |
| 6. Gzip with the budget script | The real build with the library in a lazy chunk fits the limits | **All JS 457,844 of 446,000: over by 11,844** (budget table above); the lazy chunk loads under the real policy without a violation | pass | Own renderer or `react-split-pane` (neither weighed here), or an owner decision on the All JS row (finding 1) |
| 7. StrictMode | React 19.3.0 StrictMode, no double attach | Development build (effects ran twice): 2 terminals, 2 xterm elements ever added, 2 sockets created, 2 open, one echo row each | pass | Own renderer; D9 replay |
| 8. 304 poll (**stub** handler) | A 304 ETag poll costs nothing measurable | 2,000 polls each against a labelled Express stub, ranges over three full runs: 304 median 0.18 to 0.21 ms, p95 0.25 to 0.26 ms, 87 to 118 microseconds of server CPU per request; 200 (887 bytes) 0.22 to 0.26 ms, 0.29 to 0.33 ms, 94 to 117 microseconds. The CPU difference between 304 and 200 is within the run-to-run noise (which of the two cost more changed between runs) | pass | Poll less often; measure again on the real route |
| 9. Weight of the layout routes | Initial-chunk growth at most 5,000 bytes | +1,720 bytes with the document schema, +1,419 with the typed wire document, from a **draft** of the sixteen routes of the design (the real contracts may weigh more) | pass | Typed wire document (design G1 section 4.2) |
| Mixed `px` and percent child | At 1440 and 900 px the `px` child is within 1 px of its size, no overflow | **The adapter's literal output fails the 1 px**: `"320px"` next to percent strings that add up to 100 gives 261 px at 1440 (240 px, the minimum, on a fresh load at 900). No `defaultSize` on the other children: 320 px at both, and kept on resize. Percent computed from the length: 319.4 at 1440, 318.5 on a fresh load at 900 (the computation ignored the two 6 px separators). No overflow in any case | fail | Chosen by the owner: give no `defaultSize` to the other children when their weights are equal (measured 320 px exactly). Unequal weights are not covered by that: the implementer computes them from the measured length minus the separators. |

### Item 5 in numbers

Three bursts of 8 MiB per terminal, 1600 x 900, 12 logical processors. The pseudo console redraws rather than passes every byte on, so
a terminal received 14 to 27 MiB. Each cell is the lowest and the highest value of four runs of the same day. In the two earlier runs
the separators of the scratch page had no thickness yet, which changed pane widths by 3 px and no column count.

| Terminals, renderer | Wall s | Main thread busy | Frame ms median / p95 / max | Long tasks | Health call ms median / max | Server CPU cores | JS heap MB |
|---|---|---|---|---|---|---|---|
| 2, DOM | 3.4 to 4.6 | 0.84 to 0.95 | 4 to 7 / 18 to 21 / 32 to 39 | 0 | 39 to 44 / 61 to 99 | 0.36 to 0.57 | 55 to 76 |
| 4, DOM | 4.7 to 6.4 | 0.87 to 0.94 | 4 to 14 / 32 to 36 / 46 to 54 | 0 | 74 to 79 / 101 to 153 | 0.50 to 0.65 | 76 to 108 |
| 2, WebGL | 2.4 to 4.3 | 0.78 to 0.86 | 4 to 7 / 7 to 14 / 11 to 25 | 0 | 17 to 32 / 26 to 80 | 0.42 to 0.55 | 45 to 73 |
| 4, WebGL | 3.4 to 4.5 | 0.84 to 0.89 | 7 to 14 / 25 to 29 / 32 to 46 | 0 | 56 to 64 / 78 to 118 | 0.57 to 0.72 | 48 to 94 |

Limits of this measurement: the flood lasts a few seconds, not minutes; headless Chrome draws without the desktop's GPU; the browser
process and the GPU process were not measured; the memory of a long scrollback was not measured. Times vary a lot between runs (up to
about 3.5 times: the frame median of four DOM terminals was 4 to 14 ms), so compare the rows with that spread in mind. The gzip sizes
(items 6 and 9), the column counts and the widths of the mixed row repeated exactly between the two runs of the final pages; the bytes
a terminal received did not.

## Findings that need a decision before the layout packages

1. **The library does not fit the All JS budget.** Today's headroom is 4,711 bytes and the lazy chunk costs 16,555. A row of its own
   cannot help while the chunk counts in the sum. The choices are to take the layout chunk out of the sum with its own row (as ADR
   0135 did for the GPU chunk), to raise the All JS limit by ADR, or to free about 12 kB elsewhere. The layout routes add another
   1.4 to 1.7 kB.
2. **`jitless` as the first import of `main.tsx` does not work with today's chunking.** The schemas live in shared chunks that are
   evaluated before the body of the entry chunk. Measured with a scratch module imported first, not with the planned
   `@mcs/shared/runtime` subpath, whose placement by the bundler is the thing a test must prove. What did work is
   `globalThis.__zod_globalConfig = { jitless: true }` before the module scripts, which the classic `theme-init.js` could do; the
   name is internal to zod, so it needs a test against the pinned version.
3. **Rule A3 of the adapter needs its fallback** (mixed row above).
4. **F6 does not travel between groups.** If one key has to reach every separator of a nested layout, the host has to add it.

## Not covered

Narrow windows (under 80 columns), moving a terminal that draws with WebGL, more than two terminals in the move test, a pointer
drag with live terminals, Edge, Firefox, and the real `claude`.

## How to run again

Windows, from `runtime/`, after `npm run build`, with `LAYOUT_SPIKE_DIR` naming a folder outside the repository in which the library was
installed with `npm install react-resizable-panels@<version> --ignore-scripts --legacy-peer-deps --save-exact`:

```bash
npx playwright test -c packages/web/e2e/spikes --workers=1 --output="$LAYOUT_SPIKE_DIR/playwright"
```

The specs are `runtime/packages/web/e2e/spikes/layout-lib.live.spec.ts` and `multi-terminal.live.spec.ts`; they are part of no
Playwright or vitest project. The scratch page sources are the `.txt` templates in `page/`. What each run measured is written to
`$LAYOUT_SPIKE_DIR/results/*.json`. The specs grant their pages the local-network-access permission, because Chrome does not treat a
page that a test fulfils as coming from loopback.
