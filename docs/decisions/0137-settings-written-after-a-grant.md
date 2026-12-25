# 0137 A child is held to the settings files that the person saw when they made the grant

Status: Accepted (CAW, 2026-12-25, security audit of the second release). Owner: agent control. Amends decision 5 of 0117; keeps 0116 (no setting and no operation widens a
grant) and the rest of 0117.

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

## What this does not cover

- **A file written while a turn runs.** `claude` reads its settings again while it runs; the check happens before a session starts and before a prompt is typed. A
  program that writes a rule right after its prompt was taken is not stopped.
- **What stood before the grant.** It is the person's configuration, and the dialog does not show it.
- **Not read:** managed settings, settings of parent folders, and the commands, skills and agents below `.claude`, whose front matter can allow tools. Not measured.
- A prompt-injected agent inside a terminal of the app (0116): it can make a new grant itself.

## Consequences

- A change of a settings file ends what a grant can do in that folder until the person makes a new grant: also their own change, and the rule `claude` writes when
  they answer "do not ask again" in a controlled session.
- The user file is one for all folders: a change of it refuses every spawn and prompt of every grant made before.

## Alternatives rejected

- **Count any `permissions.allow` rule as permissive.** It refuses the person's own folders, and the dialog offers the tick only when the user file is permissive.
- **A list of dangerous keys.** It misses the key of the next version, and a removed `deny` or `ask` rule.
- **Watching the files and pausing control.** Another moving part, and still behind a program that writes during a turn.

## Evidence

`packages/server/test/terminal/security-audit-b.int.test.ts` (TC-AUDSEC-30 to 34), `packages/engine/src/terminal-control/launch-settings.test.ts` (TC-AUDSEC-39).
