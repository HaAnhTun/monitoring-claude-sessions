# 0118 Control audit and Pause

Status: Accepted (CAW, 2026-12-25, gate "script grants only"); decision 3 amended on 2026-12-25 (refused calls are counted, finding AUDSEC-F12). Owner: agent control. Implements decisions 2 and 8 of 0116. Keeps 0060 (the MCP server is read-only) and 0079
(monitoring stays read-only).

## Context

A grant lets a program type into a session (0116, 0117). The person who created it has to see afterwards what was done, stop all of it with one action, and not be left with a
switch that stays on unnoticed. The record must not become a second copy of the transcripts, and a program that only polls must not be able to push the interesting lines out of
it. The engine pieces decided here are in `packages/engine/src/terminal-control/`; no route or command uses them yet.

## Decision

1. **The switch** (`mode.ts`) is `off` at every start and nothing writes it to disk.

   | From     | To       | Cause                                                      | Effect                                                  |
   | -------- | -------- | ---------------------------------------------------------- | ------------------------------------------------------- |
   | `off`    | `on`     | a person in the app window                                 | only after the audit took the line                      |
   | `on`     | `off`    | a person                                                   | every grant is revoked                                  |
   | `on`     | `paused` | a person, or the control channel operation `control-pause` | every grant is revoked                                  |
   | `on`     | `paused` | an audit line could not be written                         | every grant is revoked; the view says `audit_failed`    |
   | `paused` | `on`     | a person resumes                                           | only after the audit took the line; no grant comes back |
   | `paused` | `off`    | a person                                                   | the pause is cleared                                    |
   | `on`     | `off`    | 8 hours without a live grant                               | the line says `idle`                                    |

   A change that gives power waits for its audit line; a change that takes power away does not. A later change wins over one that still waits.

2. **One file**, `audit/control.jsonl` in the instance folder, one JSON object per line in the shape of `ControlAuditLineSchema`: number, time, grant id and label, verb, session
   name, outcome code, and for a prompt its size and a fingerprint. No line can hold a prompt, a result, a note, a path, a cookie or a bearer: a value that has not the shape of its
   field is dropped before the line is checked against the strict schema. It is the only thing of the plane on disk: grants, budgets and notes are memory only.
3. **Counting.** `auth` (a wrong bearer), `whoami`, `ls`, `wait` and `result` change nothing: they are counted into one line per grant, verb and outcome per minute, with `count`.
   So is a refused call: a `spawn`, `prompt`, `interrupt`, `kill` or `note` that failed and did nothing. A call that started a process or wrote a byte to a terminal before it
   failed is its own line, and so is every other call. A counted line keeps the session, the size and the fingerprint only when all its calls share them.
4. **Chain and rotation.** Each line holds `prev`, the first 12 hex characters of the SHA-256 of the line before it, so a removed or changed middle line shows. The file rotates at
   1 MiB and six older files are kept beside the live one; the chain runs across them and across restarts. `caw term audit` checks it over every kept file, whatever
   `--last` says, and warns where a line is unreadable or does not follow the line before it (finding AUDSEC-F17). Half a line at the end of the live file is a write
   in progress and is left aside.
5. **Fail closed.** An append that fails is tried once more. A second failure pauses control, and control stays paused until a resume line can be written.
6. **Sign-in links.** Every access code that is made is a line (`access_code`, no code), also while control is `off`: it is the one trace of a link that the person did not ask
   for. The view counts them since the start.
7. **Session names are in the audit.** The runtime log never names a session or a folder. The audit does, on purpose: a session name holds the folder name, and a person must be
   able to tell which session a program typed into. Folder paths stay out.
8. **The fingerprint** of a prompt is HMAC-SHA-256 with a random key made at start and kept in memory, cut to 12 hex characters. Within one run the same prompt has the same
   fingerprint; a stolen file cannot confirm a guessed short prompt.

## What this does not cover

- **The file mode.** The file is created with mode 0600. That is a no-op on Windows, where the access list of the user profile applies.
- **A process of the same user** can edit, truncate or delete the files. The chain shows a removed or changed middle line; it does not show a cut at the end, the loss of whole
  old files or a chain that was written again from the start.
- **A crash** loses the counted lines of the last minute. A line that could not be written is lost; the pause is what is left of it.
- A prompt-injected agent inside a terminal of the app can turn the switch itself (0116): the audit then records what its grants did, and protects nothing.

## Alternatives rejected

- **A table in the monitor database.** The database holds what is read from transcripts and can be rebuilt from them; an audit cannot be rebuilt.
- **One line per read or per refused call.** A loop of `wait` calls, or of calls that are refused, would rotate the lines of the writes away.
- **Signed lines.** The key would be readable by the same user who can edit the file.
- **A hash of the name instead of the name.** A past line would no longer say which session it was.
- **Keep working when the audit cannot be written.** It would leave actions of programs without a record.

## Evidence

`packages/engine/src/terminal-control/`: `audit.test.ts` (counting, chain, restart, rotation, failed appends, a linked folder, the fingerprint), `control-service.test.ts` (which calls are counted), `mode.test.ts` (every transition,
the 8 hours, the failed audit), `view.test.ts` (no prompt or bearer in the audit, the view, the objects or a refusal).
