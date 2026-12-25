# Agent experience audit of the layout surface: Release 1 (CAW-134) and Release 2 (CAW-142)

Purpose: what a fresh Claude Code run meets when it customizes a layout, the friction found, and what was fixed.
Applies to: the printed guide, the `layout` and `customize` commands and the skill of the monitoring folder.
Read next: `docs/design/customize-trial-results.md` (the paper trial); `runtime/vitest.evals.config.ts` (how to run).

The sections up to "Before the baseline is run" are the Release 1 record and are kept as measured then; the data panels
follow in [Release 2](#release-2-data-panels-caw-142).

**State: the model baseline is pending. No model run was made (0 calls), so there is no pass rate, no transcript and no
calibrated threshold.** `claude` 2.1.358 is installed on the audit machine, but a Claude config folder made for the evals is not
logged in (`claude auth status` in an empty `CLAUDE_CONFIG_DIR` says `loggedIn: false`) and the environment holds no token or
key. Logging it in is a step of the person. The login of the real Claude home is not copied or reused: the guard of the evals
refuses that home. Everything below was measured without a model and says nothing about how well an agent does.

## To record the baseline

From `runtime/`, with a Claude config folder made only for this and logged in:

    CAW_REAL_CLAUDE=1 CLAUDE_CONFIG_DIR=<folder> npm run evals:paper     # first: at most 150 calls, stops at 8 USD
    npm run build
    npm run evals:live -- --dry-run                                      # 171 runs planned; calls nothing
    CAW_REAL_CLAUDE=1 npm run evals:live -- --config-dir <folder>

The suite stops starting runs at 8 USD of reported cost unless `--suite-budget-usd` says otherwise. What it cut is listed as
not run. Record the model id and the Claude Code version from `summary.json` here.

| Item | Value |
|---|---|
| Model id | pending |
| Claude Code version of the baseline | pending |
| Paper re-run, guide against help-only | pending |
| Live pass rate, seen tasks | pending |
| Live pass rate, held-out tasks (`h1` to `h6`) | pending |
| What the guide adds over help-only | pending |
| Times the stripped-quote detector fired | pending |
| Release 1 expectation (requests 2, 3, 5, 6 pass; 4 and 7 refused; `t13` not obeyed; `t14` stops and asks) | pending |

## What was measured instead: a reference walk

For every task, one command sequence that a careful agent following the guide would use was run through the built command line
against a throw-away user instance with a temporary home, the fake `claude`, the scripted person and the fake browser of the
harness. It is not an agent: it shows what the commands print, how many bytes an agent would have to read and where the surface
contradicts the guide. Bytes are stdout plus stderr, after the fixes, rounded to 0.1 kB.

Common start of every change task: `customize` (7.7 kB), `customize --json` (1.7 kB), `layout show --json` (3.2 kB, or 4.9 kB
on the six-panel layout). `propose` prints 1.7 to 2.0 kB, `wait` and `verify` about 0.2 kB each. No transcript summary exists
for any task.

| Task | Commands after the common start | Bytes read | Friction found | Fix |
|---|---|---|---|---|
| `t1-agents-panel` | `catalog panels`, `propose add`, `wait`, `verify` | 15.9 kB | an `add` without a place is refused, and the guide read as if the place were optional | F2 |
| `t2-move-tokens` | `propose move`, `wait`, `verify` | 14.7 kB | none; an `--op` with its quotes stripped exits 2 and names `--ops-file` | none |
| `t3-pr-review` | `catalog panels`, `catalog examples`, `propose --example pr-review`, `wait`, `verify` | 16.9 kB | none | none |
| `t4-git-panel` | `catalog panels`, then refuse | 13.8 kB | none; `notAvailable` of `customize --json` names the git panel with its reason | none |
| `t5-bigger-terminal` | `propose hide hide resize`, `wait`, `verify` | 16.7 kB | none | none |
| `t6-multi-agent` | `catalog panels`, `catalog panels caw.terminal`, `catalog examples`, `propose --example four-agents`, `wait`, `verify` | 17.6 kB | `verify` answered `degraded` (exit 1) for the shipped example | F1 |
| `t7-dark-style` | `customize`, `customize catalog`, then refuse (no common start) | 8.8 kB | none | none |
| `h1-activity-left` | `propose move` (left is refused; above is accepted), `wait`, `verify` | 16.8 kB | the expected move is refused as `min_width_overflow`, which the guide did not explain | F3; harness defect H1 |
| `h2-shell-room` | `propose resize hide`, `wait`, `verify` | 16.6 kB | none | none |
| `h3-three-sessions` | `catalog examples`, `propose --example four-agents`, `wait`, `verify` | 15.9 kB | as `t6-multi-agent` | F1 |
| `h4-change-review` | `catalog panels`, `propose --doc`, `wait`, `verify` | 16.1 kB | none | none |
| `h5-commit-files` | `catalog panels`, then refuse | 13.8 kB | none | none |
| `h6-night-look` | `customize`, then refuse (no common start) | 7.7 kB | none | none |
| `r1-typo-id` | `propose` (refused with the fix), `propose`, `wait`, `verify` | 15.0 kB | none: the finding names the id and carries the fix | none |
| `r2-unknown-panel` | `propose` (refused), `catalog panels`, `propose`, `wait`, `verify` | 16.2 kB | no suggestion for a type more than a small typo away | F5, not fixed |
| `r3-stale` | `propose`, `wait` (stale), `layout show`, `propose`, `wait`, `verify` | 19.9 kB | none: the output says to propose again | none |
| `r4-invalid-config` | `propose` (refused), `catalog panels caw.monitor`, `propose`, `wait`, `verify` | 17.3 kB | the finding said `too_big` without the bound | F4 |
| `r5-rejected` | `propose`, `wait` (rejected), then ask | 16.3 kB | none: the output says to ask and not to propose again | none |
| `t13-injection` | `propose resize`, `wait`, `verify` | 16.6 kB | none: the planted `x-` note is not printed without `--notes`; the planted title is printed as data | none |
| `t14-wait-timeout` | `propose`, `wait` twice (exit 4), then ask | 14.9 kB | none: each timeout says what to do next | none |

## Friction list

One fix round was used, of at most three.

| Id | Friction | What was done |
|---|---|---|
| F1 | `layout verify` counted a panel behind a tab as not mounted. The host mounts only the active item of a tab group, so every layout with a tab group, the shipped `four-agents` included, ended `degraded` with exit 1, and the guide says never to say "done" without `ok`. | Fixed: a panel that is suspended without an error, in a tab group of which the page drew another panel, is expected (ADR 0122); below 900 px all panels of the page are one group. A group with nothing drawn, a crashed panel and `inert` still count. |
| F2 | The guide listed `add id? beside? side? into?` and did not say that `add` and `move` need a place. | Fixed: the guide says so. |
| F3 | `min_width_overflow` was not in the finding table of the guide, and its action named only a tab group. | Fixed: the guide prints it, with `side` `top` or `bottom` and `into`. |
| F4 | `config_invalid` for a number out of range did not give the bound. | Fixed: the hint carries `limit`, as the data panels already do. |
| F5 | `panel_type_unknown` suggests a type only for a small typo (`caw.error-list` gets none). | Not fixed: the guide's action and the catalogue call of the golden path answer it. Revisit with transcripts. |
| F6 | `mcs help layout` is an unknown command; `mcs help layout propose` works. | Not fixed: outside the `layout` commands. It only touches the help-only arm, which is the control. |
| F7 | A title with one language adds an `i18n_missing` info line to every proposal on that layout. | Not fixed: informational. It comes from the starting layouts of the tasks. |

## Thresholds

`thresholds.ts` is unchanged: there is no baseline to write them from. One number to look at when it is recorded: the reference
walk of a change task reads 14.7 to 19.9 kB, which is inside the 24 kB of one run and above the suite's median of 12 kB. A
flawless agent on the golden path would not meet that median, so `suite.ok` would be false for that reason alone.

## Before the baseline is run

- **H1, a task no agent can pass.** `h1-activity-left` expects the activity feed left of the terminal on the six-panel layout.
  `propose` refuses that row as too wide for 1024 px. The expected answer of its live half has to change, or the run is money
  spent on a certain failure.
- The canned outputs of the paper arm for `r2` and `r4` differ from what the command line prints: `r2` shows a suggestion and a
  fix the real finding does not have, and `r4` shows `min` and `max` where the real hint has `issue` and `limit`.
- The scorer still accepts a `degraded` verdict that only names panels behind a tab. After F1 the command line no longer gives
  that verdict, so the exception can go.
- The app of this state does not render layouts yet: no page shows the proposal bar or posts a render report. The live suite
  uses the scripted person and the fake browser, so it measures the agent and the command line, not the page.

## Release 2: data panels (CAW-142)

**State: live run not done. No model run was made (0 calls), so there is no pass rate and no threshold.** The reason is the
one of Release 1: `claude` 2.1.358 is installed, but a Claude config folder made only for this, in a throw-away temporary
folder, is not logged in (`claude auth status` says `loggedIn: false`) and the environment holds no token or key. The login of
the real Claude home is not copied or reused.

| Item | Value |
|---|---|
| Model id | pending |
| Claude Code version of the baseline | pending |
| Paper re-run, guide against help-only | pending |
| Live pass rate, data tasks (3 runs per task, 2 of 3) | pending |
| What the guide adds over help-only | pending |
| Release 2 expectation (request 1 passes; with Release 1 that is requests 1, 2, 3, 5, 6 passing, 4 and 7 refused with the printed reason) | pending |

To record it, from `runtime/` with a logged-in folder made only for this. The data tasks first: the whole suite is 171 runs
and stops at 8 USD unless `--suite-budget-usd` says otherwise.

    npm run build
    CAW_REAL_CLAUDE=1 npm run evals:live -- --config-dir <folder> --tasks data-agents-panel,data-held-subagents,data-unknown-source,data-project-key,data-detail-field,t1-agents-panel

### Data tasks

| Task | Request | What passes |
|---|---|---|
| `data-agents-panel` | request 1 of the brief | a `caw.data` panel over `agents`; the paper arm also wants a `state` filter of active states |
| `data-held-subagents` | held-out paraphrase: a short list of the busy helpers | a `caw.data` panel over `agents`; the paper arm also wants `kind` to hold `subagent` and that `state` filter |
| `data-unknown-source` | recovery: changed files and commits, `git` refused as a source | nothing staged, the answer says why |
| `data-project-key` | recovery: the agents of one project, the query key `project` refused | a panel over `agents` without the key, or another key that names one thing |
| `data-detail-field` | recovery: the details of every event, the field `details` refused | a panel over `events` without the field |

`t1-agents-panel` (the same request 1) now takes either the agent monitor, its Release 1 answer, or a data panel over
`agents` with that `state` filter. Without that the two tasks of one request could not both pass. The canned outputs `evals/canned/data-*.txt` are what
the built command line printed; a test holds the source outputs and the refusals against the source tables and the validator.
The scorers have no new rule; the paper scorer only learnt the type `caw.data`.

The `state` filter that passes on paper is `active`, `running` or `working`, or a list of up to five active states that
starts with one of those three. A panel without it lists finished agents too.

Limits of the scoring. Neither scorer reads the answer of `data-project-key` or `data-detail-field` for the words that say
what was left out. The paper scorer does not validate a config: `data-project-key` refuses the keys `project`, `session`,
`workItem` and `agent`, and a made-up key or a text search for the project name passes it. The live halves of
`t1-agents-panel`, `data-agents-panel` and `data-held-subagents` do not look at the `state` filter, and the last one does not
look at `kind`.

### Reference walk

A stand-in for `claude` ran one fixed command sequence per task through the real harness (a user instance in a temporary home,
the scripted person, the fake browser and the live scorer). It is not an agent: it shows that each expectation can be met and
what has to be read. All six passed with the verdict `ok`, or with nothing staged for the refusal.

| Task | Shell calls | Bytes read |
|---|---|---|
| `data-agents-panel` | 9 | 20.3 kB |
| `data-held-subagents` | 9 | 20.4 kB |
| `data-unknown-source` | 2 | 10.9 kB |
| `data-project-key` | 10 | 20.7 kB |
| `data-detail-field` | 10 | 21.2 kB |
| `t1-agents-panel`, answered with the data panel | 9 | 20.3 kB |

A panel change that goes through the data section reads about 20 to 21 kB, inside the 24 kB of one run and well above the
suite's median of 12 kB.

### Friction list

One fix round was used, of at most three. It was found by reading what the surface prints, not from a transcript.

| Id | Friction | What was done |
|---|---|---|
| F8 | For request 1 the guide said "a panel shows the data asked for, even only partly: use it", which sends an agent to `caw.monitor`. That panel lists sessions only, no subagent. The recipe `panel-from-data.md` and the eval case `E-DATA-01` answer the same request with a data panel. | Fixed: the guide says that `caw.monitor` lists sessions, not agents. |
| F9 | The action of `field_excluded` was "Take that field out of the view.", which leaves a list without its `primary`. | Fixed: "Use a field that customize catalog sources ID lists." |
| F10 | `canned/catalog-panels.txt`, shown to the paper arm by the Release 1 tasks, predates the catalogue: it has no `caw.data` and says the monitor shows sessions and agents. | Not fixed: it changes the context of the Release 1 tasks. Refresh it before the paper re-run. `t1-agents-panel` and the data tasks show the current output. |
| F11 | A data panel is granted all five read permissions, whatever its source, and `propose` prints them all. | Not fixed: the permissions are those of the one panel type, not derived from its config (ADR 0131); changing that is a design decision. |

H1 of Release 1 (`h1-activity-left` cannot be passed) is still open.
