# 0109 Stale-state audit: an answered dialog, a resumed session and a foreign hook caller

Status: Accepted (CAW, 2026-12-24); the registry rule of decision 1 rests on behaviour that is UNVERIFIED against the real client (spike D
is pending, see "Verification"). Owner: the attention block (CAW-79). Amends the text of rule S-6a, of rule S-6c and of the end of a session
(S-3) of ADR 0018. Related: 0069 (the registry observation keeps its read time), 0107 (the classifier that turns S-6 into `needs_you`). The
cases and their results are in [`docs/design/stale-state-audit.md`](../design/stale-state-audit.md).

## Context

The attention center alerts on the rule that decided a state (ADR 0107), so a state that stays after its evidence went away is a false
alert. The audit drove the lifecycle, the terminal linker and the hook handler through such cases. Three failed:

- A permission dialog that the person approves produces no hook and no transcript record until the tool ends. During a long tool the session
  stayed `waiting_input` (S-6a, and S-6c when the `permission_prompt` notification had fired).
- A session resumed after `SessionEnd` stayed `completed` until its first new record, and its old turn, dialog and background task would
  have come back with it.
- A payload of another agent tool that runs the Claude Code hooks was stored under its own event names; its session never gets an end here.

## Decision

1. **A later `busy` registry observation answers a permission dialog.** A permission request, and the `permission_prompt` notification of
   the same dialog, no longer count when the latest registry observation of the session says `busy`, its process is alive and its time is
   later than the request (or the notification) by more than one `lifecycle.registryPollMs`. `waiting`, `idle`, a dead process and an older
   stamp change nothing. A request made after the observation is open again. Elicitation and agent-input notifications are not touched.
2. **The observation need not be `registryLive`.** An unchanged status is announced again only every 60 s, while `registryLive` holds for
   two polls (10 s). A veto tied to liveness would give the alert back for most of each minute.
3. **A `resume` start after the end reopens the session.** A `SessionStart` of source `resume` later than `SessionEnd` by more than
   `lifecycle.reopenToleranceMs` ends S-3. The turn and its prompt, the tools, the dialogs, the blocking notifications and the pending
   background tasks from before that end count no more, so a session closed during its first turn waits for a prompt (S-8f). A subagent
   or workflow run is an active child again only with something written (or a run launched) more than the same tolerance after that end.
   The other start sources change nothing.
4. **A foreign hook caller is dropped, failing open.** The handler drops a payload only when it carries a marker of the table
   `FOREIGN_CALLER_MARKERS` (`cursor_version`) and names an event that is not one of the installed Claude Code events. Nothing is spooled;
   the handler log gets a `FOREIGN_CALLER` line with the marker name, at most one an hour (such a tool fires with every event, and the
   log is read by its tail). The ingest health does not count the code as an error; `hooks status` and `doctor` list it. The code is
   upper case like the other handler codes, because the reader of that log counts any other shape as `UNKNOWN`.
5. **No rule id changes**, so `ATTENTION_RULES` stays as it is.

## Alternatives rejected

- Any registry status other than `waiting` answers the dialog: `idle` says nothing about a tool that runs, and a missed block leaves an agent
  waiting for hours while a spurious alert is a nuisance.
- A timeout on an open request: the same trade, with no evidence at all.
- Writing `resolved` into the permission fact: the facts are joins of what events say; the answer is derived when it is read.
- Dropping every payload with the marker: a tool that sends Claude Code's own event names may well drive a real session.

## Verification

- Unit: `lifecycle/stale-state.test.ts` (TC-STALE-01 to 05), `link/stale-linker.test.ts` (TC-STALE-06),
  `cli/src/hook/foreign-callers.test.ts` (TC-STALE-07).
- **Not verified:** which status the registry holds while a permission dialog is open. Decision 1 is right when it says `waiting` (or
  anything but `busy`). If the client keeps `busy` during a dialog, the next repeat of that status (within about 60 s) would clear a real
  alert: remove the two calls of `answeredPerRegistry` in `lifecycle/rules.ts` then. Spike D records the answer; this was landed under the
  plan's default for a pending spike (land the narrow form when the unit case fails and nothing contradicts it).
- **Not verified:** whether `background_task_count` counts a background dev server. S-8a and S-8b are unchanged.
- **Not verified:** the payload another tool really sends. The marker and the event names come from the report of that class of caller.

## Consequences

- An approved long tool reads `working` or `waiting_tool` once a `busy` observation arrives. When the approval does not change the registry
  status, that is at the next repeat, up to about a minute later.
- A process that dies without `SessionEnd` and is resumed keeps its open turn: no end marks the old process.
- Open finding, not changed here: rules S-6b, S-8b and S-9a need `registryLive`, which holds for 10 s after an announcement that an
  unchanged status repeats only every 60 s, so their state can alternate.
