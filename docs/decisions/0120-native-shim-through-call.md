# 0120 The native window starts a `.cmd` shim through `call`

Status: Accepted (CAW, 2026-12-25). Owner: terminal host (CAW-88, security audit). Amends 0136 decision 3 (the arguments of `cmd.exe` for a shim). Related: 0083
(the in-app shim line, which is not changed).

## Context

ADR 0136 starts a `.cmd` shim in the person's own terminal as `cmd.exe /d /k <shim> <args>`, from an argument array. Node builds the command line of that array and
quotes an element only when it holds a space. `cmd.exe` keeps the quotes of a line that starts with one only when there are exactly two, with no `@` between them.
Otherwise it removes the first and the last quote of the line, and the shim path is then read up to its first space.

The audit measured it on Windows 11 with a plant beside the shim folder:

- a shim folder with a space and an `@` (`...\fake tools@x\claude.cmd`): the file `...\fake.cmd` ran instead of the shim;
- a shim folder with a space and a configured argument with a space (`terminal.args`, for example `--append-system-prompt "be brief"`): the same, or "not recognized"
  when no plant exists;
- a shim folder with `=` or `,` and no space: the path is not quoted at all and `cmd.exe` splits it into words.

Whoever can create a file at the cut path (another account on a data drive whose root everybody can write) would run their program as the person who pressed "open in
my terminal".

## Decision

1. The arguments are `/d /k call <shim> <args>`. The line starts with `call`, so the quote rule of `cmd.exe` does not apply and every quoted element stays whole. `call`
   reads `%` once more; `buildLaunch` already refuses `%`, `^`, `&` and every other character of that kind in the path and in the arguments.
2. A shim path that holds `=` or `,` and no space is refused with `ARGS_UNSAFE`: nothing would quote it. The in-app terminal, which quotes the path itself
   (`cmd.exe /d /s /c ""<shim>" <args>"`), starts such a shim.
3. The in-app line is unchanged.

## Alternatives rejected

- **A verbatim command line** (`windowsVerbatimArguments`): Windows Terminal builds its own line from the arguments it is given, so it would repair the console route only.
- **Refusing every path with a space:** the npm shim is under the profile folder, which often has one.
- **`/s` with the in-app form as one argument:** Node would escape the inner quotes, and `cmd.exe` does not read the escape.

## Evidence

- `packages/engine/test/terminal/security-audit.pty.test.ts`: TC-AUDSEC-20 (both cases, with a positive control that the old form runs the plant), TC-AUDSEC-21 (the
  refusal), TC-AUDSEC-22 (the in-app terminal starts the shim of such a folder with spaced arguments).
- The Windows Terminal route passes the same elements after `--`; it was not opened again for this change (the probe of ADR 0136 used `/d /k`).

## Consequences

The window shows `call` in the command line of its `cmd.exe`. A folder of the shim with `=` or `,` and no space cannot be used from the native window.
