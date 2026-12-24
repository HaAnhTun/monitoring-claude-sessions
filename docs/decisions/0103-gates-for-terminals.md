# 0103 Gates for terminals: the pty gate, the clean-worktree gate, flake classes and budgets

Status: Accepted (CAW, 2026-12-24). Owner: quality. Amends 0078 (local gates: two more rows and one more run) and 0077 (suite layout:
a `pty` project and a second browser configuration; the flake policy of its item 6 gets classes). Related: 0102, 0101.

## Context

The terminal adds tests that start consoles and children on a shared machine, a browser run that needs a real pseudo console, and
limits on latency and memory. Code that depends on an uncommitted file passes in the working tree and fails on a clean checkout.
There is no hosted CI (ADR 0078), so the local gates are the only evidence.

## Decision

1. **The pty gate.** `scripts/test-pty.mjs` is a row of `npm run ci` between `test` and `smoke`. Off Windows it prints why and exits
   77 (shown as SKIPPED; `ci --strict` fails it). On Windows it sets `QA_PTY_REQUIRED=1` and fails on a failed test, on any skipped
   test and on fewer distinct test ids than the ratchet `MIN_PTY_TESTS`. The ratchet only goes up, and the final gate sets it no
   lower than the number of ids of the matrix that a `*.pty.test.ts` file proves. `scripts/pty-soak.mjs --runs 3` repeats the gate
   and lists a test that passed in some runs only as FLAKY.
2. **The terminal browser configuration** (`packages/web/e2e/terminal/playwright.config.ts`, `npm run test:e2e:terminal`,
   `npm run ci:full`): one worker, no retries, a real app instance with the fake claude, no traces, screenshots or videos, output
   outside the repository.
3. **The clean-worktree gate.** `npm run gate:clean -- --out <folder outside the repository>` checks a commit out into a new
   worktree, installs, runs `ci --offline --bundle`, the tooling, isolation and resilience projects alone, the pty gate and soak,
   the contract checks, the browser runs, the visual QA shots, the benchmark (report only) and, with `--with-docker`, the Docker
   harness, then compares processes, ports and temporary folders before and after. It writes `gate-report.md` and
   `gate-report.json`. A skipped required step makes the verdict INCOMPLETE, not PASS. A push follows a PASS report of the pushed
   commit.
4. **No retries; failures are classified** as `T` (timeout), `A` (another assertion), `L` (latency or budget assertion, a defect of
   the test), `P` (leaked process or port collision) or `X` (environment). The procedure and the quarantine table are in
   [`docs/testing.md`](../testing.md). The fix of a flake is isolation, never a retry or a longer wait.
5. **Terminal budgets T1 to T10** (`bench/lib/stats.mjs`, `npm run bench:terminal`): create latency, keystroke echo, memory at
   full replay and per session, idle CPU, burst throughput, a stuck viewer, create and kill cycles, replay latency, boot and a
   30-minute soak. They are asserted only on the reference host (Windows 11, 12 or more logical CPUs, Node 24); elsewhere the
   figures are recorded. The values are initial proposals. One calibration run on an idle reference host sets them (latency at
   twice the measured p95, throughput at 60 percent of the measured median), in one commit; afterwards a miss is a change request
   to the area that owns the code, never a wider budget.
6. **Loaded machines.** Gates run with `VITEST_MAX_WORKERS=3`; `QA_TIME_SCALE` stretches the waits of the real-terminal tests.

## Consequences

- `npm run ci` takes longer on Windows, and a browser run of the terminal needs Chrome and a real console.
- The budgets are not yet calibrated. A run of 2026-12-24 missed T3 (memory per session with no output was 9 to 12 MB against
  4 MiB) and did not run the soak (T10); T3 needs a revised figure or a change in the product before a release claims it.
- The visual QA harness stays outside `npm run ci` (ADR 0101); the clean-worktree gate runs it.

## Alternatives rejected

- `retry` in Vitest or Playwright: it hides ordering and isolation defects.
- Latency assertions inside the test gates: they fail on a loaded machine and teach people to ignore red.
- The pty tests inside `npm test`: they need their own file-by-file run and their own skip rule.

## Evidence

- `tests/tooling/pty-gate.test.ts`, `gate-clean.test.ts`, `bench-lib.test.ts` and `ci-script.test.ts` hold the decision tables of the
  scripts.
