# 0116 Agent control through human-approved grants

Status: Accepted (CAW, 2026-12-24, the owner approved the gate "script grants only"). Owner: agent control. Amends item 3 of 0079, narrowly. Keeps 0084 (the terminal write surface;
items 5 and 8 unchanged), 0094 (the access code over the control channel) and 0060 (the MCP server is read-only). The typed prompt (0117), the audit and Pause (0118) and the
command line (0119) have their own records.

## Context

A person who runs several sessions wants one of them, or a script, to hand work to another: start a session, type a prompt, wait, read the answer. 0079 item 3 says that no
component but the terminal service has a write power over a terminal. Without a decision the only ways are to give a program the access code (which opens everything) or to type
by hand. What is built is **delegation with evidence under human-created grants**. It is not a barrier against a prompt-injected agent that runs inside a terminal of the app.

## Decision

1. **The amendment of 0079 item 3.** The command line of the app and a skill may drive terminals through the control API, and only with a grant that a person created. The MCP
   server and the monitoring pages still have no power over a terminal.
2. **Off by default.** Control is `off` at every start. Only a person in the app window turns it on. The switch is not a config key, an environment variable, a command line flag
   or an operation of the control channel.
3. **Script grants only.** A person creates a grant in the browser; its bearer (`cawg_` and 43 characters) is shown once and stored as a hash. A grant names its verbs, its
   folders and named sessions, its budgets and its expiry. There is no grant that a program asks for, no consent dialog, no "always allow" and no setting that raises a cap:
   the hard caps are constants (`CONTROL_LIMITS`).
4. **Typed operations only.** No operation sends keys or bytes, runs a command, passes arguments, an environment or a working directory, answers a dialog or a permission
   question, changes a setting, or creates a grant. A child starts without a grant.
5. **The path decides the credential.** The routes of an agent live below `/api/v3/control/` and take the bearer of a grant only; the routes of a person live below
   `/api/v3/terminal/control/` and take the session cookie only. The registry refuses a definition that mixes them. A grant route refuses a request with an `Origin` or a
   `Sec-Fetch-Site` header.
6. **A prompt is typed only into a session observed as ready.** Spike B ([spike results](../design/spike-results.md)) measured that a pasted prompt whose first character is
   `!` runs as a shell command with no permission question, also in `manual` mode, and that `/` runs a command of the client. Every path that types a prompt for a program must
   refuse or neutralise these starts, type only while the registry says `idle` (a blind Enter at a startup dialog can change the user's settings), and test both.
7. **Everything a caller gets back** is bounded, comes from the transcript or from lifecycle facts, is labelled untrusted and is never terminal output.
8. **Audit and Pause.** Every request is recorded as metadata (no prompt, result, path or secret), the audit is fail closed and one action pauses control (0118). The channel
   can read the state (`control-status`) and pause (`control-pause`); it has no operation that turns control on.
9. **A mod or a panel gets no control permission by default.**

### The wire

One source: the zod schemas of `@mcs/shared` (`api/control.ts`, `protocol/control-grants.ts`, `cli/term-results.ts`). Eight routes of a person, nine of an agent, sixteen error
codes, two control-channel operations, a `control` frame on the terminal event feed. The command line exits with 4 (timeout) and 5 (ended) as `wait` does, and with 20 blocked,
23 replaced, 24 not observable or prompts not enabled, 25 busy, 26 denied, 27 scope or budget, 28 rejected, 29 stalled; 21 and 22 are reserved.

## Who is stopped, and who is not

| Adversary | Can it reach the plane or a terminal? | What stops it | Verdict |
|---|---|---|---|
| A web page on another origin | no: a grant route refuses any `Origin` and `Sec-Fetch-Site`, needs an `Authorization` header, and there is no CORS | the grant guard, the `Host` check | holds |
| DNS rebinding | no | the `Host` check on every request | holds |
| Another user of the machine, or another host | loopback only; a grant route needs a 256-bit bearer, a route of a person the cookie; the open monitoring reads stay as they were | bearer, cookie | holds for control; the default access list of the control pipe on Windows is **not verified** |
| A browser extension with host access to the app's origin | yes in a tab of the default browser: a content script acts as the page and can read terminal output, post the routes of a person and read a bearer while it is shown | the `--app` window of the app runs in its own profile, without the extensions of the default one | holds for `--app`; **open** for a default tab |
| Another process of the same user | yes: it reads `run/control.token`, asks for an access code and exchanges it | nothing | accepted, unchanged by this decision; the minting is audited |
| **A prompt-injected agent in a terminal of the app** | **yes**: `open --print` or the `access` operation gives a login link, the exchange gives the cookie, and the cookie opens every route of a person and the terminal socket | nothing | **NOT stopped** |
| A cooperating or runaway agent that holds a grant (a loop, too many sessions, a wrong target) | it uses the grant | budgets, scope, readiness refusals, the pause while a person types, audit, Pause, take over | holds |

The plane limits **accidents, runaway loops and outside actors**, and gives a visible switch, typed operations, budgets and an audit. It does **not** protect a session from a
prompt-injected agent that lives in a terminal of the app, and no document may say that it does. The marker `CAW_TERMINAL` (0115) is a hint, never an authorization signal.

## Consequences

- The route registry has a new access class, `grant`. Until the server wires the plane, no control route is served; a guard without a grant verifier refuses a grant route, and
  the two channel operations answer `UNSUPPORTED`.
- Grants, budgets and notes live in memory and end with the instance. Only the audit file stays.
- A new way to type into a session exists, so every change to it needs tests of the refusals, not only of the happy path.

## Alternatives rejected

- **Grants that a program asks for, with a consent dialog.** The claimed subject and process id cannot be proved over a named pipe, a later request without a dialog is open to
  any process in the terminal and the preview shown to the person does not bind what is typed. It can return with a design in which a person types a code shown by the caller.
- **The access code or the control token for programs.** It opens every route and the terminal socket, with no scope, budget or audit.
- **Tools of the MCP server that write.** 0060 keeps it read-only; a model-driven write power there needs its own decision.
- **A config key for the budgets.** Any process of the user can edit it, which would widen grants without a person.

## Evidence

- The gate record of the program: the owner approved script grants (2026-12-24); spike B is recorded as passed (2026-12-25).
- [Spike results](../design/spike-results.md), spike B: the first character of a pasted prompt, the registry word `idle` and the startup dialog.
- The contract tests `packages/shared/src/api/control.test.ts`, `protocol/control-grants.test.ts` and `cli/term-results.test.ts`.
