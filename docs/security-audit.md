# Security audit of the terminal surface, first release

Audit of 2026-12-25 (CAW-88). It covers the surface that can start, write to and end a `claude` process: the access code and the session cookie, the request checks,
the terminal socket and event stream, the terminal and folder routes, command resolution, the control channel, the hook handler and the browser side. The control
routes, typed operations and restore of the next stage are not part of it.

## Method

The auditor worked from the surface list, the code and ADRs 0083 to 0115, and probed a throw-away instance with real requests and bytes: `startTerminalHarness`
(the production app and engine host over a scripted pseudo terminal), real ConPTY suites with the fake `claude`, and short scripts for the named pipe and
`cmd.exe`. Temporary folders only, loopback only, ports 18000 to 18999. No real Claude home and no real `claude`.

Severity: **critical** (code execution or terminal control by someone who should have none), **high** (another program runs, another account harms the app or its
sessions), **medium** (a stated control can be gone around, without reaching code execution), **low** (limited disclosure or nuisance, or it needs a caller who
already has the access), **info**. Critical and high findings are fixed; the others are recorded with the reason for accepting them.

No critical finding. Two high findings, both fixed.

## Findings

| Id         | Severity | Finding                                                                                             | Status   |
| ---------- | -------- | --------------------------------------------------------------------------------------------------- | -------- |
| AUDSEC-F1  | high     | An upgrade request pipelined behind another request left the socket open for the life of the server | fixed    |
| AUDSEC-F2  | high     | The native window could run another program than the `claude` shim                                  | fixed    |
| AUDSEC-F3  | medium   | The event list and the monitor stream give tool summaries without the cookie                        | accepted |
| AUDSEC-F4  | medium   | `upgrade --user --restart` starts the app from an elevated shell without the refusal                | accepted |
| AUDSEC-F10 | medium   | A folder that is a link is not resolved, so the refusal of UNC paths reads the spelled path only    | accepted |
| AUDSEC-F5  | low      | The terminal event stream goes on after its credential has expired                                  | accepted |
| AUDSEC-F6  | low      | A page on another loopback port can hold all the event stream places of a signed-in browser         | accepted |
| AUDSEC-F7  | low      | The open configuration route shows `terminal.command` and `terminal.args`                           | accepted |
| AUDSEC-F8  | low      | A signed-in socket that floods pings and reads nothing makes the server buffer without a bound      | accepted |
| AUDSEC-F9  | info     | A click on an OSC 8 link goes through the dialog of xterm.js, not the link opener of the app        | accepted |

### AUDSEC-F1 (high, fixed): pipelined upgrade

- **Who:** any local program that can connect to the port, another account of the machine included. No credential. A browser does not send this.
- **Evidence:** `GET /api/health` and, in the same packet, a request with `Upgrade: websocket`. Node emits `upgrade` while the first answer is attached to the socket,
  `ServerResponse.assignSocket` threw `ERR_HTTP_SOCKET_ASSIGNED` out of the listener, and the socket, already without timeouts, was never destroyed. The app logged an
  uncaught error and went on; the socket stayed after the client left. After 136 such pairs the server answered no new connection, and it could not close gracefully.
  The way out was a restart, which ends every terminal.
- **Fix:** `server/src/terminal/upgrade.ts` destroys the socket when the hand-over to a response object fails.
- **Tests:** TC-AUDSEC-01 and 02 (`packages/server/test/terminal/security-audit.int.test.ts`), red before the fix.

### AUDSEC-F2 (high, fixed): a planted program in the native window

- **Who:** somebody who can create a file at the place where the path of the shim is cut, for example another account on a data drive whose root everybody can write.
  The person has to press "open in my terminal".
- **Preconditions:** `claude` is a `.cmd` shim, and either its folder holds a space and an `@`, or a space together with a configured argument that holds a space,
  or `=` or `,` without a space. A profile folder with a space and no such argument was not affected, and neither was the in-app terminal.
- **Evidence:** `cmd.exe` 10.0.26200, shim in `...\fake tools@x\`: `...\fake.cmd` ran instead of the shim.
- **Fix:** `engine/src/terminal/native-terminal.ts` puts `call` before the shim and refuses an unquoted path with a delimiter (ADR
  [0138](decisions/0138-native-shim-through-call.md)).
- **Tests:** TC-AUDSEC-20, 21 and 22 (`packages/engine/test/terminal/security-audit.pty.test.ts`), 20 and 21 red before the fix.
- **Residual:** the Windows Terminal window was not opened again; it receives the same elements after `--`.

### AUDSEC-F3 (medium, accepted): tool summaries without the cookie

- **Evidence:** on a user instance without a cookie `GET /api/v3/sessions/<id>/timeline` answers 401, while `GET /api/v3/events?session=<id>` answers 200 with the
  same rows, the 160 code point redacted summary of each tool input included (commands, file paths). `GET /api/v3/stream` is open too and its event and tool call
  frames are filled by the same queries. Transcript text, search and export stay closed.
- **Accepted because:** closing it changes the recorded list of reader routes (ADR 0084 decision 5) and needs a way for `events` and `wait`, which read the stream
  without a token. That is an owner decision, not an audit fix. Until then, on a machine with other accounts, treat session labels and tool summaries as readable by
  them.

### AUDSEC-F4 (medium, accepted): elevated start through upgrade

- **Evidence (code, not run from an elevated shell):** `engine/src/ops/instance-upgrade.ts` starts the app after a restart through the generic start, and the gate of
  ADR 0114 is in `ops/app.ts`. `upgrade --user --restart --yes` with an upgrade pending therefore starts an elevated app without `--allow-elevated`.
- **Accepted because:** ADR 0114 calls the refusal a guard rail that any program of the person can override, and the path needs a person in an elevated shell and a
  pending upgrade. Nothing shows afterwards that the running app is elevated: this path prints no warning, and the `app.elevated` check of `doctor` looks only at
  the shell that runs it (ADR 0114 decision 6). A follow-up should put the gate on this path.

### AUDSEC-F10 (medium, accepted): a folder link is not resolved

- **Evidence:** the refusal of UNC and device forms reads the spelled path, and the directory check that follows it follows links
  (`engine/src/terminal/folder.ts` says that the path is not resolved through links). A junction to a local folder is taken by add-folder and by terminal create,
  and the session starts in it as spelled (TC-AUDSEC-05; a directory symlink on POSIX). An existing directory symlink of Windows with a local target
  (`C:\Users\All Users`) passed both routes the same way. A junction whose reparse point names `\??\UNC\127.0.0.1\c$\...` was made: Windows did not follow
  it and both routes answered `400 folder_invalid`, while the same share path read directly exists. Not run: a directory symlink to a UNC target. Making a
  symlink needs administrator rights or Developer Mode, and the audit account got `EPERM`. From the code and the machine policy it is admitted: local-to-remote
  links are evaluated (`fsutil behavior query SymlinkEvaluation`), and `stat` follows them.
- **Effect:** choosing such a link would contact the other machine with the credentials of the person and start the session in a folder that machine controls.
  The folder list runs the same directory check on the added and the DA memory folders.
- **Accepted because:** the link has to be made by somebody who may make symlinks, and the person has to choose or have added that folder. Closing it needs every
  part of a path to be read as a link before anything follows it (`realpath` and `stat` already contact the server), in each of the folder checks. That is a new
  control with its own design, more than an audit fix.
- **To verify:** as an administrator, `mklink /D <link> \\127.0.0.1\<share>`, then add-folder and terminal create with `<link>`.

### AUDSEC-F5 (low, accepted): an event stream after expiry

- **Evidence:** a stream opened with a valid cookie, the clock moved 25 hours, a terminal ended: a new `sessions` frame arrived.
- **Accepted because:** expired credentials are removed, and their streams ended, at the next request with a cookie or the next tick of an open terminal socket. The
  stream holds the list of live sessions only and goes to the browser that signed in.

### AUDSEC-F6 (low, accepted): stream places

- **Evidence:** eight `GET /api/v3/terminal/events` with the cookie, `Sec-Fetch-Site: same-site`, `Sec-Fetch-Mode: no-cors` and no `Origin` answer 200; the ninth is
  `503 stream_limit`. A page of another loopback port can cause such requests and cannot read them.
- **Accepted because:** the page of the app then polls the state instead, and the page that does it has to be served from this machine.

### AUDSEC-F7 (low, accepted): configuration over the open route

- **Evidence:** `GET /api/v3/config` without a cookie holds the value of `terminal.args` and the path of `terminal.command`.
- **Accepted because:** the route shows the whole effective configuration by design. Do not put a secret into `terminal.args`.

### AUDSEC-F8 (low, accepted): ping flood

- **Evidence:** 52 MB of pings on a socket that does not read left 49 MB of answers in the memory of the server.
- **Accepted because:** it needs a valid cookie and the right `Origin`, and whoever has both can already run commands in the terminal. A dead peer is still ended by
  the liveness tick.

### AUDSEC-F9 (info, accepted): OSC 8 links

A link that a program prints as OSC 8 is opened by the built-in handler of xterm.js: a confirmation that shows the real address, `http` and `https` only, the opener
cleared. ADR 0097 describes the handler of printed addresses only. The confirmation is what protects against a label that hides its target.

## Probes and results

"Existing" names the tests that already send the probe. They ran green in this audit, the browser spec TC-SEC-44 excepted: it was read, not run.

| Area | Probes                                                                                                                                                         | Result                                                                                                                                                                                                                                                                                                                                                      |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Access code: wrong repeatedly, reuse, place in URL, Referer, logs, format, constant-time compare                                                               | Holds. 32 random bytes, one use, 120 s, limiter, fragment only. Existing TC-SEC-01, 04, 08, 41. Compares use `timingSafeEqual` (see below)                                                                                                                                                                                                                  |
| 2    | Cookie: flags, failure, Lock terminals, idle and absolute lifetime                                                                                             | Holds, but F5. `HttpOnly`, `SameSite=Strict`, no `__Host-` prefix and no `Secure` by ADR 0085. TC-SEC-02, 05, 06, 07                                                                                                                                                                                                                                        |
| 3    | Host: foreign, port variants, `[::1]`, trailing dot, user info, HTTP/1.0, `X-Forwarded-Host`, absolute form                                                    | Holds. TC-AUDSEC-03; existing TC-SEC-11, 19                                                                                                                                                                                                                                                                                                                 |
| 4    | Origin and fetch metadata: none, `null`, other port or scheme, foreign upgrade, state change by GET                                                            | Holds for writes and the socket; F6 for stream places. TC-SEC-12 to 15, 18                                                                                                                                                                                                                                                                                  |
| 5    | WebSocket: cookie, other instance, size limits, text versus binary, resize bounds and flood, many clients, slow reader, after kill, protocol                   | F1 (handshake), F8 (ping flood). Else holds: gateway and `sec-stack-*` suites, TC-AUDSEC-04, TC-SEC-03, 27, 53. A resize message in a binary frame is input and resizes nothing, input in a text frame closes 1008 (TC-AUDSEC-06, TC-SEC-25, 26). 5001 resize frames reached the process as fewer than 100 resizes, the socket stayed usable (TC-AUDSEC-07) |
| 6    | Terminal REST: names, body over 4 KiB, content type, duplicate keys, `__proto__`, arrays, extra fields                                                         | Holds. TC-SEC-20, 22, 23. Of a duplicate key the last value is checked and used; one parser reads the body, so nothing acts on the other (TC-AUDSEC-08)                                                                                                                                                                                                     |
| 7    | Folders: UNC, device, relative, `..`, trailing dot and space, junction and symlink, 8.3, long, DA paths, `folders.json`, picker                                | F10 (links). Else holds: UNC and device forms refused as spelled, `/mnt/d/..` stays on the drive. TC-SEC-21. A trailing dot or short name is kept as spelled. Junction and symlink to a local folder: admitted (TC-AUDSEC-05); junction to a UNC target: refused; symlink to a UNC target: not run                                                          |
| 8    | Command and environment: `terminal.command` and `args` with metacharacters, shim, no command, argument or environment from a request, strip, marker, elevation | F2 (native window), F4. In-app route holds: TC-PTY-06, TC-SEC-30, TC-AUDSEC-22. No request carries a command, arguments or an environment: the body schemas of the terminal and folder write routes are strict (a path, a session id and a flag, or nothing), and a resize with an extra key closes 1008 (TC-SEC-22, 23, 25). No code reads `CAW_TERMINAL`  |
| 9    | Control channel: token, oversize, concurrent, minting only there, pipe rights, `open --print` inside a terminal, token path in a child environment             | See below. Control channel suite; DACL and low integrity probed; a second account not tried. No variable that the app sets holds the token or its path (see below)                                                                                                                                                                                          |
| 10   | Hook: foreign-caller markers, a marker with a Claude event name                                                                                                | Holds: a Claude event is never dropped (`cli/src/hook/foreign-callers.test.ts`). A caller that runs the hook is the person                                                                                                                                                                                                                                  |
| 11   | `caw.event/1` lines, open stream, stream limits, polling fallback                                                                                              | Lines hold ids, states and times. The open stream holds more: F3                                                                                                                                                                                                                                                                                            |
| 12   | Browser: CSP nonce, Permissions-Policy, `frame-ancestors`, hostile OSC and links, notification text                                                            | Holds: `app.test.ts`, `static.int.test.ts`, TC-SEC-44; text comes from the catalogue. F9                                                                                                                                                                                                                                                                    |
| 13   | Canaries in the output of the security suites                                                                                                                  | None of the testkit canaries, no login link, cookie, Bearer value or `Set-Cookie` in the output. TC-SEC-40, 41                                                                                                                                                                                                                                              |
| 14   | Supply chain since the start of the terminal work                                                                                                              | New: `@lydell/node-pty` (ADR 0080), `ws` (0081), `@types/ws`, `@xterm/*` (0097, 0135); exact pins, npm registry, no new install script                                                                                                                                                                                                                      |

### Constant-time compare

Read from the code. Every compare of a presented secret with the stored one uses `timingSafeEqual`: the access code against every outstanding ticket with no early
exit, the session cookie and the Bearer value of the control token on SHA-256 hashes (`engine/src/runtime/access-service.ts`, and `server/src/boot.ts` for the token
of the running boot), and the token on the control channel on its bytes after a length check, which shows only the fixed length (`server/src/control-channel.ts`).
`engine/src/runtime/access-service.test.ts` counts the compares for the tickets and the Bearer value.

### The token and the environment of a child

Read from the code, not probed in a running session. No code writes the control token, an access code or a cookie, or the path of the token file, into an
environment variable: the server gets the environment of the command that starts it, and a session gets that environment through `engine/src/terminal/env.ts`, which
adds only terminal settings and the session markers. `MCS_HOME` is not stripped, so a session inherits it when it is set, and the token file lies below that folder
(see the accepted residual risks).

### Control channel on Windows

The pipe was created with the call the server uses and its access list read: `Everyone` and the anonymous account may read and synchronize; `SYSTEM`,
`Administrators` and the owner have full control. A process of low integrity of the same account got `EPERM` on connect. It can still read files of the account,
`run/control.token` among them, but cannot send it over the pipe.

Not tried (one account on the audit machine). To verify with a second account B while the app of account A runs:

1. As B, connect to `\\.\pipe\mcs-<instance id>` and write a line. Expected: refused for writing.
2. As B, read `run\control.token` of A. Expected: access denied.
3. Stop the app of A; as B, create a pipe of the same name; as A, run `caw stop` and `caw open`. Record whether anything A sends to it holds the token.

## Accepted residual risks

- **A program inside a terminal of the app can sign itself in.** It runs as the person, so `caw open --print` gives it a code, and the exchange gives it a session that
  can start and write to terminals. A prompt-injected agent is such a program. Nothing in the app claims to isolate it; `CAW_TERMINAL` is a hint, not an
  authorization.
- The control token is the root of trust: whoever reads it is the person (ADR 0084, 0093). Every program of the person, one inside a terminal included, can read
  `run/control.token`. A session inherits `MCS_HOME` when it is set; removing it would not hide the file (the command line of the server names the instance folder) and
  would send a `caw` command in the session to another home.
- The browser sends the cookie to every server on `127.0.0.1` (ADR 0085).
- The login link is on the command line and in the history of the browser for its 120 seconds (ADR 0094).
- The elevation refusal is a guard rail (ADR 0114).

## Not in the code as the audit plan expected

- There are no `CLAUDE_CMD` or `CLAUDE_ARGS` variables: the values are `terminal.command` and `terminal.args`.
- The open stream route carries session labels and tool summaries (F3), not ids and states only.
- ADR 0084 refers to a security page under `docs/` that does not exist yet.

# Security audit of restore and agent control, second release

Audit of 2026-12-25 (CAW-105). It covers what the first audit left out: the restore list (ADR 0113), the grant routes and the routes of a person for agent control, the
typed operations of a grant, the audit of control and the untrusted text that comes back (ADRs 0116 to 0119). It adds to the report above; the finding numbers go on.
What a person is told about these features: [agent-control.md](agent-control.md) (the adversary table and the residual risks) and
[session-restore.md](session-restore.md) (what the restore file holds).

## Method

The auditor worked from the probe list, the code and ADRs 0113 and 0116 to 0119, over a throw-away instance: the control stack of the tests (the production app and
guards over the real control plane, a scripted pseudo terminal), a real instance with the real user services for restore, and real ConPTY with the fake `claude` for
bytes. Temporary folders only, loopback only, ports 18000 to 18999. No real Claude home and no real `claude`. Severity as above. The stop rule of the audit: critical
and high findings are fixed, the others are recorded with the reason for accepting them.

No critical finding. One high finding, fixed.

The control plane limits accidents, runaway loops and outside actors. It does not protect a session from a prompt-injected agent that runs inside a terminal of the
app (ADR 0116); no probe below claims otherwise, and TC-SEC-88 pins it.

## Findings

| Id         | Severity | Finding                                                                                             | Status   |
| ---------- | -------- | --------------------------------------------------------------------------------------------------- | -------- |
| AUDSEC-F11 | high     | A settings file written after a grant let a new or a running child act without a question           | fixed    |
| AUDSEC-F12 | medium   | Every refused call of a grant is a line of its own, so a loop can push older lines out of the audit | fixed    |
| AUDSEC-F13 | medium   | A settings file written while a turn runs is not checked                                            | fixed    |
| AUDSEC-F14 | low      | One change of a grant can happen before an audit that cannot be written pauses control              | accepted |
| AUDSEC-F15 | low      | A note stays on a session that a person took back                                                   | fixed    |
| AUDSEC-F16 | info     | Whether control is on is answered before the bearer is looked at                                    | accepted |
| AUDSEC-F17 | info     | Nothing in the program checks the chain of the audit                                                | fixed    |
| AUDSEC-F18 | info     | A link at the place of the restore file is read through                                             | accepted |

### AUDSEC-F11 (high, fixed): settings written after a grant

- **Who:** a program that holds a grant, or a session it drives, that may write in a granted folder.
- **Evidence:** the judgement of a launch read the default permission mode only. A `permissions.allow` rule in `.claude/settings.local.json`, which spike B had measured
  to run any command without a question, a hook, a plugin, an environment value, a helper command or a project MCP server passed it: the spawn and the next prompt
  were accepted.
- **Fix:** the settings files of a grant's folders are fingerprinted when the person makes the grant; a file that appeared, changed or went away refuses the spawn and
  the prompt with `spawn_launch_unsafe` (`settings: changed_since_grant`), unless the person ticked the grant for it. ADR
  [0137](decisions/0137-settings-written-after-a-grant.md).
- **Tests:** TC-AUDSEC-30 to 34 (`packages/server/test/terminal/security-audit-b.int.test.ts`), red before the fix; TC-AUDSEC-39.
- **Residual:** what F13 leaves, and what stood before the grant.

### AUDSEC-F12 (medium, fixed): refused calls and the rotation

- **Evidence:** read-only calls were counted per grant and minute, but a refused `kill`, `prompt` or `interrupt` was a line each. The request budget allows 20
  calls a second for one grant, and seven files of 1 MiB hold some tens of thousands of lines, so a loop of one grant replaced the history in under an hour.
- **Fix:** a call that failed and did nothing is counted like a read: one line per grant, verb and outcome per minute, with its count. A call that started a process or
  wrote to a terminal before it failed stays a line of its own. ADR [0118](decisions/0118-control-audit-and-pause.md), decision 3.
- **Tests:** TC-AUDSEC-35 (`packages/server/test/terminal/security-audit-b.int.test.ts`), and the tests of `audit.ts` and `control-service.ts`, red before the fix.
- **Residual:** a call that succeeds is still a line each, also one that changes little or nothing (a `note` set again and again, an `interrupt` of an idle session, a
  `prompt` repeated with the same key), so a loop of those still fills the rotation. So can a `spawn` whose process started and then failed: its line is its own, and it
  gives its `children` budget back. A counted line appears up to a minute after its calls.

### AUDSEC-F13 (medium, fixed): a settings file written during a turn

- **Evidence (measured, `claude` 2.1.358; the probe is named in ADR 0137, Evidence):** the check runs before a session starts and before a prompt is typed, and the
  client reads its settings again while it runs. An allow rule written to any of the three files during a turn let the command of that turn run without a question;
  a hook written during a turn ran.
- **Fix:** a child of a grant without the tick is started with a `ConfigChange` hook that refuses every change of a settings file while it runs; the spawn is refused
  where hooks are off. ADR [0137](decisions/0137-settings-written-after-a-grant.md), decisions 5 and 6.
- **Tests:** TC-AUDSEC-43 and 44 (`packages/engine/src/terminal-control/control-service.test.ts`,
  `packages/server/test/terminal/security-audit-b.int.test.ts`; 44 also `packages/engine/src/terminal-control/launch-settings.test.ts`), red before the fix; the
  launch arguments from end to end in TC-CTL-69 (`packages/engine/test/control-plane.int.test.ts`); the live probe of spike B with the real client.
- **Residual (accepted):** a session that a person started and a grant names is not held, so a rule written during its turn is read; only the next prompt is refused.
  A person who answers "do not ask again" in a held session after a file was written takes that file with the answer. Hooks turned off by managed settings and other
  client versions are not measured.
- **Limit of the dialog:** it offers the tick when the launch flags or the user file turn hooks off. Where only a project or local file of a granted folder does, a
  grant made in the web UI cannot spawn there (the spawn is refused; nothing is opened by it).

### AUDSEC-F14 (low, accepted): an effect before its line

- **Evidence:** the line of an operation is written after its effect (ADR 0118). With an audit folder that cannot be written, the first operation takes effect, its
  line fails and control pauses; read-only calls go on until their counted line is due, at most a minute (TC-SEC-85 holds the pause).
- **Accepted because:** switching control on and making a grant wait for their line, so a folder that was never writable gives no power.

### AUDSEC-F15 (low, fixed): a note after a take over

- **Evidence:** `takeOver` excluded the session from the grant and ended its waits; the note of the grant stayed on the row until it expired, at most four hours, and
  another grant that named the session read it. A `result` under way, at most 3 s, still answered.
- **Fix:** a take over removes the note of the session, and a `result` that was being read is answered `taken_over`.
- **Tests:** TC-AUDSEC-45 (`packages/engine/src/terminal-control/control-service.test.ts`), red before the fix.

### AUDSEC-F17 (info, fixed): the chain of the audit

- **Evidence:** each line carries the hash of the one before it; no command compared them (`brokenChainLines` was used by tests only).
- **Fix:** `caw term audit` checks the chain over every kept file, whatever `--last` says, and warns with the number of broken lines and the place of the first
  one. ADR [0118](decisions/0118-control-audit-and-pause.md), decision 4.
- **Tests:** TC-AUDSEC-46 (`packages/engine/src/terminal-control/audit.test.ts`, `packages/cli/src/commands/term.test.ts`), red before the fix.
- **Residual:** the chain has no key. It shows a removed or changed middle line, not a cut at either end, the loss of whole old files or a log written again by a
  program of the same user. The check is of the command line only; the "Activity" list of the page does not show it. Its exit code stays 0.

### AUDSEC-F16 and F18 (info, accepted)

- **F16.** A request to a route of an agent with no bearer is `403 control_disabled` while the switch is off and `401 grant_required` while it is on. A local process
  learns the switch; the order is chosen so that no bearer is judged while control is off.
- **F18.** The restore file is read through a link; a write replaces the link and leaves its target (TC-AUDSEC-37). A file that is not a list is copied once to
  `.bad`, through the link too. Only a process of the same user can plant it, and it can read the target itself.

## Probes and results

| Area | Probes                                                                                                                                                        | Result                                                                                                                                                                                                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 13   | Canaries: prompt, note, answer, bearer in logs, errors, the audit file, the database, test output                                                             | Holds. TC-SEC-91 (HTTP and engine), TC-SEC-83; no bearer, login link or cookie in the output of the control, restore and pty runs of this audit                                                       |
| 14   | Supply chain since the restore work began                                                                                                                     | No new dependency and no change of the lock file; a new export of the engine package and a test script                                                                                                |
| 15   | Grant routes: bearer only on `/api/v3/control/*`, cookie and control token refused, any `Origin` or `Sec-Fetch-Site`, foreign Host, off at start, no widening | Holds. TC-SEC-70 to 74, 92; F16                                                                                                                                                                       |
| 16   | Budgets and scope; encoder: ESC, C0, C1, bidi, leading `/ ! # &`, an end marker inside a prompt, over 16 KiB; interrupt; take over; pause                     | Holds. TC-SEC-77 to 80, 84, 87, 95, 99, TC-PTY-70 to 73; 16 384 bytes arrive as one paste and one turn over real ConPTY, one byte more and the 8-bit end marker reach nothing (TC-AUDSEC-41, 42). F15 |
| 16   | `launchSafety` with settings written by a parent before the spawn and between two prompts                                                                     | F11 and F13, fixed. TC-SEC-97                                                                                                                                                                         |
| 17   | Audit: folder that cannot be written, counting of read-only verbs, a removed line, `access_code` while off                                                    | Holds, but F12, F14, F17. TC-SEC-85, 86                                                                                                                                                               |
| 18   | Results and notes: labelled, escaped, bounded, never logged                                                                                                   | Holds. TC-SEC-82, 91; `caw term` prints every byte through the terminal module (ADR 0119)                                                                                                             |
| 18   | Restore: planted UNC, device, relative and huge paths, extra fields, a link at the file path, a `.bad` copy, a newer `schema_version`                         | Holds. TC-AUDSEC-36 to 38, the store tests; F18. A planted path is for display only: a resume takes its folder from the database (ADR 0113)                                                           |
| 18   | The two restore routes: cookie only, no path or label in a request, no prompt or secret in the file or an answer                                              | Holds. `packages/server/test/terminal/restore.int.test.ts`                                                                                                                                            |
