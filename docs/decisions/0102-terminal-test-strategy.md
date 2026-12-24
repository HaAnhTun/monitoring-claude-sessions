# 0102 Terminal test strategy

Status: Accepted (CAW, 2026-12-24). Owner: quality. Extends 0043 (Vitest projects) and 0077 (suites). Related: 0083 (the terminal
service), 0084 (the write surface), 0103 (the gates). The layers, the commands and the acceptance matrix are in
[`docs/testing.md`](../testing.md).

## Context

The terminal writes to real processes, so its tests must cover what the monitoring tests never had to: a real pseudo console, a
socket that carries keystrokes, an access code, and a `claude` that must never be the real one (tokens, real settings, real
transcripts). Real pseudo consoles exist only on Windows in this release, and a suite that skips without saying so looks green.

## Decision

1. **Layered doubles.** Unit tests use a scripted pseudo terminal; integration tests put the real terminal service over that double
   behind the real HTTP server and socket gateway, on every operating system; real-terminal tests use node-pty, the console host and
   the fake claude on Windows; browser tests drive the built app in an installed Chrome.
2. **One fake claude** (`packages/testkit/assets/fake-claude.mjs`), self-contained, started through the production command
   resolution. It answers commands with fixed markers, can write the transcript and registry entry a real client writes, and logs
   what it received. No test starts the real `claude`: the harness that starts an app instance refuses a `PATH` that holds
   another launcher of that name.
3. **A separate `pty` project** (`*.pty.test.ts`, one file at a time). Every such file opens with `describePtyTests`, which skips
   off Windows with the reason and, when `QA_PTY_REQUIRED=1`, throws on Windows if the native module cannot load. A real-terminal
   test can therefore never skip silently on Windows.
4. **No test owned twice.** The area that writes a feature writes its tests; cross-area tests (the stack variants, the leak scans,
   the browser flow) come on top and do not copy them.
5. **Ids in titles and a checked matrix.** A test that proves a requirement carries `TC-<FAMILY>-<nn>` in its title, and
   `tests/tooling/terminal-test-ids.test.ts` compares the acceptance matrix of `docs/testing.md` with the titles in both
   directions.
6. **Memory bounds are on held memory.** Design bounds for the input flood and for 500 unauthenticated handshakes (TC-SEC-27 and
   TC-SEC-53) named the resident size (under 20 MiB over the handshakes). The test client and the server share one process, and
   the resident size follows the garbage of both: over 500 refused handshakes it moved by 25 to 45 MiB with nothing kept. The tests
   bound what is still held after a forced collection (heap and external buffers): at most 8 MiB growth during 64 MiB of input,
   at most 4 MiB after the handshakes. This is what an unbounded queue or a kept object moves, and it is stricter than the design.

## Consequences

- Off Windows the real-terminal layer is not proven; the Docker harness reports the `test:pty` row as skipped.
- A new test with an id needs a row (or a place in a row) in `docs/testing.md`, or the tooling project fails. Families of features
  still being built are excepted by a reviewed list in the checking test, which must end up empty.
- The resident size itself is measured only by the terminal benchmark (budgets T3, T6 and T7, ADR 0103).

## Alternatives rejected

- The real `claude` in tests: it costs tokens, reads real settings and answers differently every run.
- Real-terminal tests inside the integration project with a conditional skip: a missing native file would pass unnoticed.
- A mock of the server in the browser tests: the earlier browser smoke found a missing client only against a real instance.
- A matrix kept by hand: it drifts from the titles as soon as a test is renamed.
