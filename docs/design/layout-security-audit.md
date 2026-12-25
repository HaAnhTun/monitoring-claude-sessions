# Security audit of the layout surface

Scope: the customization store (`engine/src/customize/`, ADR 0121, 0122), the sixteen layout routes (ADR 0123) and the load they
put on a terminal. Every probe runs against real files, real links, a running store and, for the routes, a real HTTP server with
the real access service; the browser probes run the built app in Chrome on a real instance with the fake claude behind a real
pseudo console. The attacker of the file probes is another process of the same user, such as an agent: it writes what it likes
into `customize/`.

**Status:** the engine, server and browser probes are done. The measurement of the load benchmark is open (see the last section).

## Where the tests are

| Ids | File (under `runtime/`) |
|---|---|
| AUD-01 to AUD-22 | `packages/engine/src/customize/adversarial.test.ts` |
| AUD-23 (opt-in) | `packages/engine/src/customize/adversarial.probe.test.ts`, run with `AUDIT_PROBES=1` |
| AUD-30 to AUD-37 | `packages/server/test/layout-adversarial.int.test.ts` |
| AUD-40, AUD-41 | `tests/tooling/layout-load.test.ts` |
| AUD-90 to AUD-95 (browser, Windows only) | `packages/web/e2e/terminal/specs/layout-security.spec.ts` |

## Findings that were fixed

| Id | Class | How | Result before the fix | Fix | Test |
|---|---|---|---|---|---|
| F1 | Consent versus files | A revision file written into `history/` while the app runs, beside or instead of a real one | Undo, and the automatic rollback, applied a document that no person had applied or seen, and the audit called it an undo | A running store vouches for the revisions it found at its start and those it wrote (name and hash); undo, rollback and the history list use no other | AUD-10, AUD-36 |
| F2 | Consent versus files | A pending proposal file rewritten with another document, and its `changes`, `permissions` and `findings` left or forged | The person read the claims of the file: a panel that reads events could be added under "resized projects" with no permission named | For a pending proposal these three are derived from the document against what is served; the file is not believed | AUD-11, AUD-35 |
| F3 | Stale base | A proposal file given an `as` key that names its own base, or a name that is not its document's | It never went stale, so it could be applied over a layout that had changed since; a change of the applied layout was shown, and reported to `layout wait`, as a new layout of that name | Whether a proposal makes a new layout is read from the id of its document; the `as` of a file is not believed, a read derives it from the document and the base | AUD-12 |
| F4 | Rollback | `layouts/<id>.json` replaced by a file of a newer version, a hard link or a link, or made read-only (Windows refuses the replace); `trash/` that cannot be written | The rollback could not write the working copy and gave up: the layout that no browser could render stayed applied | A rollback commits without the working copy when it cannot be written, or when its text cannot be kept first; the audit line does not name the file | AUD-18 |
| F5 | Drift | 200 files in `layouts/` whose names sort before the applied one | The poll stopped seeing an edit of the applied layout file, so no proposal appeared | The working copy of the served layout is always looked at | AUD-22 |
| F7 | What no layout can take away | The panel of the project list crashes once or twice, so the breaker has not switched it off | The host drew no "Needs you" strip and no New session control while the crash card stood in place of the list, against ADR 0126 item 5 | The host reads the crash mark of the list card, as it does for a terminal; the card keeps its place and its drawer | AUD-95, "has the strip and the New session control while the list shows a crash card that can still be retried" (`LayoutHost.test.tsx`) |

## Open finding: a proposed fix

| Id | Class | How | Result | Proposed fix, and the decision it needs | Probe |
|---|---|---|---|---|---|
| F6 | Proposal flooding | 200 files in `proposals/` with valid names that sort early | The store reads the first 200 names only: newer proposals are not shown, and the cap of 20 pending ones no longer counts them. Nothing is applied by it | Either read the newest files by modification time, or move a file that cannot be read to `trash/`. The first costs a `stat` per file, the second moves a file the store did not write (ADR 0121 item 4) | AUD-23 |

## Probes that found the surface sound

| Class | How | Result | Test |
|---|---|---|---|
| Traversal, device names, prototype names | `../`, `..\`, `con`, `nul`, `lpt1`, `__proto__`, `constructor`, 200 and 300 characters, `%00`, in ids of layouts, proposals and slots | Refused before a path is built; nothing is written | AUD-01, AUD-33 |
| Prototype pollution | `__proto__` and `constructor` keys in bodies and configs | No prototype changes; the key is refused or dropped | AUD-33 |
| Oversize | A working copy over 256 KiB, over 4,000 values, a config over 4 KiB | The applied layout stays; an unusable disk proposal says why | AUD-02 |
| Deep nesting | 2,000 levels in a config; 100,000 arrays as a working copy, a proposal, a revision, a candidate, a report; 2,000 in the pointer and the settings | A finding or a refusal; no stack overflow; the process and its error ring are untouched | AUD-03, AUD-33 |
| Links | Hard links as working copy, settings and proposal; a junction as `layouts/` | Nothing is read through and nothing is written through | AUD-04 |
| Swap between look and open | A working copy replaced by a hard link after `lstat` | Refused; the other file is never read | AUD-05 |
| Stale base | An old hash on ops; a proposal after a change | `layout_stale`, `proposal_stale` | AUD-06 |
| Bidi, zero-width and control text | Titles, request, assumptions, ops and files | Refused everywhere a person reads them | AUD-07 |
| Proposal flooding | 21 proposals; 35 edits of the layout file | `proposal_limit` at 20; one disk proposal; at most 50 files | AUD-08 |
| Foreign commit | A self-consistent `active.json` and revision while the app runs | Restored from memory, proposed, audited as `customize.tampered`; nothing foreign is served | AUD-09, AUD-36 |
| Home documents | `AGENTS.md` and `CLAUDE.md` rewritten | Written again at the next tick and audited | AUD-14 |
| Invalid document | Unknown panel type, broken file | `active.json` stays byte for byte | AUD-15 |
| Forged reports | `ok: false` of clients never seen rendering, `ok: true`, extra keys, 50 client ids | Nothing is rolled back; 8 clients are kept | AUD-16, AUD-34 |
| Busy mutex during a render failure | Another writer holds the instance mutex | The rollback stays wanted and the next tick does it | AUD-17 |
| Newer versions | A newer working copy and pointer | Never written over (`schema_newer`) | AUD-19 |
| Logs, errors, audit, files | A canary request, title, assumption, session name, token and cookie | In no log, error or audit line; on disk a request is in its proposal only, a session name and a credential in no file | AUD-21, AUD-37 |
| Crash in the commit protocol | Each step fails in turn | The next load is a valid state | `store.test.ts`, "the crash table" |

## In the browser

| Class | How | Result | Test |
|---|---|---|---|
| Page policy | Every panel type of the catalogue mounted one after the other in the built app | No `securitypolicyviolation`, no request to another origin; the document carries `default-src 'self'`, `script-src 'self'`, nothing `unsafe`; the listener of the probe does report an inline script put in as its control | AUD-90 |
| Markup in agent text | Markup as the title of a layout and of panels, as the request and an assumption of a proposal; in the bar, the menu and the preview, en and vi, light and dark | Drawn as characters: no element, handler or script of it; axe finds nothing; no sideways scroll | AUD-91 |
| Hidden characters from files | Bidirectional, zero-width, control and filler characters in a proposal file and in the file of the applied layout, en and vi | The proposal file is not read; the edited layout file is a disk proposal that cannot be applied; no text or name of the page holds such a character; axe finds nothing | AUD-92 |
| Hidden characters from an answer | The answer of `GET /layout` rewritten to carry them, as a server that did not check would send | The page refuses the whole answer and keeps the built-in layout; the same rewrite without them is drawn | AUD-93 |
| Preview parameter | Traversal, encoded traversal, markup, 300 characters, hidden characters, prototype names and near ids in `?preview=` | A value without the shape of an id is not read; one of that shape says the proposal is not available without a request; only an id is asked for. No write, the same program | AUD-94 |
| Crash loop | Every panel but the terminal throws, each up to the breaker, en and vi | The terminal stays mounted with one socket and no new resize; the same processes, commands of the fake claude and sessions; no write to a terminal or control route | AUD-95; one panel at a time in `layout-lifecycle.spec.ts` and `data-panels-security.spec.ts` |
| Foreign commit, on screen | `active.json` and a revision written by another program | A disk proposal in the bar, the old layout stays | `layout-pipeline.spec.ts` |

## Tiers and data classes

| Probe | Result | Test |
|---|---|---|
| Every route without a cookie | 401 `access_required` | AUD-30 |
| The control token as Bearer | Taken on the five reader GETs, 401 on everything else | AUD-30 |
| A grant of agent control (CAW-100) | Opens no layout route at all, not even a reader GET: stricter than the permission model asks | `layout-routes.int.test.ts` |
| A write without the CSRF header, from a foreign Origin, or with a foreign Host | 403 `csrf_rejected`, `origin_not_allowed`, `host_not_allowed` | AUD-30, `layout-routes.int.test.ts` |
| Body limits (16 KiB ops, 8 KiB report, 4 KiB else); 100,000 levels | 413; 400 under the limit | AUD-33, `layout-routes.int.test.ts` |
| Other methods and spellings of each path, without a cookie | Never a 2xx answer | AUD-31 |
| Session-tier terminal routes and control routes | No layout route is one of them, and no call, file or report of these probes created, killed, resumed, wrote to or resized a session | AUD-31, every server probe |
| Task instance | No layout route | `layout-routes.int.test.ts` |

| Data class | Routes |
|---|---|
| D1 counts and states | `layoutReportGet` |
| D2 titles, request text, session names | `layoutGet`, `layoutList`, `layoutProposals`, `layoutProposalGet` (reader); `layoutSlots` (session, because it names sessions) |
| D5 writes | the ten POST routes (session) |

The reader GETs carry no session name, credential or path (AUD-32).

## Accepted behaviour and honest limits

1. **A cold start trusts the files** (AUD-20). The tamper rule and F1 defend a running app from what it remembers; after a restart it
   remembers nothing. The boundary is the ceiling of what a layout can do, not the click: a layout has no field that reaches a
   process, a file or the network.
2. **`settings.json` is read as the person's own** (AUD-13, ADR 0121 item 12). A flipped switch is neither restored nor audited.
   It gives no power: the switch only lets the browser, behind its session cookie, change the layout; no key lets anything apply.
   The permission table of the design study says a `settings.json` edit is restored; the ADR and the code say otherwise.
3. **Approval is consent and audit, not a boundary** against a process of the same user: such a process can mint an access code
   (ADR 0094). Two forged reports of a session-tier caller can roll a layout back, at most once a minute and once per layout, and
   only to a layout that was applied before or the built-in (ADR 0122). Forged client ids can also push the report of a real
   browser out of the ring of 8, so that its failure rolls nothing back.
4. **Switching to a layout that is not applied** reads its working copy at that moment, with no preview (ADR 0121 item 6). The
   person chose the file; what it can do is bounded as in item 1.
5. **A folder swapped for a link** between the check and a write is followed once. The same process could write there directly.

## Load benchmark

`runtime/bench/layout-load.mjs` starts a hermetic user instance with the fake claude, floods one session and times the echo of keys
on another in four phases per round: customization off, on with the built-in layout, on with a document at the limits plus 20
waiting proposals, and on with eight data panels ([data-panels-security-audit.md](data-panels-security-audit.md)). The budget is relative: the echo p99 of a phase with customization is at most 10 percent above the baseline of
the same run; no limit is written from a measurement, and it is asserted on the reference host only.

The document at the limits holds 24 panels without a data panel; the data panels have a phase of their own.

## Not done yet

- **The measurement.** The script ran end to end; no figure of it is recorded here. It needs a quiet reference host:
  `node bench/layout-load.mjs` after `npm run build` (`--mode dev`) or with the current bundle.
