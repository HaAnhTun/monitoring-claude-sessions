# 0122 Slots and the render report are memory, and one guarded rollback

Status: Accepted (CAW, 2026-12-25). Owner: engine customization store (CAW-114). Related: 0079 (monitoring reads, the terminal writes), 0120 (the layout document), 0121 (the
customization store).

## Context

A layout names slots and never a session. Which session fills a slot, and what each open browser managed to render, are facts of the running app. Both can name what a person works on,
so neither belongs in a file. A layout that no browser can render must not stay applied, but a report is only what a client claims: any caller of the session tier can send one.

## Decision

1. **Slot table** (`engine/src/customize/slots.ts`): memory only. A session is in one slot at most, so binding it elsewhere moves it. At most 32 bindings (`slots_full`). A binding
   ends when it is cleared or when the sweep no longer finds its session. No change of a layout touches the table (invariant I4). No file of the store holds a session name.
2. **Render report** (`shared/src/layout/report.ts`): strict, ids, types, states, counts and codes only; no message, title, path or session name. The states are `loading`, `mounted`,
   `error`, `unavailable`, `suspended`, `inert`; a code is a finding code or `panel_crashed`, `panel_crash_loop`, `panel_off`. The report says whether its tab is `visible` or `hidden`.
   A session-class panel reports `attached`, the live sockets of its view on that client, not a count of mounts.
3. **Ring** (`engine/src/customize/report.ts`): the newest report of each client, 8 clients, 2 minutes. A restart empties it.
4. **Verdict** (`evaluateReport`): only visible clients with a fresh report count, and none gives `no_client`. `mismatch`: one shows another layout, or a mounted session-class panel
   has not exactly one socket. `degraded`: a page fell back, or a panel is not mounted. A panel behind a tab is not mounted by design
   (0125) and does not count (CAW-134): `suspended` without an error, in a tab group of the judged layout of which that client drew another
   panel. Which tab the person looks at is not in the document, so any item of the group may be the drawn one. A client whose viewport is narrower than 900 px shows the whole layout
   as one tab group (0125), so for that client all its reported panels are one group. Else `ok`.
5. **Guarded rollback** (invariant I8). A report with `ok: false` for the applied hash rolls the layout back only when the same client id sent, within the last 2 minutes, a report
   with `ok: true` for that hash from a visible tab. At most one rollback per 60 seconds. The store commits the newest earlier revision that did not fail and is still valid, else
   the built-in, as a revision of kind `rollback` by `system`, with `rollbackOf`, and audits it.
6. **The hash is remembered only after the commit.** A busy instance mutex leaves the rollback wanted, and the next tick of the running store tries again. Any other failure is
   reported as a code and dropped; a later report asks again. The `rollbackOf` of the revisions is the marker that survives a restart, so a layout is rolled back once and a rollback
   never lands on one that failed.
7. **`ok: true` cannot be checked.** It informs `verify` and arms the guard; it changes nothing by itself.
8. **The snapshot and its ETag** (`engine/src/customize/snapshot.ts`): `W/"<revision>-<12 digits of the hash>"`. The revision grows when the served content or a slot binding changed.
   It starts at the time the store was made, so a tag of an earlier run of the server never stands for other content. The snapshot says that a slot is bound, never by which session.

## Evidence

- `engine/src/customize/report.test.ts`: a forged `ok: false` of an unknown client and a forged `ok: true` change nothing; a held mutex, a failed write, a new store instance and a
  chain of failing layouts.
- `engine/src/customize/slots.test.ts`: the table is the same after ops, undo, reset, propose and a settings change, and no file of the instance holds the session name.
- `engine/src/customize/snapshot.test.ts`: each visible change gives a new tag, and a load or a tick without one does not.

## Alternatives

- **Accept `ok: false` from any client.** Rejected: one forged request would undo what the person applied.
- **Remember the hash when the report arrives.** Rejected: a busy mutex would use up the only try and leave a broken layout applied.
- **A file of failed hashes.** Not now: the revisions already record every rollback.
- **A counter of mounts in the report.** Rejected: it grows with every honest remount; the sockets that are live now say whether the view is attached once.

## Consequences

- A client must post a visible `ok: true` report for a layout before it renders it (panels may be `loading`); without one, a page that fails at its first render cannot ask for a
  rollback, and only its own fallback helps.
- A caller of the session tier can still roll a layout back with two reports, at most once a minute and once per layout. It applies only a layout that was applied before, or the
  built-in.
- A terminal panel that shows no session has no socket and no view to attach. The browser (CAW-125) reports it as `suspended` with `attached: 0`: the verdict is `degraded`, not
  `mismatch`, because the page does show this layout. A view that has not had its socket yet is `loading`; one that lost it is `mounted` with `attached: 0`, which is `mismatch`.
- The browser posts at once when the applied hash changes, before it draws the layout, and then after a panel changed, debounced.
- The marker lasts as long as the history holds the failed revision (the newest 50).
