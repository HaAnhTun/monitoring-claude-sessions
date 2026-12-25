# Spike results (CAW)

What had to be measured on a real machine before the features that depend on it are built. A row is `pending` until the owner or
the lead has recorded a result: `pending` means unverified, and each dependant states the safe default it takes then. The owner or
the lead keeps the status column. A `pending` row with a date and evidence was measured and waits for that confirmation. Spike F
(the order and exit codes of a real reboot) is a manual step of the restore feature; spike E is not run (the command palette is
deferred).

| Spike | Question | Status | Date | Who | Evidence |
|---|---|---|---|---|---|
| A | Does `Notification` work on `http://127.0.0.1` in Chrome and in an Edge `--app` window, and in a hidden window and with Focus Assist on? | pending | | | not measured: needs a person at the screen (steps below) |
| B | Can a program type a prompt into the real `claude` on ConPTY: bracketed paste and CR, readiness without hooks, leading characters, settings that skip the question? | pass | 2026-12-24 | measured by an agent run of CAW-77, confirmed by the lead | `claude` 2.1.358: paste alone sends nothing, CR submits; ready about 1 s after the spawn; `!` runs a command without asking; details below |
| C | Which bytes add a line in the input box without sending it? | pending | 2026-12-24 | measured by an agent run of CAW-77; the owner or the lead has to confirm | `claude` 2.1.358: `ESC CR`, `LF` and backslash then CR each add a line; a plain CR submits |
| D | What does the registry say at a permission dialog and during the approved tool, and what does `background_tasks` count at Stop? | pending | 2026-12-24 | measured by an agent run of CAW-77; the owner or the lead has to confirm | `claude` 2.1.358: `waiting` at the dialog, `busy` with a new stamp during the tool; background shells and agents are both counted |
| G | Does `whoami /groups` tell an elevated shell from a normal one in the shells the owner uses? | pending | | | not measured: the owner's shells (steps below) |

## How B, C and D were measured

The installed `claude` (2.1.358) ran on Windows on ConPTY, started by the terminal service of the product in a throw-away folder
with an empty throw-away `CLAUDE_CONFIG_DIR`. The Messages API was a **local stand-in** on loopback: no account, no billed token,
no outbound traffic (a proxy refused everything else), and the stand-in saw exactly what a model would have received. The input
box, the dialogs, the settings, the registry and the hooks are the client's own. **Not measured:** anything that depends on the real
service or on a claude.ai login (what `auto` mode decides, what `&` does for a logged-in account).

Run them again (the files are in `runtime/packages/engine/test/spikes/`; no vitest project includes them, so CI never does):

```bash
CAW_REAL_CLAUDE=1 CLAUDE_CONFIG_DIR=<empty temp folder> ANTHROPIC_BASE_URL=http://127.0.0.1:18431 \
  npx vitest run --config <config> --max-workers=1 packages/engine/test/spikes
```

The header of `spike-b-prompt.live.test.ts` shows the small config. A new `claude` version can change every answer below.

## Spike B: a typed prompt

Submitting (a launch without extra arguments):

- The client asks the terminal for bracketed paste, and its registry entry says `idle` about one second after the spawn. A prompt
  typed at the first `idle`, with no hook installed and no wait for the screen, was submitted.
- A paste alone sends nothing. A CR after it submits (the request arrived about 0.1 s later), also when paste and CR are one write.
  Two pasted lines stay one prompt. The registry goes `busy` and back to `idle`.

The first character of a pasted prompt:

| Starts with | What happens |
|---|---|
| `/` | a command of the client, nothing reaches the model (`/clear` gives a new session id; an unknown name is only refused) |
| `!` | **shell mode: the rest runs as a command, with no permission question, also in `manual` mode**; the output then reaches the model |
| blanks, then `!` | plain text: sent to the model, nothing runs |
| `#` | plain text in this version: sent as typed, no memory file written |
| `&` | plain text here: sent as typed (not measured with a claude.ai login) |

Which mode a launch starts in, and which settings let a tool run without a question (every row: the settings of the folder
`.claude/settings.json`, of `.claude/settings.local.json` and of the user, in a trusted folder):

| Setting | Observed |
|---|---|
| nothing | the launch is in **`auto` mode** |
| `permissions.defaultMode: "bypassPermissions"` | project and local files: ignored, the launch is in `manual`. User file: a warning screen first; with `skipDangerousModePermissionPrompt: true` it starts in bypass and **runs a command without asking** |
| `permissions.defaultMode: "acceptEdits"` | all three files: **writes a file in the folder without asking**; a command is still asked about |
| `permissions.defaultMode: "auto"` | all three files: `auto` mode. Its safety check runs on the service, so with the stand-in every command was asked about; the client's own text says `auto` handles permission questions itself. Treat it as permissive |
| `permissions.defaultMode: "dontAsk"` | all three files: the command is refused without a question |
| `permissions.defaultMode: "manual"` or `"plan"` | all three files: asked |
| `permissions.allow: ["Bash"]` | in `auto` mode the blanket rule is set aside (asked); with `defaultMode: "manual"` **the command runs without asking**, from all three files |
| `permissions.allow: ["Bash(<command>:*)"]` | **runs without asking** in `auto` mode, from all three files |

Also seen, and important for anything that types for a person: when the user settings name a default mode other than `auto`, the
client may ask at startup whether to make `auto` the default. The registry then says `waiting` (`dialog open`), the highlighted
answer is yes, so **a blind CR would change the user's settings**. Type only when the registry says `idle`.

### A settings file written while a turn runs (CAW-214, 2026-12-25)

Each row: the file was written when the request of a turn was with the model, and the tool call came 5 s later, in `manual` mode. "Held" is a launch with
`--settings` and a `ConfigChange` hook that exits 2 (`HELD_SETTINGS`), given inline through the `.cmd` shim.

| Written during the turn | Plain launch | Held launch |
|---|---|---|
| an allow rule, in a new local, project or user file, or in a local file that stood | **runs without asking** | asked |
| a `PreToolUse` hook, in a new or a changed local file | **the hook runs** | does not run |
| `disableAllHooks: true` with an allow rule | not run | asked |
| an allow rule, then a sub-agent that runs the command | not run | asked |

What the hold does not cover, and what it leaves working:

| Case | Observed in a held launch |
|---|---|
| `disableAllHooks: true` already in the user, project or local file at the launch | **no hold: the rule written during the turn is applied** |
| the launch flag `--safe-mode` | **no hold** (`--bare` was not run: its help says that it skips hooks) |
| the person answers "do not ask again" (no file written) | works: the same command is not asked again |
| the call of the turn is refused after a rule was written | the rule stays out: the next turn asks |
| the person answers "do not ask again" after a rule was written | **the client saves the local file and takes the written rule with it** |

## Spike C: Shift+Enter

Typed (not pasted) input, each word and each candidate sequence written as its own unbracketed chunk: after `ESC CR`, after `LF`
and after backslash then CR nothing was sent, and the next Enter submitted two lines. A plain CR submitted at once. CAW sends `ESC CR` (ADR 0110): that default holds for 2.1.358. What the
browser sends for the key is covered by the terminal tests, not by this spike.

## Spike D: the registry and the hooks

In `manual` mode, with hooks in the settings of the throw-away folder:

- At a permission dialog the entry says `waiting`, `waitingFor` is `permission prompt`, and its stamp is from just before the
  `PermissionRequest` hook. The `Notification` hook (`permission_prompt`) came about 6 s later.
- After the approval the entry says `busy` while the long tool runs, with a new stamp (a few milliseconds after the key). So a
  `busy` stamp later than the request does show that the dialog was answered.
- At Stop, `background_tasks` holds every task that still runs: a background shell such as a dev server (`type: "shell"`) and a
  background agent (`type: "subagent"`), each with `status: "running"`. The hook script of the product stores the length of that
  list, so **a finished turn with a dev server counts one background task**.
- After a turn that leaves a background shell running, the registry `status` is **`shell`**, a word the product does not know.
  The two readers of `engine/src/external/registry.ts` then differ. The loose one (`listRegistryEntries`, used by the link and the
  resume check) keeps the entry and sees no status. The strict event reader (`createRegistryReader`, used by the monitor's ingest)
  drops the whole entry and counts a read failure, so **the monitor gets no registry event at all** for that session while the
  status is `shell`. After a background agent the status is `idle`.

## Manual steps

### A: notifications (Chrome, then an Edge `--app` window)

1. Start CAW (`caw start`, `caw open`) and use the page it serves on `http://127.0.0.1:<port>`; do the steps once in a Chrome tab
   and once in the app window that `caw open` opens with Edge (`--app`).
2. In the developer console of the page run `await Notification.requestPermission()`; note `granted`, `denied` or `default`.
3. Run `setTimeout(() => new Notification('CAW probe'), 5000)` and, within the five seconds, cover the window completely. Note
   whether the toast appears, and how late.
4. Repeat step 3 with the window minimised for more than five minutes (use `310000` as the delay): a throttled or frozen window
   shows it late or never.
5. Repeat step 3 with Focus Assist (Do not disturb) on: note whether it is only kept in the notification centre.
6. Record `pass` only if the toast appears in both browsers with the window hidden; otherwise record `fail` and what failed.

### G: the integrity level of each shell

1. In every shell you start CAW from (PowerShell, Command Prompt, Windows Terminal, the editor's terminal, Git Bash), and once in
   one started as Administrator, run `whoami /groups`. In Git Bash run `cmd //c "whoami /groups"` (its own `whoami` is another
   program).
2. Note only the SID of the `Mandatory Label` line: `S-1-16-8192` is Medium (a normal shell), `S-1-16-12288` is High (elevated).
   Record nothing else of the output: it names your account and groups.
3. `pass`: every normal shell shows Medium and the Administrator one High. `fail`: a shell you use normally shows High, or the
   command does not run.
