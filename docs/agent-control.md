# Agent control

A script, or a Claude session, can hand work to another session of the app: start one, type a prompt into it, wait, and read the answer. It does this with the
`term` commands, and only with a **grant** that a person created in the app window. Control is off at every start. The monitoring pages and the MCP server
have no part in it.

## What it protects against, and what it does not

| Who                                                                                             | Can it reach agent control or a terminal?                                                                                                          | What stops it                                                                                                   | Verdict                                                                                       |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| A web page on another origin                                                                    | no: a route of a grant refuses any `Origin` and `Sec-Fetch-Site`, needs an `Authorization` header, and there is no CORS                            | the grant guard, the `Host` check                                                                               | holds                                                                                         |
| DNS rebinding                                                                                   | no                                                                                                                                                 | the `Host` check on every request                                                                               | holds                                                                                         |
| Another user of the machine, or another host                                                    | loopback only; a route of a grant needs a 256-bit secret, a route of a person the session cookie                                                   | secret, cookie                                                                                                  | holds for control; the default access list of the control pipe on Windows is **not verified** |
| A browser extension with access to the page of the app                                          | yes in a tab of the default browser: it acts as the page, can read terminal output, use the routes of a person and read a secret while it is shown | the app window (`caw open --window`) runs in its own browser profile, without the extensions of the default one | holds for the app window; **open** for a tab                                                  |
| Another process that runs under your account                                                    | yes: it can read the control token, ask for a sign-in link and use it                                                                              | nothing                                                                                                         | accepted; every link made is recorded in the audit                                            |
| **A prompt-injected agent inside a terminal of the app**                                        | **yes**: it can ask for a sign-in link, sign in, switch control on, create grants and type into any session                                        | nothing                                                                                                         | **NOT stopped**                                                                               |
| A cooperating or runaway agent that holds a grant (a loop, too many sessions, the wrong target) | it uses the grant                                                                                                                                  | budgets, scope, readiness refusals, the pause while a person types, the audit, Pause, take over                 | holds                                                                                         |

**What this is.** It limits accidents, runaway loops and outside actors. It gives a visible switch, typed operations instead of raw keys, budgets and an audit.
**It does not protect a session from a prompt-injected agent that runs inside a terminal of the app.** Such an agent runs as you, with the files and the
control channel you have. The decision and its alternatives: [ADR 0116](decisions/0116-agent-control-through-human-approved-grants.md).

## Turn it on and create a grant

1. In the app window, open the chip "Agent control: Off" in the top bar. A drawer opens.
2. Switch on "Allow agent control". The switch is not a configuration key, an environment variable or a command line option, and no command turns it on. It goes
   back to off after 8 hours without a live grant, and at every start of the app it is off.
3. Press "Create script grant" and choose:

| Field                                              | Meaning                                                                                                                                                       | Start value         | Most          |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ------------- |
| Name of the grant                                  | letters, digits, spaces, dots, `-` and `_`                                                                                                                    |                     | 40 characters |
| May                                                | watch sessions, start sessions, type prompts, interrupt turns, end sessions, write notes                                                                      | watch sessions only |               |
| Folders                                            | where the grant may start a session (a folder below counts)                                                                                                   | none                | 16            |
| Running sessions                                   | live sessions the grant may also use; it can never end one of these                                                                                           | none                | 16            |
| Lasts                                              | 15 minutes, 1, 4, 8 or 24 hours                                                                                                                               | 4 hours             | 24 hours      |
| Sessions it may start                              | over the life of the grant                                                                                                                                    | 3                   | 6             |
| Sessions alive at once                             | of those                                                                                                                                                      | 3                   | 6             |
| Prompts                                            | over the life of the grant                                                                                                                                    | 50                  | 200           |
| Prompts per minute                                 |                                                                                                                                                               | 6                   | 12            |
| Let it start sessions that skip permission prompts | offered only when `terminal.args` or your user settings already make a new session start without them, or turn hooks off; project settings files do not count | off                 |               |

At most 8 grants live at once. The secret of the grant (`cawg_` and 43 characters) is **shown once**. Put it in the environment of the script as `CAW_GRANT`.
Never paste it into a prompt, a file or a chat. Grants live in memory: every one ends when the app stops, and nothing can widen one after it was created.

## The commands

All of them act on the app, never on a task (`mcs`, the old name of `caw`, works too). Output is the `mcs.cli/1` envelope with `--json` or when it is not a terminal.
None of them starts the app.

| Command                                                                                        | Does                                                                    | Needs `CAW_GRANT` |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------- |
| `caw term status`                                                                              | whether control is on and, with a grant, what it allows                 | no                |
| `caw term ls`                                                                                  | the sessions the grant may use, with whether each takes a prompt        | yes               |
| `caw term new [FOLDER] [--prompt TEXT\|- \| --prompt-file FILE] [--wait] [--timeout DURATION]` | start a session in a folder of the grant, with an optional first prompt | yes               |
| `caw term prompt NAME TEXT\|- [--key KEY] [--wait] [--timeout DURATION]`                       | type one prompt into a session that is ready                            | yes               |
| `caw term wait NAME [--until ready,blocked,ended] [--after TOKEN] [--timeout DURATION]`        | wait for a session                                                      | yes               |
| `caw term result NAME [--turn TOKEN\|last]`                                                    | the answer of one turn, read from the transcript                        | yes               |
| `caw term interrupt NAME`                                                                      | interrupt a running turn (writes one ESC)                               | yes               |
| `caw term kill NAME`                                                                           | end a session this grant started                                        | yes               |
| `caw term note TEXT --name NAME [--ttl DURATION]`                                              | a short note on the session row, shown as untrusted text                | yes               |
| `caw term audit [--last N]`                                                                    | the newest audit lines; works while the app is stopped                  | no                |
| `caw term pause`                                                                               | stop control at once; every grant is revoked and no session is ended    | no                |

Exit codes: 0 done (a wait: ready), 1 a failure, 2 a usage error, 4 the wait ran out of time, 5 the session ended, 20 it waits for a person, 23 another session
took its place, 24 its state cannot be told (or typed prompts are not enabled), 25 busy or a person is using it, 26 control is off or the grant is gone or the
session was taken back, 27 outside the grant or a budget is used up, 28 refused by a rule, 29 the prompt may or may not have arrived (read the session before
you send it again). `--timeout` is a deadline of at most 24 hours (30 minutes by default); 0 checks once. Details:
[ADR 0119](decisions/0119-caw-term-cli.md). The HTTP routes are in [api.md](api.md).

## What is typed, and when

The app writes a prompt, with the Enter that submits it, and for `term interrupt` one ESC. It writes no other key, no command, argument or environment value,
and never the answer to a dialog or a permission question. The ESC is sent only while a turn is observed as running (never at a dialog), not within 8 seconds of
a person typing, and at most once per 3 seconds per session. The rules for a prompt ([ADR 0117](decisions/0117-typed-prompt-submission.md)):

- Refused text: empty, more than 16384 bytes of UTF-8, any control character except line break and tab (an escape could end the paste early), bidirectional
  control characters, a first visible character `/`, `!`, `#` or `&` (`!` runs a shell command without asking), a backslash at the end, and several lines when
  the session does not take a paste.
- A prompt is typed only when the app observed the session as ready, the registry of the process says `idle`, nobody typed in it during the last 8 seconds,
  and, as far as the app can tell, nothing unsent stands in its input box. It cannot read the screen, so half a line that a person typed can still be merged.
- A start and every typed prompt are judged by how a new session would start in the folder of the session. A flag in `terminal.args`, a settings file that
  names a permission mode which acts without asking (`bypassPermissions`, `acceptEdits`, `auto`) or that cannot be read or understood, or **no mode named at
  all** (the measured client then starts in `auto`), refuses every start and every typed prompt with `spawn_launch_unsafe` (exit 28), also a prompt into a
  running session that you chose, unless the grant has the tick. The tick is labelled for starting sessions, and it covers prompts too: with no mode named
  anywhere, a grant without it cannot run `term prompt` at all.
- To start sessions and type prompts without the tick, set a mode that asks (`manual` or `plan`) in whichever settings file names the other one, the
  `.claude/settings.json` and `.claude/settings.local.json` of the folder included; repair a file that cannot be read; take a permissive flag out of
  `terminal.args`; when no file names a mode, name one in your user settings. Then create a new grant. The tick is offered only when `terminal.args` or your
  user settings already make new sessions start without prompts, or turn hooks off (see below): a setting in a project file alone never brings it up.
- **The refusal names what to change,** in fixed words and with no path and no value of a file: `settings.user`, `settings.project`
  (`.claude/settings.json` of the folder of the session) or `settings.local` (`.claude/settings.local.json`) with `permissive_mode`,
  `unreadable` or `invalid`; `terminal.args: permissive_flag`; `settings: no_mode`. For example
  `(settings.project: permissive_mode)`. Every cause is listed, and `term` adds a hint.

The measurements behind these rules were made with one version of `claude` ([ADR 0117](decisions/0117-typed-prompt-submission.md)); another version can change them.

## A settings change after a grant refuses the grant

When you create a grant, the app takes a fingerprint of your user `settings.json` and of `.claude/settings.json`, `.claude/settings.local.json` and
`.mcp.json` of each granted folder (and of the folder of each running session you chose). Before every start and every prompt the files are read again. A file
that appeared, changed or went away refuses with `spawn_launch_unsafe` and the detail `settings: changed_since_grant` (exit 28). A folder below a granted one
has no fingerprint of its own, so any settings file there counts as new.

- **Your own change counts too**, and so does the rule `claude` writes when you answer "do not ask again" in a controlled session.
- The user file is one for all folders: changing it refuses every start and prompt of every grant made before.
- **What to do:** create a new grant; it takes the files as they are then.
- A grant with the tick "sessions that skip permission prompts" is not checked.
- **A session that a grant starts** without the tick is also held to the settings it starts with: a `ConfigChange` hook makes `claude` refuse a settings file that
  changes while it runs. Where hooks are off (`disableAllHooks` in a user, project or local file, or `--bare` or `--safe-mode` in `terminal.args`) the hold would not
  work, so such a start is refused with `spawn_launch_unsafe` (exit 28). The details name every cause: `settings.user`, `settings.project` or `settings.local` with
  `hooks_disabled` (`unreadable` or `invalid` for a file that cannot be checked), and `terminal.args` with `bare_flag` or `safe_mode_flag`. For example
  `(settings.project: hooks_disabled)`. Hooks turned off in a file of one project do not bring up the tick.
- **Not covered:** a file written while a turn runs in a session that a person started (`claude` reads its settings again), what stood there before the grant, managed settings, settings of parent
  folders, and the commands, skills and agents below `.claude`.

The decision: [ADR 0137](decisions/0137-settings-written-after-a-grant.md).

## Stopping it

- **Take over** (the strip over a controlled terminal): the session leaves every grant, their waits on it end, and no further byte of a prompt under way is
  written. A note that a grant left on the row is removed, and a result
  that was being read is answered `taken_over`.
- **Revoke** (in the grant table) ends one grant.
- **Pause all** (in the drawer), or `caw term pause` from a plain shell, revokes every grant and ends every wait. No session is ended. Resume restores no
  grant. Control also pauses by itself when an audit line cannot be written.
- Switching control off revokes every grant too.

While control is not off, the drawer says when a sign-in link was last made ("A sign-in link was created at ..."), so that you notice one you did not ask for.

## The audit

`audit/control.jsonl` in the folder of the app, one line of metadata per request: number, time, grant id and name, verb, session name, outcome, and for a
prompt its size and a keyed fingerprint. No line holds a prompt, a result, a note, a path, a cookie or a secret. Read-only calls, and refused calls that did nothing, are counted per grant,
verb and outcome per minute; every other call is its own line. Each line carries the hash of the one before it, the file rotates at 1 MiB and six older files are kept
([ADR 0118](decisions/0118-control-audit-and-pause.md)). Read it with the "Activity" part of the drawer or `caw term audit`. Every sign-in link is recorded,
also while control is off.

## Notifications and the marker

- The system notification of the app is fixed text with a count. It never holds a session name, a label or a note
  ([ADR 0107](decisions/0107-attention-semantics-seen-model-and-fixed-text-notifications.md)).
- A session of the app has `CAW_ENV=1` and `CAW_TERMINAL=<name>` in its environment. This marker is **a hint, never an authorization**: any program can set
  or remove it ([ADR 0115](decisions/0115-child-environment-and-the-session-marker.md)). Where `CAW_TERMINAL` is set, the command line refuses `open --print`,
  `start --print`, `stop` and `restart` of the app, `config set`, `autostart enable` and `disable`, and `term pause` (exit 26). That stops an accident and
  leaves a deliberate way around visible; it is not a boundary, because `env -u CAW_TERMINAL` removes it.
- The result of `term result` is **data from another session**: it comes from a transcript, can carry instructions that nobody of yours wrote, and is labelled
  untrusted. It is never terminal output.

## Residual risks

- A process that runs under your account, a prompt-injected agent in a terminal included, can sign itself in and do what you can (the table above).
- What a person approves runs with that person's rights: a grant that may start sessions that skip permission prompts is as wide as your account.
- The secret is in the environment of the shell that holds it; a process of your account can read it.
- The 8 second guard and the unsent-input rule are estimates: half a typed line can still be joined with a prompt.
- What the registry says while the folder trust question of `claude` is open was not measured, and another version of `claude` can change what is measured.
- A session that a person started, and that a grant names, reads a settings file written while its turn runs; only the next prompt is refused.
- A loop of calls that succeed (a note set again and again, for one) fills the audit and can push older lines out of it (a grant is limited to 20 requests a second;
  Pause or Revoke ends it).
- A crash of the app drops the grants and leaves the started sessions running as ordinary sessions.

The findings of the security audit of this release: [security-audit.md](security-audit.md).
