# 0114 Refuse an elevated start

Status: Accepted (CAW, 2026-12-24); spike G (the probe in the owner's usual shells) is pending, see "Verification". Owner: engine lifecycle (CAW-80).
Related: 0093 (the user instance), 0095 (lifecycle guards and exit codes).

## Context

A server started from an Administrator shell runs every `claude` of its terminals as Administrator, and a process of the same user that is not elevated but holds an access code
could drive them. An elevated server is a privilege boundary that nothing in the app was built to guard, and until now nothing looked.

## Decision

1. **The probe** (`engine/src/platform/elevation.ts`). On Windows one constant program runs, `%SystemRoot%\System32\whoami.exe /groups` (never a `PATH` lookup, a fixed argument
   list, 5 s, 64 KiB). Only the digits of the integrity SID `S-1-16-<rid>` are read: the names around it are localised. The output is neither kept nor logged. A RID of 12288 (High)
   or more is `elevated`, a lower one `standard`; a failure, a timeout, a cut output or no integrity line is `unknown`. Off Windows nothing runs: `not-windows`.
2. **Child kind `icacls`.** The kind is a statistics bucket of the health report, not a permission. A thirteenth kind `whoami` would change the health contract of every client.
3. **The gate** (`ops/app.ts`). `start`, `serve`, `restart` and the start that `open` makes refuse with `START_FAILED` (exit 1), `details.reason: "elevated"` and a hint. An app that
   already runs is only reported, whatever shell asks. `restart` asks before it stops the app, so a refused restart leaves it running.
4. **`unknown` fails open.** A machine where the probe cannot tell still starts.
5. **The override** is `--allow-elevated` on `start`, `restart` and `serve`, with a warning on every start it lets through. `open` has no override.
6. **Doctor.** `app.elevated` is a warning, never an error. It reports the shell that runs the check, not the running server.
7. **Tests.** In test mode (`MCS_TEST=1`) the default probe answers `unknown`, and the user-instance harness passes `--allow-elevated`: no test depends on the integrity level of
   the machine.

## Consequences and limits

- This is a guard rail, not a boundary: any process of the user can run `start --allow-elevated`.
- An account that is always elevated (UAC off) is refused on every start. The override is the documented way; the autostart shortcut (`start --no-open`) then fails at sign-in with
  exit 1, and `caw doctor` shows why.
- A task monitor (`--task`) has no terminals and is not gated.

## Verification

Spike G: run `whoami /groups` in a normal and in an Administrator shell of the owner, then `caw doctor` and `caw start`. If it says elevated in a shell the owner uses daily
(`fail`), the refusal becomes the doctor warning only and this record says so. Until then the refusal ships (`pending`). The test against the real `whoami` is TC-SPN-04.
