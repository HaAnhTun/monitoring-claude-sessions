# Security policy

Claude Agent Workspace reads the transcripts of Claude Code, which can hold prompts, file contents and secrets, and its app
starts `claude` in terminals that run with your rights. Reports of anything that lets another person or a web page reach
either of the two are welcome.

## Reporting a vulnerability

Use the private vulnerability reporting of the repository on GitHub: the **Security** tab, then **Report a vulnerability**.
Do not put the details into a public issue or pull request. If the button is not there, open an issue that asks for a private
channel and says nothing about the problem.

Say which version or commit you run (`caw version`), the operating system, the steps, and what an attacker gains. Use made-up
data: send no transcript, access code, token or path of your own machine. `caw diagnostics --user` (or `--task <slug>`)
writes a redacted report; read it before you attach it.

## Supported versions

Fixes go to the newest code on the default branch, which is version 4.x. Earlier releases get no fixes.

## What the tool stores, and what it does not

- Each instance keeps a database of metadata: ids, times, states, token counts, positions in files, session labels taken
  from the first prompt, and short redacted summaries of tool inputs.
- Prompts, replies, file contents and tool results are not copied into the database: they are read from the transcript when
  you ask for them. `export --include-content` writes them to the file you name.
- What you type into a terminal of the app and what it prints are kept in memory only. `claude` itself records the
  conversation in its transcript.
- Two small files can survive a restart of the app: the list of sessions to offer for resume (session ids, folders, times;
  `terminal.restore: off` writes none) and a record of the process ids of terminals that did not end cleanly.
- The product has no outbound network code.

## The loopback stance

The server listens on `127.0.0.1` only and has no user accounts, no TLS and no remote access. Do not expose, forward or
tunnel its port. The `Host` and `Origin` checks protect against web pages; they are **not authentication**. Some data stays
open to every program on the machine that can reach the port.

The claims, the test behind each one, what stays open and the accepted risks are in [docs/security.md](docs/security.md).
