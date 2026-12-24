# 0104 Repository guards for the terminal addon: tracked binaries and no C#

Status: Accepted (CAW, 2026-12-24). Owner: quality. Related: 0080 (the addon), 0082 (the native files of the bundle and the rule
that allows them). This record adds two guards around those decisions; it does not change them.

## Context

The bundle now carries native files (ADR 0082), so "the repository holds no binary" is no longer a rule anyone can see. The owner's
decision for the terminal is the node-pty family and no C#: an early prototype compiled a C# bridge, and such code can return
through a build step or through PowerShell, which compiles C# without any `.cs` file.

## Decision

1. **Tracked binaries** (`tests/tooling/tracked-binaries.test.ts`): a tracked file with a native or debug extension
   (`.node .dll .exe .so .dylib .pdb .lib`), or with the header of a Windows, Linux or macOS executable under any name, lies below
   `skills/<skill>/bundle/native/`. The pins and hashes of those files are checked by the rules of ADR 0082.
2. **No C#** (`tests/tooling/no-csharp.test.ts`): no `.cs`, `.csproj`, `.sln` or `.vb` file, and no token that compiles C# (the
   PowerShell `Add-Type` forms that take source code, the C# compiler and the .NET build tools) in any tracked text file (the
   package lock and the native folder of the bundle are not read). Loading a framework assembly by name, which the folder dialog
   does, is allowed.
3. Both guards list files with `git ls-files`; without `.git` (the Docker harness unpacks an archive) they walk the tree and skip
   `node_modules`, `dist`, `.git` and the local working folder of the maintainer. Each rule has a negative probe on a throwaway
   tree, so a guard that stopped looking fails.

## Consequences

- A native file added anywhere else, or a PowerShell snippet that compiles C#, fails `npm run test:tooling`.
- The one place that compiled C# (a console probe of a resilience test) was rewritten to use process and window queries.
- A new allowed location or token needs a change of the guard and of this record.

## Alternatives rejected

- A list of allowed file hashes in this guard: the pins of ADR 0082 already hold them.
- A review rule without a test: it was the situation in which the prototype could have returned.
