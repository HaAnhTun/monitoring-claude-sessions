# 0115 The child environment of a session and the session marker

Status: Accepted (CAW, 2026-12-24); decision 3 amended by 0119 (2026-12-25). Owner: terminal host (CAW-80). Amends the environment rules of design 01 section 3.4; documented in `docs/configuration.md`.
Related: 0083 (the terminal service), 0136 (the native terminal window).

## Context

The child environment passed every variable it did not know. A server started from Windows Terminal, iTerm, kitty, WezTerm or tmux handed the identity of that terminal to every
`claude` it started, while `TERM_PROGRAM` said `CAW`. Whether Claude Code reads those variables is not verified; a session of the app is not inside that terminal either way. A
process also had no way to tell that it runs inside a terminal of the app.

## Decision

1. **Stripped from a session**, kept when `terminal.envKeep` names them, case-insensitive on Windows and exact elsewhere: `WT_SESSION`, `WT_PROFILE_ID`, `ITERM_SESSION_ID`,
   `TERM_SESSION_ID`, `KITTY_WINDOW_ID`, `WEZTERM_PANE`, `TMUX`, `TMUX_PANE` and `TERM_PROGRAM_VERSION` (the version of another program than the `TERM_PROGRAM` the app sets).
   The list does not grow by guess.
2. **The marker**: `CAW_ENV=1` and `CAW_TERMINAL=<session name>`, set last. An inherited value is always removed, also when `terminal.envKeep` names it, so an app started from
   inside one of its own terminals does not forward that name. A name that is not a session name (`^[A-Za-z0-9_-]{1,64}$`) sets no `CAW_TERMINAL`.
3. **A hint, never an authorization signal.** Any process of the user can set the marker. It carries no port, code, token or path. Amended by 0119: the command line reads
   `CAW_TERMINAL` for a cosmetic guard only; the server never reads either name.
4. **A native window** (0136) keeps the terminal variables, its terminal sets its own, but carries no marker: it is not a terminal of the app.
5. **Registry.** Both names are entries of `shared/src/env.ts` with no legacy `MCS_*` spelling.

## Consequences

A child of a session (a nested `claude -p`, a shell) inherits the marker, which exposes nothing. A tool that needs a variable of the parent terminal adds it to `terminal.envKeep`.
