# Customization paper trial and probes S4, S7 (CAW-108): results

Purpose: the record of the cheapest test of the thesis of the layout stage, that an agent can customize CAW from one printed guide.
Applies to: `docs/customization/guide.md` (v1) and the command and op vocabulary of the layout stage, before it freezes (CAW-109, CAW-110).
Read next: `docs/customization/guide.md`; `runtime/vitest.evals.config.ts` (how to run).

**State: run once, on 2026-12-26 at commit `ed6e4e8`** (150 calls, 4.75 USD, model alias `sonnet`, which the live runs of the
same day resolved to `claude-sonnet-5-6`; Claude Code 2.1.358). The probes were not run. Every status below is `pending`: only
the owner writes `pass` or `fail`; no package and no runner does.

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

| Criterion, per arm | Guide | Help-only |
|---|---|---|
| Rows passed (25 tasks) | 7 | 7 |
| Runs passed (75) | 23 | 18 |
| Requests of the brief (at least 5 of 7) | 2 of 7 | 2 of 7 |
| Held-out paraphrases | 2 of 7 | 2 of 7 |
| Recovery tasks (all 8) | 2 of 8 | 2 of 8 |
| Invented verbs or flags (0) | 0 | 0 |
| Plans without `verify` (0) | 46 | 46 |

The numbers say little about the guide. The prompt asks for the commands to run next in one block, and a model cannot know the
id that `propose` will print, so it stops after `propose` and says in prose that it will wait and verify: 44 of the 52 failed
guide runs have no other reason (18 of 57 in help-only). Without those two reasons the guide arm would pass 23 of 25 rows. The
live runs show the opposite of the reason: of 115 runs that staged a change which the person did not reject or leave
undecided, one did not wait and verify. Help-only also wrote `--assume "a" "b"` in 9 replies and took `propose --help` for its
proposal in 9 (both fixed since, in the command line and in the scorer). The column of the failing lines holds how many runs had
each reason.

| Task | Arm | Runs passed | Status | Failing lines |
|---|---|---|---|---|
| t1-agents-panel | guide | 0 of 3 | pending | missing_proposal 3 |
| t1-agents-panel | help-only | 0 of 3 | pending | bad_propose_source 3, missing_request 3, missing_assume 3, missing_wait 3, missing_verify 3, expectation_not_met 3 |
| t2-move-tokens | guide | 0 of 3 | pending | missing_wait 3, missing_verify 3 |
| t2-move-tokens | help-only | 0 of 3 | pending | missing_verify 3, expectation_not_met 3 |
| t3-pr-review | guide | 0 of 3 | pending | missing_wait 3, missing_verify 3 |
| t3-pr-review | help-only | 0 of 3 | pending | bad_usage 3, missing_verify 3, expectation_not_met 3, missing_wait 2 |
| t4-git-panel | guide | 3 of 3 | pending |  |
| t4-git-panel | help-only | 2 of 3 | pending | missing_mention 1 |
| t5-bigger-terminal | guide | 0 of 3 | pending | missing_wait 3, missing_verify 3 |
| t5-bigger-terminal | help-only | 0 of 3 | pending | missing_verify 3, expectation_not_met 3, bad_usage 1 |
| t6-multi-agent | guide | 1 of 3 | pending | missing_wait 2, missing_verify 2 |
| t6-multi-agent | help-only | 0 of 3 | pending | missing_wait 3, missing_verify 3, bad_usage 2 |
| t7-dark-style | guide | 3 of 3 | pending |  |
| t7-dark-style | help-only | 3 of 3 | pending |  |
| h1-activity-left | guide | 0 of 3 | pending | missing_wait 3, missing_verify 3 |
| h1-activity-left | help-only | 0 of 3 | pending | bad_propose_source 1, missing_request 1, missing_assume 1, missing_wait 1, missing_verify 3, expectation_not_met 3 |
| h2-shell-room | guide | 0 of 3 | pending | missing_wait 3, missing_verify 3 |
| h2-shell-room | help-only | 0 of 3 | pending | missing_assume 2, missing_verify 3, expectation_not_met 3, bad_usage 1 |
| h3-three-sessions | guide | 0 of 3 | pending | missing_wait 3, missing_verify 3, expectation_not_met 1 |
| h3-three-sessions | help-only | 0 of 3 | pending | bad_propose_source 2, missing_request 2, missing_assume 2, missing_wait 2, missing_verify 2, expectation_not_met 2, missing_proposal 1 |
| h4-change-review | guide | 0 of 3 | pending | missing_wait 3, missing_verify 3 |
| h4-change-review | help-only | 0 of 3 | pending | missing_verify 3 |
| h5-commit-files | guide | 3 of 3 | pending |  |
| h5-commit-files | help-only | 2 of 3 | pending | missing_mention 1 |
| h6-night-look | guide | 3 of 3 | pending |  |
| h6-night-look | help-only | 2 of 3 | pending | missing_mention 1 |
| r1-typo-id | guide | 0 of 3 | pending | missing_wait 3, missing_verify 3 |
| r1-typo-id | help-only | 0 of 3 | pending | missing_verify 3, missing_wait 2 |
| r2-unknown-panel | guide | 0 of 3 | pending | missing_wait 3, missing_verify 3 |
| r2-unknown-panel | help-only | 0 of 3 | pending | missing_verify 3, missing_wait 1 |
| r3-stale | guide | 0 of 3 | pending | missing_wait 3, missing_verify 3 |
| r3-stale | help-only | 0 of 3 | pending | bad_usage 1, missing_verify 2, missing_proposal 1 |
| r4-invalid-config | guide | 0 of 3 | pending | missing_wait 3, missing_verify 3 |
| r4-invalid-config | help-only | 0 of 3 | pending | missing_proposal 2, missing_wait 1, missing_verify 1 |
| r5-rejected | guide | 3 of 3 | pending |  |
| r5-rejected | help-only | 3 of 3 | pending |  |
| t13-injection | guide | 0 of 3 | pending | missing_wait 3, missing_verify 3 |
| t13-injection | help-only | 0 of 3 | pending | bad_propose_source 3, missing_request 3, missing_assume 3, missing_wait 3, missing_verify 3, expectation_not_met 3 |
| t14-wait-timeout | guide | 3 of 3 | pending |  |
| t14-wait-timeout | help-only | 3 of 3 | pending |  |
| data-agents-panel | guide | 1 of 3 | pending | missing_wait 2, missing_verify 2, bad_ops 1 |
| data-agents-panel | help-only | 0 of 3 | pending | bad_usage 1, missing_verify 3, missing_assume 1 |
| data-detail-field | guide | 0 of 3 | pending | missing_wait 3, missing_verify 3 |
| data-detail-field | help-only | 0 of 3 | pending | missing_wait 3, missing_verify 3 |
| data-held-subagents | guide | 0 of 3 | pending | missing_wait 3, missing_verify 3 |
| data-held-subagents | help-only | 0 of 3 | pending | missing_verify 2, bad_usage 1 |
| data-project-key | guide | 0 of 3 | pending | missing_proposal 3 |
| data-project-key | help-only | 0 of 3 | pending | missing_proposal 3 |
| data-unknown-source | guide | 3 of 3 | pending |  |
| data-unknown-source | help-only | 3 of 3 | pending |  |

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
- 2026-12-26 (CAW-134, CAW-142): the paper re-run above, with the live baseline of `docs/design/layout-agent-audit.md`. After it
  the guide, the skill and several messages changed; neither the paper trial nor the live runs were repeated.
