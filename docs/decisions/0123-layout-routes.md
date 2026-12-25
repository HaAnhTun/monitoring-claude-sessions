# 0123 Layout routes: a table of their own, reader reads and session writes

Status: Accepted (CAW, 2026-12-25). Owner: server area (CAW-115). Amends 0079 (the stance: a layout is a write that touches no process) and 0084 (ten more write routes).
Related: 0026 (API v3), 0120 (the layout document), 0121 (the customization store), 0122 (slots and the render report).

## Context

The customization store (0121, 0122) keeps the layout of the Workspace page, the proposals that wait for a person, the slot table and the render reports. The browser needs to read them
and to apply, undo, switch and reset; the command line needs to read them and has no session credential. A request must never turn a layout into a way to reach a terminal, and the
web bundle has almost no room left (All JS 444.2 of 446 kB, ADR 0101).

## Decision

1. **Sixteen routes, GET and POST only** (`shared/src/api/layout-routes.ts`, table `layoutRoutes`). Reads: `layoutGet`, `layoutList`, `layoutProposals`, `layoutProposalGet`,
   `layoutReportGet` (`reader`) and `layoutSlots` (`session`). Writes, all `session`: `layoutProposalApply`, `layoutProposalReject`, `layoutOps`, `layoutSwitch`, `layoutUndo`,
   `layoutReset`, `layoutSlotBind`, `layoutSlotClear`, `layoutReportPost`, `layoutSettings`. Binding and clearing a slot are POSTs. Bodies are at most 4 KiB, 16 KiB for `layoutOps` and
   8 KiB for a report. The handlers are `server/src/routes/layout.ts`, mounted for the user instance only; a task instance answers `route_not_found`.
2. **A table beside `routes`, not inside it.** The web client imports the object `routes`, so every route in it is in the browser bundle whether a page calls it or not. No page calls a
   layout route yet. The server, the schema generator and the tests read both tables; `LAYOUT_ACCESS_POLICY` and `LAYOUT_WRITE_ROUTE_IDS` are the second copies that `ACCESS_POLICY` and
   `WRITE_ROUTE_IDS` are for `routes`.
3. **Who reads what.** A session name is session-tier data: only `layoutSlots`, `layoutSlotBind` and `layoutSlotClear` carry one. `GET /layout` says that a slot is bound, never by which
   session. The reader tier takes the control token on a GET, so the command line reads with it; the bearer of a grant of agent control (0116) opens no layout route.
4. **Apply what you saw.** `layoutProposalApply` takes the hash of the candidate that the person previewed, `layoutOps` the hash of the layout the browser shows. A mismatch is
   `proposal_stale` or `layout_stale` and changes nothing. The command line stages proposals offline in the store; applying, undoing, switching and resetting are the person's gestures in
   the browser. `layoutSettings` takes `{ enabled }` only: there is no switch that lets the command line apply.
5. **Off means no write.** While customization is off, every write but `layoutSettings` answers `layout_disabled`; the reads answer.
6. **Seven error codes:** `layout_disabled` 409, `layout_invalid` 400 (details: at most ten findings as place and code, never a value), `layout_not_found` 404, `layout_stale` 409,
   `proposal_not_found` 404, `proposal_stale` 409, `layout_busy` 503 with `Retry-After: 1`. A file of a newer version is `layout_invalid` with the issue `schema_newer`, a full slot table
   `validation_failed` with `slots_full`, and a failure of the machine an internal error.
7. **ETag.** `GET /layout` sends the weak ETag of the store (0122); a matching `If-None-Match` is answered 304 with no body by the handler.
8. **A body too deep for a schema is a refusal.** A recursive schema overflows the stack near 2,000 levels; the route adapter answers that `RangeError` with `validation_failed`.
9. **The never-sentence.** A layout or a panel never starts, resumes, kills, resizes, prompts or reads a terminal, and never holds a grant or the cookie. The route module imports no
   terminal module; of the sessions it sees their live names (`LiveSessionNames`), to bind a slot to one that runs and to drop one that ended.

## Evidence

- `server/test/layout-routes.int.test.ts`: the tier of every route (cookie, control token, the bearer of a real grant, csrf, Origin, body limits), 304, every refusal of the store, and
  300 fuzzed operations, applies, undos, switches and resets after which a fake terminal host has counted no create, kill, resume, write or resize.
- `runtime/tests/tooling/layout-routes-boundary.test.ts`: the imports and names of the route module.
- Measured with a fresh build: with the table unused by the web client the initial JS stays at 185.8 kB and All JS at 444.2 kB. A trial build that imported `layoutRoutes` in the web entry
  gave 190.6 kB initial JS (+4.8 kB, within the gate of 5 kB) and 448.9 kB All JS, over its limit of 446 kB.

## Alternatives

- **The sixteen routes inside `routes`.** Rejected for now: it puts the layout schemas in the bundle before a page uses them, and All JS would be over its limit.
- **A typed wire document (`z.record`) in `GET /layout`.** Not needed: nothing of the route schemas is in the bundle. It stays the way out for the package that brings the panel host.
- **`PUT` and `DELETE` for slots.** Rejected: the route registry has GET and POST only.
- **Reads at the session tier.** Rejected: the command line has no session credential, and no reader answer names a session.

## Consequences

- The package that adds the panel host imports `layoutRoutes` in the browser and pays its weight then: it needs a smaller schema there or a decision about the All JS budget.
- A test or a tool that walks every route walks `routes` and `layoutRoutes`.
- The routes are mounted by the boot wiring of the store (CAW-116); until then no instance serves them.
