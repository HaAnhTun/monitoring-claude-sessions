# Security

What Claude Agent Workspace protects, what it does not, and which test or file stands behind each statement. The findings of the
audit of the terminal surface, with the accepted ones, are in [security-audit.md](security-audit.md).

## What is at stake

- **The terminal runs `claude` with your rights.** Whoever can type into it can do what you can do on the machine. The sign-in
  link of the app is therefore a password.
- **Transcripts and terminal output are private.** They hold prompts, file contents, commands and possibly secrets.
- **Where the app listens.** `127.0.0.1` only. It is one person's tool on that person's machine: it has no user accounts, no TLS and
  no remote access. Never expose, forward or tunnel its port.

Trusted: you, and every program that runs as you. Not trusted: a web page open in your browser, and, as far as the table says,
another account of the machine. Nothing in the product isolates you from your own programs.

## Claims

The test ids are in the named files. A claim without a test names the code that does it.

### Requests from the network and from web pages

| Id | Claim | Evidence |
|---|---|---|
| C1 | The server binds `127.0.0.1` only; there is no option or key for another address | SEC-01, `runtime/tests/security/host-origin.test.ts` |
| C2 | A request with another `Host` is refused (DNS rebinding); a foreign `Origin` is refused | SEC-02 and SEC-03, `runtime/tests/security/host-origin.test.ts` |
| C3 | A cross-site request is refused; the one data-free `POST` of a task instance takes no browser request | SEC-04 and SEC-05, `runtime/tests/security/csrf.test.ts` |
| C4 | Every answer carries the security headers; the pages have a strict Content Security Policy, a new nonce each time, and load nothing from another host | SEC-08, `runtime/tests/security/headers.test.ts`; TC-SEC-17, `runtime/packages/server/test/static.int.test.ts` |
| C5 | Errors and logs repeat nothing a client sent; the logger writes an allow-list of fields only | SEC-09, `runtime/tests/security/headers.test.ts`; SEC-22, `runtime/tests/security/logger-allowlist.test.ts` |

### The sign-in of the app

| Id | Claim | Evidence |
|---|---|---|
| C6 | The access code is 32 random bytes, valid once and for 120 seconds, and is minted over the control channel only (no HTTP route mints one) | TC-SEC-01, `runtime/packages/server/test/terminal/auth-access.int.test.ts`; `runtime/packages/server/src/control-channel.test.ts`; ADR `docs/decisions/0094-access-code-minted-over-the-control-channel.md` |
| C7 | The code travels in the URL fragment to `127.0.0.1`, so it reaches no request line, `Referer` or log; a code in a query, header or cookie signs nobody in | TC-SEC-08, `runtime/packages/server/test/terminal/auth-access.int.test.ts`; `runtime/packages/shared/src/protocol/access.test.ts` |
| C8 | The cookie is `HttpOnly`, `SameSite=Strict`, holds another value than the code, is named for the instance, ends after 24 hours (12 without use), on logout and at every restart | TC-SEC-05 and TC-SEC-06, `runtime/packages/server/test/terminal/auth-access.int.test.ts`; TC-SEC-07, `runtime/packages/server/test/terminal/sec-stack-upgrade.int.test.ts`; `runtime/packages/engine/src/runtime/access-service.test.ts` |
| C9 | Wrong codes are limited (eight in 60 seconds) and the limit never locks a valid code out | TC-SEC-04, `runtime/packages/server/test/terminal/auth-access.int.test.ts` |
| C10 | Two instances share no session, no code and no sign-out | TC-SEC-61, `runtime/packages/server/test/terminal/sec-stack-jar.int.test.ts` |

### What a sign-in is needed for

| Id | Claim | Evidence |
|---|---|---|
| C11 | On the app instance, every route that starts, writes to or ends a terminal needs the cookie, the exact `Origin`, JSON and the `X-MCS-Request` header. The one other way is a route of agent control, which needs the secret of a grant instead (C28) | TC-SEC-12, `runtime/packages/server/test/terminal/terminal-routes.int.test.ts`; `runtime/packages/server/src/route-adapter.test.ts` |
| C12 | The terminal WebSocket needs the cookie and the exact `Origin`; an expired or signed-out cookie loses its socket | TC-SEC-03, `runtime/packages/server/test/terminal/sec-stack-upgrade.int.test.ts` |
| C13 | The nine routes that return transcript content need the cookie, or on `GET` the control token; the token is never accepted on a write | `runtime/packages/server/test/terminal/terminal-security.int.test.ts`; `runtime/packages/server/src/route-adapter.test.ts`; ADR `docs/decisions/0084-terminal-write-surface.md` |
| C14 | A task instance has no auth, terminal or folder route at all | TC-SEC-60, `runtime/packages/server/test/boot.int.test.ts` |
| C15 | No request carries a command line, arguments or an environment; names, ids, folders and bodies are checked strictly and limited to 4096 bytes | TC-SEC-20 to TC-SEC-23, `runtime/packages/server/test/terminal/terminal-routes.int.test.ts` |

### Terminals and processes

| Id | Claim | Evidence |
|---|---|---|
| C16 | The app writes to and ends only processes it started; after a crash the next start ends only a recorded child whose creation time matches | `runtime/packages/engine/test/terminal/terminal-orphans.pty.test.ts`; ADR `docs/decisions/0079-monitor-read-only-terminal-active.md` |
| C17 | The number of sessions is capped (`terminal.maxSessions`, 8 by default), and racing requests do not pass the cap | TC-SEC-51, `runtime/packages/server/test/terminal/sec-stack-limits.int.test.ts` |
| C18 | A session does not inherit the identity of the terminal that started the app | `runtime/packages/server/test/terminal/sec-env-leak.pty.test.ts`; `runtime/packages/engine/src/terminal/env.test.ts` |
| C19 | The app is not started from an elevated (Administrator) terminal unless `--allow-elevated` | `runtime/packages/engine/src/ops/app.test.ts`; ADR `docs/decisions/0114-refuse-an-elevated-start.md` |

### Agent control

| Id | Claim | Evidence |
|---|---|---|
| C28 | A script reaches a terminal only with the secret of a grant that a person created in the app window; the session cookie and the control token open no route of a grant, and such a route refuses every `Origin` | TC-SEC-70 to TC-SEC-74, `runtime/packages/server/test/terminal/control-security.int.test.ts`; ADR `docs/decisions/0116-agent-control-through-human-approved-grants.md` |
| C29 | A grant reaches only the folders and sessions it names, within its budgets, and ends at the time the person approved | TC-SEC-74, TC-SEC-79 and TC-SEC-80, `runtime/packages/server/test/terminal/control-security.int.test.ts` |

### Data panels

A data panel (`caw.data`, [data-panels.md](data-panels.md)) draws data the monitor already has. An agent may write its config,
so the limit is what a config can ask for. The adversary table and the limits for a person are in
[customization/data-panels-security.md](customization/data-panels-security.md).

| Id | Claim | Evidence |
|---|---|---|
| C30 | A data panel only sends `GET` requests, to ten routes that are open to every local client anyway, with a closed list of query keys and fields for each (default deny). A config past that list is refused at validate and at propose and is not drawn; no config names a session, a project or an agent | DP-01, `runtime/packages/shared/src/layout/data/sources-drift.test.ts`; AUD-50, `runtime/packages/engine/src/customize/data-adversarial.test.ts`; AUD-63, `runtime/packages/server/test/data-panels-adversarial.int.test.ts`; AUD-73, `runtime/packages/web/e2e/terminal/specs/data-panels-security.spec.ts` |
| C31 | Every value of a source and of a config is drawn as text, cleaned of hidden characters and cut; no markup and no address of theirs acts | DP-11, `runtime/packages/web/src/panels-registry/data/Panel.test.tsx`; AUD-72, `runtime/packages/web/e2e/terminal/specs/data-panels-security.spec.ts` |
| C32 | A proposed change waits for the person, and the bar says what each added or changed data panel reads; an edit of the file of the applied layout, made outside the app while it runs, becomes a proposal and does not widen what is served | DP-12, `runtime/packages/web/src/layout-host/ProposalBar.test.tsx`; AUD-52, `runtime/packages/engine/src/customize/data-adversarial.test.ts`; AUD-64, `runtime/packages/server/test/data-panels-adversarial.int.test.ts` |
| C33 | A data panel does not take the page or the terminals down: two requests of data panels in flight, a refresh of 5 seconds at least, nothing asked while hidden, and a panel that keeps crashing is switched off | DP-08, `runtime/packages/web/src/layout-host/data/use-data-source.test.ts`; AUD-71, `runtime/packages/web/e2e/terminal/specs/data-panels.spec.ts`; AUD-74, `runtime/packages/web/e2e/terminal/specs/data-panels-security.spec.ts` |

**Approval is consent and audit, not a boundary.** A process of the same user can write the layout files before the app
starts, or sign itself in and press Apply. The boundary is the ceiling of C30: a data panel reads at most what the ten open
routes answer, which for some of them includes labels and summaries with prompt text, and it can send that nowhere.

### Privacy

| Id | Claim | Evidence |
|---|---|---|
| C20 | The monitor's database and files hold metadata only; transcript text is read from the transcript on request and never copied | `runtime/tests/security/data-privacy.test.ts` |
| C21 | The app writes what you type and what a terminal prints to no file and no database; its replay buffer (1 MiB a session by default) lives in memory only. `claude` itself records the conversation in its transcript under `<claude home>/projects/`, which this monitor reads and shows: a secret you send to `claude` is not kept off the disk | TC-SEC-40, `runtime/packages/server/test/terminal/sec-privacy.pty.test.ts`; TC-SEC-50, `runtime/packages/engine/src/terminal/replay.test.ts` |
| C22 | The logs of a terminal hold counts and code words: no session name, folder, keystroke, output, code or cookie | TC-SEC-41, `runtime/packages/server/test/terminal/sec-privacy.pty.test.ts` |
| C23 | Two files about terminals can survive a restart. The restore list holds session ids, folders and times, and `terminal.restore: off` writes none. The child registry, `<CAW_HOME>/terminals/`, holds only process ids and start times, is left behind only when the app did not stop cleanly or could not end a process, and is written whatever the restore setting is | `runtime/packages/engine/src/terminal/restore-store.test.ts`; ADR `docs/decisions/0113-restore-by-resume.md`; `runtime/packages/engine/src/terminal/registry.ts`; `runtime/packages/engine/src/terminal/registry.test.ts` |
| C24 | The product has no outbound network code. There is no single test of the whole product: the alerts code imports no network module, the MCP process connects only to its own instance, and the page is limited to its own origin by its policy | `runtime/packages/engine/src/alerts/no-network.test.ts`; SEC-32, `runtime/tests/security/mcp-readonly.test.ts`; SEC-08, `runtime/tests/security/headers.test.ts` |
| C25 | The monitor never writes to a transcript, and changes a Claude Code settings file only on `hooks install` or `hooks uninstall` with your consent | SEC-24, `runtime/tests/security/secrets-never-read.test.ts` |

### The skill and the MCP server

| Id | Claim | Evidence |
|---|---|---|
| C26 | The MCP server is read-only: it offers no write tool, no terminal and, without `--include-text`, no transcript text | SEC-29 and SEC-32, `runtime/tests/security/mcp-readonly.test.ts` |
| C27 | The skill never creates, types into or ends a terminal session except through `term` under a grant that a person created; it starts the app without a login code and asks for the link only when you do. It is an instruction to an agent, not an enforcement | `skills/claude-agent-workspace/SKILL.md`; `runtime/tests/tooling/plugin-layout.test.ts` |

### The layout of the Workspace page

A layout places panels. It can be changed by a person in the browser, and proposed by an agent or by an edit of a file
([customization.md](customization.md)).

| Id | Claim | Evidence |
|---|---|---|
| C30 | A layout never starts, resumes, kills or types into a terminal, and holds no grant and no cookie: the document has no field that names a process, session or path. A terminal panel follows the size of its box, as it follows the window | I1 and I2 in [customization-requirements.md](customization-requirements.md); ADR `docs/decisions/0123-layout-routes.md` |
| C31 | No command applies, undoes, resets or switches: the command line has no such verb, and every write route of a layout needs the session cookie of a browser | `runtime/tests/tooling/layout-boundary.test.ts`; `runtime/packages/server/test/layout-routes.int.test.ts` |
| C32 | A data panel reads only what the browser may read without a sign-in: its data comes from a closed list of `GET` routes of the open tier | `runtime/packages/shared/src/layout/data/sources-drift.test.ts`; ADR `docs/decisions/0131-data-panels-in-the-layout.md` |
| C33 | A change made outside the app, while it runs, to the applied layout (its file, the pointer or a revision) is not served: the pointer and the applied revision are restored (a file of a newer version is left in place), an edit of the file becomes a proposal, and undo and rollback take no revision the app did not write | LAY-L2b, `runtime/packages/engine/src/customize/drift.test.ts`; AUD-09 and AUD-10, `runtime/packages/engine/src/customize/adversarial.test.ts`; ADR `docs/decisions/0121-customization-store.md` |

- **Approval is consent, not a boundary.** The click on Apply covers what the host draws from that document. It does not stop a
  program of your user: such a program can sign itself in (see below) and click Apply over HTTP, or write the files. The
  Content Security Policy and the access code authenticate the browser, not a script.
- **The boundary is what a layout can do at all.** It has no field for a process, a session or a path, the panel types are
  code of the product, and a data panel draws only data that is open to the browser anyway. That ceiling holds however the
  layout got applied.
- **Honest limit: a cold start trusts the files.** The tamper rule restores what a running app remembers. After a restart it
  remembers nothing, so a file written while the app was stopped is served. A flipped `enabled` in `settings.json` is not
  restored either: it only lets the browser change the layout.
- **Honest limit: a switch reads the file of the other layout.** Choosing a layout that is not applied in the **Layouts** menu
  reads its file, `layouts/<id>.json`, at that moment and applies it with no preview. An edit of that file made while the app
  ran is therefore served once the person picks that layout (ADR `docs/decisions/0121-customization-store.md`, item 6).
- **Never offered:** code in a panel, a panel with files, processes or network, a layout route that applies for the command
  line, and a layout route a grant of agent control opens. The audit of the surface, with its open findings, is in
  [customization-requirements.md](customization-requirements.md).

## What stays open to any local client

A program on this machine that can connect to the port needs no sign-in for these, including a program of another account:

- on the app instance, which is always on once started: the session lists and counts, the project folders, the first-prompt
  labels and the working folders of **all** projects. There is no setting that leaves a private folder out;
- the event list and the monitor stream, which also give the short redacted summary of each tool input (commands, file paths):
  [AUDSEC-F3](security-audit.md#audsec-f3-medium-accepted-tool-summaries-without-the-cookie), accepted;
- the effective configuration, `terminal.command` and `terminal.args` included: do not put a secret into an argument;
- on a **task** instance, everything it shows, transcript content included: it has no sign-in.

On a machine with other accounts, treat labels, folders and tool summaries as readable by them.

## Residual risks

- **Any process of your user can sign itself in.** `caw open --print` gives it a code, and reading
  `instances/user/run/control.token` in the per-user folder lets it ask the control channel for one. A prompt-injected agent
  inside a terminal of the app is such a process. Do not put `caw open`, `caw stop --force`, `caw config set` or
  `caw autostart` into `permissions.allow` of Claude Code.
- **Agent control does not protect a session from a prompt-injected agent inside a terminal of the app.** Such an agent can
  sign itself in, switch control on and create grants. What control does and does not stop: [agent-control.md](agent-control.md).
- **The privacy of the control token depends on where `CAW_HOME` points.** A folder on a shared or data drive often lets
  other accounts read it. `caw doctor` warns when `Users`, `Everyone` or `Authenticated Users` can read the run folder
  (check `app.instance`, English Windows only; `runtime/packages/engine/src/ops/app-checks.test.ts`).
- **The cookie jar is shared by every port of `127.0.0.1`.** The browser sends the cookie to every server it visits there;
  the Host and Origin checks do not stop a program that replays it. It lasts at most 24 hours and ends with a logout or a
  restart (ADR [0085](decisions/0085-access-ticket-and-session-cookie.md)).
- **The login link is on the browser's command line and in its history** for the 120 seconds it is valid. A browser that
  could not be opened makes `caw start` or `caw open` print the link: it is single use, but it is then in your scrollback.
  Scripts and agents pass `--no-open`, which mints no code.
- **Detached descendants of a session survive.** A program that a session started detached (a graphical browser, a service)
  is not ended by closing the session, by `caw stop --force` or by the sweep after a crash: the app records the root process
  of each terminal only.
- **The elevation refusal is a guard rail**, not a boundary; `upgrade --user --restart` goes around it
  ([AUDSEC-F4](security-audit.md#audsec-f4-medium-accepted-elevated-start-through-upgrade)).
- **A folder that is a link is not resolved** before the refusal of network paths
  ([AUDSEC-F10](security-audit.md#audsec-f10-medium-accepted-a-folder-link-is-not-resolved)).
- **"Open in Windows Terminal" starts a window the app does not manage**: `claude --resume` of a session in its folder, after
  your click, with a sign-in (ADR [0136](decisions/0136-open-a-session-in-the-native-terminal.md)).

## Related

- [watching.md](watching.md): `events` and `wait` read a running instance and change nothing.
- [attention.md](attention.md): the notifications carry fixed text only.
- [configuration.md](configuration.md): the keys of the terminal and the variables the code reads.
- [data-panels.md](data-panels.md) and [customization.md](customization.md): what a layout and a data panel can hold.
- Decisions: ADR [0045](decisions/0045-local-server-request-security.md) (request checks),
  [0079](decisions/0079-monitor-read-only-terminal-active.md) (read-only monitor, active terminal),
  [0084](decisions/0084-terminal-write-surface.md), [0085](decisions/0085-access-ticket-and-session-cookie.md),
  [0094](decisions/0094-access-code-minted-over-the-control-channel.md) (the access code).
