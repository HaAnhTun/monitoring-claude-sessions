# Stale-state audit (CAW-79, 2026-12-24)

A stale state is one that the evidence no longer supports: the attention center would alert, or stay silent, for nothing. This note lists
what was driven, what was real and what was changed. Decisions: [ADR 0109](../decisions/0109-stale-state-audit-decisions.md).

## Lifecycle (`runtime/packages/engine/src/lifecycle/stale-state.test.ts`)

| Case                          | Test        | What was driven                                                                                                                                                            | Result                                                                                                                                        |
| ----------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| H-1 late hooks                | TC-STALE-01 | `SubagentStop`, `PostToolUse`, `PreCompact`, a second `Stop` and `idle_prompt` after a `Stop`, in every order                                                              | holds: never `working`, `running` or `waiting_tool`; `waiting_agent` only after a later `SubagentStart`                                       |
| H-2a answered                 | TC-STALE-02 | the end, the batch or the transcript result of the same input                                                                                                              | holds                                                                                                                                         |
| H-2b denied                   | TC-STALE-02 | `PermissionDenied`, a denied transcript result                                                                                                                             | holds                                                                                                                                         |
| H-2c approved, long tool      | TC-STALE-02 | the request, then no record for ten minutes, the registry `busy`                                                                                                           | **failed, fixed**: S-6a and S-6c stayed; a later `busy` observation now answers the dialog                                                    |
| H-2d hash parity              | TC-STALE-02 | twelve inputs hashed from the hook payload and by the transcript normalizer with the keys reordered; the shim calls that function (`cli/src/hook/foreign-callers.test.ts`) | holds                                                                                                                                         |
| H-3 Escape                    | TC-STALE-03 | an interrupt with a dialog open, no `Stop`                                                                                                                                 | holds: `turn_ended`, interrupted                                                                                                              |
| H-4 background shell          | TC-STALE-04 | `Stop` with a background task count of 0 and of 1, the registry `idle`                                                                                                     | unchanged: a count of 1 is `waiting_agent` (S-8a) until the session was quiet for `staleAfter`, then S-8b                                     |
| H-5 resume after `SessionEnd` | TC-STALE-05 | `SessionStart` of source `resume` a day later, the registry `idle` or silent; the same with a dialog, a background task, a subagent or a workflow run open at the end      | **failed, fixed**: stayed `completed`; now ready, no `done`, and nothing of the closed process is waited for (closed in its first turn: S-8f) |

## Linker (`runtime/packages/engine/src/link/stale-linker.test.ts`)

| Case                                 | Test        | What was driven                                               | Result                                                                                    |
| ------------------------------------ | ----------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| H-6a nested `claude -p`              | TC-STALE-06 | the root's entry and a descendant's entry together            | holds: the root wins, the child is neither linked nor ambiguous                           |
| H-6b root entry missing for one poll | TC-STALE-06 | a linked terminal loses its entry while the child's exists    | holds: a linked terminal leaves the ladder; no change to `link/rules.ts`, no `rootIsShim` |
| H-6c `/clear`                        | TC-STALE-06 | the root's entry gets a new session id while the child exists | holds: the link stays, the old id is in `previousSessionIds`                              |

Limit, pinned by a test: a terminal that was never linked takes a descendant entry, because a `cmd.exe` shim needs that and the ladder cannot
tell a shim from `claude.exe`. A nested `claude -p` needs a turn of the root, whose entry exists by then and wins.

## Hook handler (`runtime/packages/cli/src/hook/foreign-callers.test.ts`)

| Case               | Test        | What was driven                                                                                                      | Result                                                                                                                                             |
| ------------------ | ----------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| H-7 foreign caller | TC-STALE-07 | a payload with `cursor_version` and event names of its own; every Claude payload fixture with and without the marker | **failed, fixed**: dropped with the log code `FOREIGN_CALLER` (one line an hour, no error in the health report); every Claude payload goes through |

## Not verified against a real client

Spike D is pending. It settles the registry status during a permission dialog (the premise of the H-2c fix) and what
`background_task_count` counts (H-4). Until then ADR 0109 states what to undo if the answer is the other one.

## Found and left open

`registryLive` holds for two registry polls (10 s) after an observation, and the reader announces an unchanged status again only every 60 s.
Rules S-6b, S-8b and S-9a therefore alternate with the rule below them while the status does not change. It needs its own change (the
reader, or the window) and tests; the veto of H-2c does not depend on the window.
