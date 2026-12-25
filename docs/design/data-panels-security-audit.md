# Security audit of the data panels

Scope: the `caw.data` panel (ADR 0131, 0132) from its config to the pixels: the source tables, the layout document that carries
a config, the store that keeps it (ADR 0121), the routes a panel asks, and the page that draws the answer. The layout surface
itself is audited in [layout-security-audit.md](layout-security-audit.md). Every probe runs against real code: real files and a
running store, a real user instance started by the built command line with a synthetic Claude home, and the built app in Chrome
with the fake claude behind a real pseudo console. All data is invented. The adversary table and the limits for a person are in
[data-panels-security.md](../customization/data-panels-security.md).

## Where the tests are

| Ids | File (under `runtime/`) |
|---|---|
| AUD-50 to AUD-55 | `packages/engine/src/customize/data-adversarial.test.ts` |
| AUD-60 to AUD-64 | `packages/server/test/data-panels-adversarial.int.test.ts` (needs `npm run build`) |
| AUD-70, AUD-71 | `packages/web/e2e/terminal/specs/data-panels.spec.ts` |
| AUD-72 to AUD-74 | `packages/web/e2e/terminal/specs/data-panels-security.spec.ts` |
| AUD-40 to AUD-44 | `tests/tooling/layout-load.test.ts` |

## Findings that were fixed

| Id | Class | How | Result before the fix | Fix | Test |
|---|---|---|---|---|---|
| F1 | Hidden text | A stats tile with `where.equals` holding a bidirectional override, a zero-width or a control character | Accepted: the one string of a data config that was not held to the safe text rule; a command that prints the document would write the character to a terminal | `equals` is safe text, as titles, labels, the empty text and a search are | AUD-51 |
| F2 | Accessibility | A list, figures or cards taller than their panel, with nothing in them to press | The frame scrolled but nothing in it took focus: the keyboard could not reach the rows below the fold (axe `scrollable-region-focusable`) | Each view of a data panel stands in a named region that takes focus, as the table did | AUD-70, `Panel.test.tsx` "the keyboard can scroll" |

## Found and not fixed here

| Id | What | Why it is open |
|---|---|---|
| O1 | Apply of a proposal is enabled while its detail is still loading, or failed to load, so the line that says what a data panel reads may not be on the screen | The proposal bar is changed by another ticket (CAW-221); what can be applied is still bounded by the allow-list |
| O2 | A `q` of the `sessions` source matches nothing: ingestion does not fill the column that the session list searches | Not a security finding and not a part of the data panels: it needs a change of ingestion. A panel with a search shows its empty text |

## Data classes of the open routes

D1: counts, states, tokens, times, health, fixed words. D2: labels, titles, summaries, folders, error texts, which may carry
prompt text and paths. D3: transcript text. D4: terminal bytes. D5: a write. The class of a route is that of the most sensitive
thing it can answer under any query it accepts; the class of a source is that of the fields a panel can draw of it.

| Route (open GET) | Class | Source of a data panel | Class of the source |
|---|---|---|---|
| `listSessions` | D2 | `sessions` | D2 |
| `listAgents` | D2 | `agents` | D2 |
| `listEvents` | D2 | `events` | D2 |
| `workItemBoard` | D2 | `work-items` | D2 |
| `analyticsUsage` | D2 (a session or project row carries its label) | `usage` | D1: the grouping is `model` or `none` |
| `analyticsSeries` | D1 | `usage-series` | D1 |
| `analyticsTools` | D1 | `tools` | D1 |
| `overview` | D2 (recent activity) | `overview` | D1: the metrics and alert counts only |
| `health` | D2 (error and alert text) | `health` | D1: single figures only |
| `listAlerts` | D1 | `alerts` | D1 |
| `legacyHealth`, `healthIngest`, `instance`, `config`, `errors`, `getSession`, `sessionAgents`, `sessionTransitions`, `getWorkItem`, `panel`, `stream`, `explainCompletion` | D2 | none | |
| `sessionUsage`, `alertRules`, `ingestProbe`, `authSession` | D1 | none | |

No open route answers D3 or D4: transcript text, search results, exports and single events are `reader` routes, the terminal
socket needs the session cookie. The layout routes are not open. A new open GET route fails AUD-60 until it has a class and a
probe; a new source fails `sources-drift.test.ts` (DP-01) until its route, class and every field are reviewed.

## Probes that found the surface sound

| Class | How | Result | Test |
|---|---|---|---|
| Off-list source, key or field | A transcript route, a reader route and a path as source; `session`, `project`, `workItem`, `agent`, `cursor`, `from`, `to`; `groupBy` of a session or project; a search of events; excluded, unknown and prototype fields; a link to a label; a second top-level key; a refresh under the floor | Refused at `validate`, at `propose` and at apply from a browser; no proposal and no file is written | AUD-50, AUD-63, AUD-64 |
| Oversize and markup | A config over 4 KiB; markup in titles, labels and the empty text | Refused; markup is taken as words | AUD-51 |
| Hand edit of the applied layout | A working copy that widens a panel past the list, or within it to events | A disk proposal: without a candidate past the list; within it, it says the panel is configured anew. The served layout does not change | AUD-52, AUD-64 |
| Forged proposal, pointer and revision | A proposal file that claims no change; `active.json` and a revision naming a widened document while the app runs | The changes are read from the document; the served layout is restored and the edit audited and proposed | AUD-53, AUD-54 |
| Switch to a widened file | A layout file with a config past the list | `layout_invalid` | AUD-64 |
| Consent lines | Every panel changes everything at the panel limit | No `configured` entry is cut from the changes of a proposal, so each data panel has its line | AUD-55 |
| Transcript text on a route | Canaries in a reply, thinking and a tool result; every open GET route and the stream | In no answer | AUD-61 |
| Prompt text on a D1 route or source | Canaries in the first prompt, a command and the folder name; every query a config can send | No D1 route answers one; no D1 source draws one, though its route may (`usage`, `overview`) | AUD-61, AUD-62 |
| Hostile words in the page | Markup from a session; a label of 10,000 characters with an override and a zero-width character in a rewritten answer; a title that speaks as CAW | Text, cut to the cell; no element of the markup; the fixed first line of the panel stays | AUD-72, `Panel.test.tsx` DP-11 |
| A served config past the list | The answer of `GET /layout` rewritten, as after a restart over hand-edited files | The page draws none of that document, keeps the layout it has, and asks nothing | AUD-73 |
| A panel that keeps crashing | The chunk of the data panel replaced by one that throws | Switched off after three crashes; the terminal keeps its socket, size and program; no process starts or ends | AUD-74 |
| Slow and failing sources | Four panels, requests held; then one source answers 500 | At most two requests in flight; the last good rows stay, with a retry | AUD-71 |
| Page policy | First load of four data panels, in English and Vietnamese | No `securitypolicyviolation`, no axe violation | AUD-70 |

## Load benchmark

`runtime/bench/layout-load.mjs` has a fourth phase, `data`: the built-in layout with eight data panels of different queries, the
page polling the layout and the eight sources asked every 5 seconds, two at a time, while a fake claude floods a terminal. Its
budget (L3) is the relative one of the other phases: the echo p99 is at most 10 percent above the phase with customization off of
the same run, and no limit is written from a measurement. The first round of the eight requests starts with the timed window,
after the warm-up. With the default 200 keys, 20 ms apart, the window lasts about 4 s while the echoes keep that pace, so it
then holds that one round. The script and its verdicts are tested (AUD-40 to AUD-44).

## Not done yet

- **The measurement.** The script ran end to end with all four phases; no figure of it is recorded here. It needs a quiet
  reference host: `node bench/layout-load.mjs` after `npm run build` (`--mode dev`) or with the current bundle.
