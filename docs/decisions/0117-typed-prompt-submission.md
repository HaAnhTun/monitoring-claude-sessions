# 0117 Typed prompt submission: what may be typed for a program, and when

Status: Accepted (CAW, 2026-12-25, gates "script grants only" and "spike B passed"). Owner: agent control. Implements decision 6 of 0116. Keeps 0084 (the terminal write
surface): no route writes to a terminal yet, and nothing outside the engine calls the new code until the control plane is wired.

## Context

The control plane types a prompt into a session for a program. A terminal takes bytes, so a text can hold keystrokes, the input box of `claude` has modes that start with a
character, and an Enter at a dialog answers it. Spike B ([spike results](../design/spike-results.md), `claude` 2.1.358) measured: a bracketed paste alone sends nothing and
a CR submits it; a pasted prompt that starts with `!` runs as a shell command with no permission question, also in `manual` mode; `/` runs a command of the client; at the
startup dialog that offers a new default mode the registry says `waiting` and the highlighted answer changes the user's settings; with no setting at all a launch is in
`auto` mode.

## Decision

1. **One encoder** (`engine/src/terminal-control/prompt-encoder.ts`, pure). It refuses, in this order: text that is not well formed Unicode; empty text; more than 16384
   UTF-8 bytes after CRLF and CR become LF; any C0 character but LF and TAB, DEL, C1, U+2028, U+2029 and every bidi control; a first visible character `/`, `!`, `#` or `&`,
   looked for behind blanks and invisible format characters; several lines when the text cannot be pasted; a backslash as the last character, in both delivery
   modes, because the CR after it adds a line and submits nothing (spike C measured the typed backslash; a pasted one was not measured and is treated alike). ESC is
   refused, so a text cannot end its own paste. The text is never altered.
2. **The profile is a reviewed constant** (`prompt-profile.ts`): the date and version of the spike row, bracketed paste, 300 ms before the CR, 1000 ms of settling, the
   refused characters. It is not configuration. With no verification date nothing is typed. A test compares it with the recorded row.
3. **One sequence** (`submit.ts`): take the input lease, read the registry, paste, wait, read the registry again, CR, release, then wait up to 8 s for the turn to start.
   Nothing is typed unless the registry says `idle`; no CR follows when it stops saying so; nothing is typed when a person typed in the last 8 s; a second prompt for the
   same terminal is refused until the first is settled. `prompt_stalled` is the one refusal after which text may stand in the input box: a lease that ran out before
   the paste (a slow first read of the registry) is `session_busy`, with nothing typed.
4. **Three hooks in `Session`.** The time of the last human write (a chunk that is only a report that the viewer's terminal sends by itself, such as focus in and out,
   device attributes, the cursor position or a colour, reaches the process and does not count); an input lease of at most 2000 ms behind which a person's input waits (65536 bytes, the rest of that
   lease is dropped and counted) and is then written in order; the paste mode read from the output from the first byte (`terminal/paste-mode.ts`). A writer whose lease ended
   writes nothing, so a late CR cannot submit what the person typed.
5. **Launch safety reads flags and settings.** `launchSafety(args)` (`terminal/command.ts`) names `--dangerously-skip-permissions`,
   `--allow-dangerously-skip-permissions`, `--settings`, `--allowedTools`, `--allowed-tools`, `--permission-prompt-tool` and a `--permission-mode` other than `default`,
   `manual`, `plan` or `dontAsk`. `readLaunchSettings` (`terminal-control/launch-settings.ts`) reads the user file and the two project files (read only: the static check of SEC-24, `tests/security/secrets-never-read.test.ts`, lists it as the one reader besides the hooks installer and refuses a write there) and reports the same judgement
   for `permissions.defaultMode`; a file it cannot read or parse counts as permissive. No precedence between files is guessed, and `bypassPermissions` in a project file
   counts although the measured version ignores it. The refusal
   `spawn_launch_unsafe` names each cause in its details, in fixed words (`settings.user`, `settings.project`, `settings.local`, `terminal.args` or `settings`, with the
   issue), never a path or a value of a file. The tick of the grant dialog still follows the flags and the user settings only: one tick covers every folder of a grant
   and also lifts the check of 0137, so a file of one project does not offer it.

## What this does not cover

- **A dirty input box.** The first-character rule reads the text that is typed, not what already stands in the box. A person who typed `!` or half a line more than 8 s ago
  and did not send it gets the prompt appended to it, and after `!` it runs as a command. CAW cannot see the box. The control service has to narrow this, for example by
  refusing when a person typed since the last turn ended.
- **A launch with nothing set.** The measured version starts in `auto` mode, which the spike calls permissive. The settings report says `bypassLike: false` for it and
  `modeSet: false`. Whether a spawn then needs the person's tick is a decision of the control service and the owner.
- **Other ways to act without a question:** `permissions.allow` rules, managed settings and settings of parent folders are not read.
- **The folder trust question** was not measured (the spike trusted its folder): what the registry says while it is open is unknown.
- **`@` mentions** inside a prompt were not measured. The encoder lets them through.
- **Another version of `claude`** can change every answer. The profile names the version it was measured with.
- A prompt-injected agent inside a terminal of the app (0116).

## Alternatives rejected

- **Stripping or escaping hostile characters.** The program would receive another text than the one the caller, the audit fingerprint and the person saw.
- **Neutralising a leading `!` with a space.** Measured to be plain text in this version, but it rests on one version's trimming; a refusal does not.
- **One write of paste and CR.** Measured to work, but then no second look at the registry stands between the text and the Enter.
- **Reading the screen to see the input box or a dialog.** It depends on the layout of one version.
- **A configurable profile.** A key that any process of the user can edit would open the refused characters.

## Evidence

- [Spike results](../design/spike-results.md), spike B and the probe `packages/engine/test/spikes/spike-b-prompt.live.test.ts`.
- `packages/engine/src/terminal-control/`: `prompt-encoder.test.ts`, `prompt-encoder.property.test.ts` (seeded, 2000 cases per property), `prompt-profile.test.ts`,
  `submit.test.ts`, `launch-settings.test.ts`, `timing.test.ts`; `packages/engine/src/terminal/`: `session.test.ts`, `paste-mode.test.ts`, `command.test.ts`.
