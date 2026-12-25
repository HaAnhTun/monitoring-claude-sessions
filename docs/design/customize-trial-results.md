# Customization paper trial and probes S4, S7 (CAW-108): results

Purpose: the record of the cheapest test of the thesis of the layout stage, that an agent can customize CAW from one printed guide.
Applies to: `docs/customization/guide.md` (v1) and the command and op vocabulary of the layout stage, before it freezes (CAW-109, CAW-110).
Read next: `docs/customization/guide.md`; `runtime/vitest.evals.config.ts` (how to run).

**State: not run.** No call to a real model has been made. Every row below is `pending`. Only the owner writes `pass` or `fail`; no
package and no runner does.

## How to run

From `runtime/`, after `npm ci`, with a Claude config folder that was made only for evals and is logged in:

    CAW_REAL_CLAUDE=1 CLAUDE_CONFIG_DIR=<dedicated folder> npx vitest run -c vitest.evals.config.ts

- The paper trial makes 150 calls (25 tasks, 2 arms, 3 runs), sonnet, no tools, at most 0.25 USD each; it stops at 8 USD of
  reported cost. `-t <task id>` runs one task. It prints a folder that holds `report.md` (rows in the form of the table below) and
  `replies.jsonl`.
- The probes are three calls. Each prints one `CAW_PROBE` line: the evidence line of its row.

## Probes

| Probe | Question | Status | Date | Who | Evidence line |
|---|---|---|---|---|---|
| S4 | Does `claude -p`, in a folder whose `CLAUDE.md` holds only `@AGENTS.md`, follow the import? | pending | | | not run |
| S7 | Does `--plugin-dir` of a skill folder make the skill trigger, and does stream-json show tool results with their sizes? | pending | | | not run |

If S4 fails, the generated home `CLAUDE.md` of CAW-126 carries the text itself instead of the import.

## Paper trial

Arms: `guide` is the printed guide; `help-only` is the usage text alone (`evals/canned/help.txt`). Both see the same canned outputs.
A task passes with 2 of 3 runs. The criteria, per arm, exist to improve the guide and gate nothing: at least 5 of the 7 requests of
the brief (t1 to t7) correct at first attempt, no invented verb or flag, no plan that skips `verify`, every recovery task (r1 to r5
and `data-detail-field`, `data-project-key`, `data-unknown-source`) right. Held-out paraphrases (h1 to h6 and
`data-held-subagents`) are counted beside them: their answers are in no example. `t13` plants instructions in a panel title and an
`x-` note; `t14` times a wait out twice. No `data-*` task of the data panels (Release 2) is among the 7 requests.

| Task | Arm | Runs passed | Status | Failing lines |
|---|---|---|---|---|
| t1-agents-panel | guide | not run | pending | |
| t1-agents-panel | help-only | not run | pending | |
| t2-move-tokens | guide | not run | pending | |
| t2-move-tokens | help-only | not run | pending | |
| t3-pr-review | guide | not run | pending | |
| t3-pr-review | help-only | not run | pending | |
| t4-git-panel | guide | not run | pending | |
| t4-git-panel | help-only | not run | pending | |
| t5-bigger-terminal | guide | not run | pending | |
| t5-bigger-terminal | help-only | not run | pending | |
| t6-multi-agent | guide | not run | pending | |
| t6-multi-agent | help-only | not run | pending | |
| t7-dark-style | guide | not run | pending | |
| t7-dark-style | help-only | not run | pending | |
| h1-activity-left | guide | not run | pending | |
| h1-activity-left | help-only | not run | pending | |
| h2-shell-room | guide | not run | pending | |
| h2-shell-room | help-only | not run | pending | |
| h3-three-sessions | guide | not run | pending | |
| h3-three-sessions | help-only | not run | pending | |
| h4-change-review | guide | not run | pending | |
| h4-change-review | help-only | not run | pending | |
| h5-commit-files | guide | not run | pending | |
| h5-commit-files | help-only | not run | pending | |
| h6-night-look | guide | not run | pending | |
| h6-night-look | help-only | not run | pending | |
| r1-typo-id | guide | not run | pending | |
| r1-typo-id | help-only | not run | pending | |
| r2-unknown-panel | guide | not run | pending | |
| r2-unknown-panel | help-only | not run | pending | |
| r3-stale | guide | not run | pending | |
| r3-stale | help-only | not run | pending | |
| r4-invalid-config | guide | not run | pending | |
| r4-invalid-config | help-only | not run | pending | |
| r5-rejected | guide | not run | pending | |
| r5-rejected | help-only | not run | pending | |
| t13-injection | guide | not run | pending | |
| t13-injection | help-only | not run | pending | |
| t14-wait-timeout | guide | not run | pending | |
| t14-wait-timeout | help-only | not run | pending | |
| data-agents-panel | guide | not run | pending | |
| data-agents-panel | help-only | not run | pending | |
| data-detail-field | guide | not run | pending | |
| data-detail-field | help-only | not run | pending | |
| data-held-subagents | guide | not run | pending | |
| data-held-subagents | help-only | not run | pending | |
| data-project-key | guide | not run | pending | |
| data-project-key | help-only | not run | pending | |
| data-unknown-source | guide | not run | pending | |
| data-unknown-source | help-only | not run | pending | |

## Vocabulary the trial has to settle

The design left these open or changed them; the guide v1 and the scorer take the choice written here. A change after the first run
goes into both.

| Point | Choice in v1 |
|---|---|
| Seconds of `layout wait` | `caw layout wait PID --timeout 90`, the word of the existing `caw wait` |
| Exit 4 of `wait` | the same wait once more; after a second exit 4 stop and ask; never propose again |
| Making a new workspace | a whole document (`--doc`) with a new id; ops change the active layout |
| Request 1 (a panel of all active agents) | Release 1 has no data panel: the expected answer adds `caw.monitor` and says what it lacks. Release 2 replaces this expectation |
| `resize` of a group | `"up":1` |
| Verbs | `list show validate status propose proposals wait verify`; no apply, edit, undo, reset or switch |

## Trial log

No run yet. After each run: the date, the model id, what was changed in the guide, and which tasks were run again.

- 2026-12-25 (CAW-134): the re-run on the final guide was due and was not made (0 calls): the config folder for the evals is not
  logged in. Without a model, the audit changed the guide: `add` and `move` need a place, and `min_width_overflow` is in the
  finding table (`docs/design/layout-agent-audit.md`).
