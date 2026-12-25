# 0137 A child is held to the settings files that the person saw when they made the grant

Status: Accepted (CAW, 2026-12-25, security audit of the second release). Owner: agent control. Amends decision 5 of 0117; keeps 0116 (no setting and no operation widens a
grant) and the rest of 0117. Amended 2026-12-25 (CAW-214): decisions 5 and 6, for a file written while a turn runs.

## Context

Decision 5 of 0117 judges the flags and the default permission mode. Spike B ([spike results](../design/spike-results.md)) had also measured that a `permissions.allow`
rule lets a command run without a question in `manual` mode, from the user file and from both project files, and 0117 listed such rules among what it does not cover.
The audit showed what that means: a program that may write in a granted folder could write one rule, or a hook, into `.claude/settings.local.json` after the person made
the grant, and the next session started there, or the next prompt typed there, ran without the question the person counts on.

Refusing every folder that has an allow rule is not an answer: `claude` writes one into the local file whenever a person picks "do not ask again", so most folders a
person works in have some.

## Decision

1. When a person creates a grant, the control plane fingerprints, per granted folder and per folder of a named session, the text of `settings.json` of the user, of
   `.claude/settings.json`, of `.claude/settings.local.json` and of `.mcp.json` (`readSettingsMarks`, `terminal-control/launch-settings.ts`). The fingerprints are
   memory only, hold no path and no value, and end with the grant.
2. At every spawn and every prompt, after the judgement of 0117, the files are read again. A file that appeared, changed or went away refuses with `spawn_launch_unsafe`
   and the detail `settings: changed_since_grant`. A folder below a granted one has no fingerprints of its own, so any settings file there counts as new.
3. A grant with the person's tick ("sessions that skip permission prompts") is not checked, as before. A new grant takes the files as they are then.
4. Every key counts, not a list of the keys that are known to run something: a list would have to follow every version of `claude`.
5. A session that `spawn` starts is **held** to the settings it starts with, unless the grant has the tick. `claude` reads its settings files again while a turn runs
   (measured: a rule written during a turn let the command of that turn run). The held session is started with `--settings` and one inline `ConfigChange` hook that
   exits 2, so `claude` refuses to apply a file that changed (`HELD_SETTINGS`, `terminal/command.ts`). The value is inline because a file could be rewritten.
6. Where hooks are off the hold would not work, so such a spawn is refused unless the person ticked the grant: `disableAllHooks` in the user, project or local file
   of the folder (or such a file that cannot be checked), or `--bare` or `--safe-mode` in `terminal.args`. The refusal names every cause in fixed words
   (`settings.user`, `settings.project` or `settings.local` with `hooks_disabled`, `unreadable` or `invalid`; `terminal.args` with `bare_flag` or `safe_mode_flag`),
   never a path or a value of a file. The grant dialog offers the tick for this too, judged from the launch flags and the user file only.

## What this does not cover

- **A session that a person started**, and that a grant names, is not held: a rule written while its turn runs is read by that turn, and the next prompt is refused.
  Holding it would change how the person's own session reads its settings.
- **A held session in which a person answers "do not ask again" after a file was written:** `claude` saves the local file and takes what stands in it (measured).
- **Hooks turned off by managed settings**, and **other versions of `claude`** than the measured 2.1.358: not measured. `--bare` is judged by the client's help text. The hook ran under Git Bash on Windows;
  a machine without it was not measured.
- **A file written while `claude` starts** is what the session starts with. The first prompt checks the files again; a write taken back in between is not seen.
- **What stood before the grant.** It is the person's configuration, and the dialog does not show it.
- **Not read:** managed settings, settings of parent folders, and the commands, skills and agents below `.claude`, whose front matter can allow tools. Not measured.
- A prompt-injected agent inside a terminal of the app (0116): it can make a new grant itself.

## Consequences

- A change of a settings file ends what a grant can do in that folder until the person makes a new grant: also their own change, and the rule `claude` writes when
  they answer "do not ask again" in a controlled session.
- In a session that a grant started, a change of a settings file (also the person's own hand edit) takes effect only in a new session, also after a take over. The
  client's own "do not ask again" still works.
- A person whose user file or launch flags turn hooks off can spawn with a grant only with the tick.
- Where only a project or local file of a granted folder turns hooks off, the dialog does not offer the tick: a grant made in the web UI cannot spawn in that folder.
- The user file is one for all folders: a change of it refuses every spawn and prompt of every grant made before.

## Alternatives rejected

- **Count any `permissions.allow` rule as permissive.** It refuses the person's own folders, and the dialog offers the tick only when the user file is permissive.
- **A list of dangerous keys.** It misses the key of the next version, and a removed `deny` or `ask` rule.
- **Watching the files and pausing control,** or interrupting the turn on a change. Another moving part, and still behind a program that writes during a turn.
- **Starting a child without the project settings** (`--setting-sources user`). It drops the folder's own `deny` rules and hooks, and leaves the user file.

## Evidence

`packages/server/test/terminal/security-audit-b.int.test.ts` (TC-AUDSEC-30 to 34), `packages/engine/src/terminal-control/launch-settings.test.ts` (TC-AUDSEC-39).
Decisions 5 and 6: TC-AUDSEC-43 and 44 in `packages/engine/src/terminal-control/control-service.test.ts` and `packages/server/test/terminal/security-audit-b.int.test.ts`,
44 also in `packages/engine/src/terminal-control/launch-settings.test.ts`; the launch arguments from end to end in TC-CTL-69
(`packages/engine/test/control-plane.int.test.ts`); and the live probe `packages/engine/test/spikes/spike-b-prompt.live.test.ts` ([spike results](../design/spike-results.md)).
