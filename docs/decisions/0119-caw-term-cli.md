# 0119 The `term` command line of agent control

Status: Accepted (CAW, 2026-12-25, gate "script grants only"). Owner: agent control. The program side of 0116, over the rules of 0117 and 0118. Keeps 0060 (the MCP server
is read-only) and 0079 (monitoring stays read-only). Amends decision 3 of 0115: the command line reads `CAW_TERMINAL` for the guard of decision 8 only; the server never does.

## Context

A grant (0116) is only useful to a program that can use it. The program is a script or an agent in a shell, so the client is the command line of the app (`mcs`, alias `caw`).
It must add no second rule about what may be typed, keep the bearer of the grant out of every output, and say in an exit code how an operation ended.

## Decision

1. **Eleven commands**, all of the app only (no `--task`): `term status`, `ls`, `new`, `prompt`, `wait`, `result`, `interrupt`, `kill`, `note`, `audit`, `pause`. Their option
   tables are in `cli/src/commands/term.ts` and `term-work.ts`, the operations in `engine/src/ops/term.ts` and `term-work.ts`, the HTTP client in
   `engine/src/terminal-control/client.ts`. Every check of scope, budget, readiness and text is the app's; the command line repeats none of them.
2. **One credential: `CAW_GRANT`**, the bearer of a script grant that a person created in the app window. There is no session flow and no consent request, and `term` does not
   read `CAW_TERMINAL`; so `term note` needs `--name`. The bearer goes to `127.0.0.1` only, with no `Origin` and no cookie. It is in no `--json` field, no error and no log, and
   an answer of the app that repeats it has it replaced before it is read.
3. **Without a grant**: `status` (the switch, over the control channel), `pause` (the control channel; it only lowers power, so it works from any shell with no browser) and
   `audit` (reads `audit/control.jsonl` of 0118, also while the app is stopped). No `term` command starts the app.
4. **Exit codes.** A wait or a prompt that ends is data and no error.

   | Exit | Meaning                                                              |
   | ---- | -------------------------------------------------------------------- |
   | 0    | done; a wait: ready                                                  |
   | 1, 2 | a failure (the app is not running, it failed); a usage error         |
   | 4    | the wait ran out of time (as `wait`, 0108)                           |
   | 5    | the session ended                                                    |
   | 20   | it waits for a person                                                |
   | 23   | another session took its place (`/clear`, `/resume`)                 |
   | 24   | the monitor cannot tell its state, or typed prompts are not enabled  |
   | 25   | busy, or a person is using it                                        |
   | 26   | control is off, the grant is gone or the session was taken back      |
   | 27   | outside the grant, or a budget is used up                            |
   | 28   | refused by a rule (the text of the prompt, the folder, the launch)   |
   | 29   | it may or may not have been delivered: read the session before again |

   A request that types (a prompt, a spawn with a prompt) and gets no answer that can be read is 29, never 1. `term new` whose prompt was not typed exits by the state of the
   session (20, 24, 25 or 5) and says that the session stays.

   **A `--wait` that fails after the delivery** (the grant lacks `observe` or has no wait left, control was paused, the session taken back, the app stopped) does not become
   an error that loses what was done: `data` keeps the name and the token with `wait: null`, a warning says that the prompt was sent, and the exit code is that of the
   failure (1, 26, 27, ...). `wait` needs `observe` and a wait slot, which `new` and `prompt` do not, so this can happen with a grant that was right for the delivery.

5. **Output** is the `mcs.cli/1` envelope when `--json` is given or stdout is not a terminal, text otherwise. The text of `result` is below a line that says it is untrusted
   transcript text; a note of an agent is labelled and kept on one line; every byte goes through the terminal module (0046).
6. **Waits.** `--timeout` is a deadline, up to 24 h (default 30 min); the client asks in calls of at most 240 s. A session that was there and leaves the scope between two calls
   has ended.
7. **Prompts** come from the command line, from stdin (`-`) or a file, at most 16384 bytes of UTF-8; a byte order mark and the final line breaks are dropped. A prompt that
   starts with `/`, `!`, `#` or `&` is refused by the app and nothing is typed unless the registry says `idle` (0117, spike B).
8. **A guard inside a terminal of the app.** Where `CAW_TERMINAL` is set the command line refuses, with exit 26, `open --print`, `start --print`, `stop` and `restart` of the
   app, `config set`, `autostart enable`, `autostart disable` and `term pause`. **It is not a security boundary:** `env -u CAW_TERMINAL` removes it, and a test asserts
   exactly that. It stops an accident and a naive injected command, and makes a deliberate way around visible in the transcript.

## What this does not cover

- **A prompt-injected agent in a terminal of the app** (0116): the guard of decision 8 does not stop it.
- **The bearer in the shell.** Another process of the same user can read the environment of the shell that holds it.
- **A `/clear` exactly between two calls of one long wait** is not seen unless the wait has `--after`: the next call follows the new session.

## Alternatives rejected

- **A token on the command line.** The command line of a process is readable by others and stays in shell histories.
- **A token file.** A stored secret needs its own permissions and clean up; a grant lives at most a day and dies with the app.
- **A session flow** (the client asks and a person approves): rejected in 0116.
- **Starting the app for a command of an agent.** An app that an agent starts by surprise is what the switch exists to prevent.

## Evidence

`engine/src/terminal-control/client.test.ts`, `engine/src/ops/term.test.ts` and `term-work.test.ts`, `cli/src/commands/term.test.ts` and `term-work.test.ts`,
`cli/src/main.test.ts` (the guard and its way around) and `cli/test/term-control.int.test.ts` (the chain over the fake claude, with each exit code).
