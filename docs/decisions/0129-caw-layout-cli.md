# 0129 The command line reads the layout and stages proposals; the person decides

Status: Accepted (CAW, 2026-12-25). Owner: the agent surface of the layout stage (CAW-127, CAW-128). Related: 0008 (the CLI envelope), 0046 (terminal-safe output), 0120 (the
layout document), 0121 (the customization store), 0123 (the layout routes), 0128 (what the binary prints).

## Context

An agent works on the layout from a shell. It must be able to look at what is applied, at the panel types and at the schemas, with the app running or not, and it must never be able
to apply a change for the person. Layout text (titles, requests, `x-` notes) is written by agents and read by the next one. Windows PowerShell 5.1 and cmd remove the double quotes of
an argument.

## Decision

1. **Commands, all on the app instance** (`userOnly`, so `--repo`, `--root` and `--task` are refused): `customize` (the guide as text, the manifest with `--json`),
   `customize catalog [panels|sources|limits|examples] [ID]`, `customize schema [NAME]`, `layout list|show|validate|status`. They write nothing and start nothing.
2. **A port and one binding.** The verbs use `LayoutOps` (`cli/src/layout/ops-port.ts`); `real-ops.ts` binds it to `@mcs/engine/customize`, which works with no server. The store is
   never started, so reading makes no proposal of an edited file: the command compares the file of the applied layout itself. Staging goes through the store's `propose`, after the
   app folder is made as `config set` makes it. The command line writes no file of the store itself.
3. **No verb applies, undoes, resets or switches.** The command line has no session credential. A running app is read through `GET /layout` and `GET /layout/report` only, the two
   `reader` routes, with the control token as a Bearer value to the loopback address of the probe; an answer without the id of the instance is not used. The token is never printed.
4. **Four error codes**: `LAYOUT_INVALID`, `LAYOUT_NOT_FOUND`, `PROPOSAL_NOT_FOUND`, `PROPOSAL_STALE`, all exit 1. A refusal of the store becomes one of these or an existing code
   (`layout_busy` and `slots_full`: `WORKSPACE_BUSY`; `state_unwritable`: `WORKSPACE_INVALID`; `layout_disabled`: `CONFIG_INVALID`; `proposal_limit` and `schema_newer`:
   `LAYOUT_INVALID` with the reason in `details`).
5. **Three channels for operations**: `--op`, `--ops-file FILE` and `--ops-file -`. An `--op` that is not JSON, has no double quote and has the shape of an object is answered with
   the hint that the shell removed the quotes. Every input has a byte limit and only plain files are read.
6. **Layout text is data.** `layout show` leaves the `x-` notes out unless `--notes` asks for them; every part is made one line of safe text, and the output layer escapes the rest (0046).
7. **Fail-soft entry point.** `customize --json` never fails because of the state of the machine: a part that cannot be read gives `health: "degraded"`.
8. **Examples** are read from `examples/index.json` of the skill folder: an array of entries with `id`, `kind`, `covers` and `summary` (other keys are ignored). Without the file the
   output says that none are installed. `propose --example NAME` reads `examples/layouts/NAME.json`.
9. **One verb asks for a change** (CAW-128): `layout propose` with exactly one of `--op`, `--ops-file`, `--doc` and `--example`. The candidate is judged before the store is called, so
   an error stages and writes nothing; warnings pass. `--fix` applies the certain fix of a finding to the candidate only and lists each one. There is no `edit`, `--amend` or
   `--rebase`: a stale proposal is answered by proposing again, a past revision with `--doc`. `layout proposals [PID]` lists and shows.
10. **`layout wait PID` leaves the decision to the person.** It reads the proposal from the store every 500 ms (90 s by default, 900 at most) and asks the app whether it runs. Exit 0
    applied; 1 rejected, stale or expired (the status is in `data`, there is no error object); 4 still pending at the deadline: the wait is run again (its output names `layout wait PID`, and `propose --wait` gives it as `next`), never the proposal. A pending proposal with
    the app stopped is `INSTANCE_NOT_RUNNING`; `propose --wait` has already staged, so there it keeps its result, warns and exits 1, with the wait as `next`. Apply commits before it marks the proposal, so a `stale` reading is read once more before it is reported.
11. **`layout verify` judges the render reports** with `verdictOf` (`@mcs/shared/customize`), which takes its word from `evaluateReport` (0122) and adds the problems. Exit 0 only for
    `ok`; 4 when `--wait` passed and the answer could still have changed.

## Evidence

- `cli/test/customize.int.test.ts`, `layout-readonly.int.test.ts`: on an empty home every command leaves the tree as it was; a corrupt layout file leaves `active.json` byte for byte; a
  running app reports one viewer after a posted report and no output holds the control token.
- `tests/tooling/layout-boundary.test.ts`: the command sources load no terminal module and call no operation of the store that changes what is applied.
- `cli/test/layout-stage.int.test.ts` (the walkthroughs as golden files) and `layout-wait.int.test.ts`: against a running app the command line makes reader GETs only, no
  terminal is created, and no output holds the control token, the cookie or a login code.

## Alternatives

- **Writes over HTTP.** The control token opens no write route, and a session cookie would give the command line the person's consent.
- **A started store for reading.** It would poll, write proposals of edited files and defend files, and two processes would do the work of one.

## Consequences

- With the app stopped an edited layout file is reported as drift, not as a proposal; the app makes the proposal when it runs.
- A binding of a slot lives in the memory of the app: a stopped app has none.
- The person sees the proposal in the browser at `<address>/?preview=<id>`; the command line prints that plain address and never a login URL or an access code.
