# Development

The repository holds tools only: no task workspaces, no transcripts, no project data. Task workspaces
(`<repo>/.claude/monitor/tasks/`) belong to the monitored project. Read [architecture.md](architecture.md) first.

## Setup

Node 22.22 or newer (24 recommended). All development happens in the npm workspace `runtime/`:

```bash
cd runtime
npm ci
npm run build          # tsc -b for every package, the Vite build of the web UI, the build stamp
```

## Tests and checks

| Command (in `runtime/`)                                     | What it runs                                                                                                      |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `npm test`                                                  | the unit, web, integration, isolation, resilience and security projects (integration needs `npm run build` first) |
| `npm run test:unit`                                         | unit and web tests only, from the TypeScript sources (no build needed)                                            |
| `npm run test:tooling`                                      | repository rules: plugin layout, launcher, install script, bundle, the local CI script, environment variables     |
| `npm run test:slow`                                         | the slow suites                                                                                                   |
| `npm run test:e2e`                                          | Playwright end-to-end tests of the web UI                                                                         |
| `npm run lint`, `npm run typecheck`, `npm run format:check` | ESLint, TypeScript, Prettier                                                                                      |
| `npm run check:deps`                                        | the dependency policy (ADR 0041)                                                                                  |
| `npm run schemas:check`                                     | the generated JSON Schemas and `docs/api/reference.md` are current (`npm run schemas` regenerates)                |
| `npm run ci`                                                | every gate in a fixed order with a result table (`npm run ci:full` adds the slow suites and e2e)                  |
| `npm run docker:posix`                                      | the gates in throw-away Linux containers (Node 22, 24, 26, Alpine, arm64 emulation); needs Docker                 |

Tests use temporary folders and synthetic Claude homes from `packages/testkit`, never the real `~/.claude`. Ports in tests stay in
18000-18999.

`npm run dev` runs the server from the TypeScript sources and the Vite dev server with the API proxied to it.

## The bundle

Users run the committed bundle in `skills/monitoring-claude-sessions/bundle/`, so every change to runtime code must ship a
rebuilt bundle in the same commit:

```bash
npm run bundle         # rebuild the bundle (deterministic, rolldown)
npm run bundle:check   # fail when the committed bundle differs from a fresh build
```

`bundle/THIRD-PARTY-NOTICES.txt` is generated with the bundle. A dependency change needs an ADR (ADR 0041).

### The native terminal files (ADR 0082)

The bundle also holds `native/<target>/` for the two pinned Windows targets (`win32-x64`, `win32-arm64`): the files of the
`@lydell/node-pty` platform package (the `.node` addons, `conpty.dll`, `OpenConsole.exe` and the JavaScript that loads them, without
the `.pdb` files). They are checked against `runtime/scripts/native-pins.json` (sha512 of the package, size and sha256 of every
binary), which is the only place to change a pin, in a reviewed commit with an update to ADR 0080. `npm run bundle` and
`npm run bundle:check` stage them from the first source that has the package:

1. the installed package in `node_modules` (`npm ci` installs only the one of the host platform);
2. the cache `node_modules/.cache/mcs-native/` of an earlier run (`npm ci` clears it);
3. the tarballs in the folder named by `MCS_NATIVE_TARBALLS`: a folder with the output of `npm pack
@lydell/node-pty-<target>@<version>`, named like `lydell-node-pty-win32-arm64-1.2.0-beta.18.tgz`. Use it for a build without network
   access (the Docker harness mounts such a folder). A folder that lacks the tarball is an error; the network is not used instead;
4. `npm pack` (network), when none of the above has it.

So a machine on x64 Windows needs the network or `MCS_NATIVE_TARBALLS` only for the arm64 package, once. A build that must not touch
the network says so: `node scripts/bundle.mjs --no-native` (no `native/` folder) or `--native-targets win32-x64` (only the named
targets). The test builds do: `npm run test:tooling` needs no network. A programmatic `buildBundle` call without a `native` option
stages the native files only when its entries include the server or the CLI entry, so a hook-only test bundle needs none.

The arm64 files are staged and hashed but no test executes them: there is no ARM64 Windows machine in the gates, so run the real
terminal suite (`npm run test:pty`) on one by hand when a machine is available.

## Running from a checkout

The launcher `skills/monitoring-claude-sessions/scripts/mcs.mjs` runs the bundle when it exists. `MCS_LAUNCHER_MODE=dev` makes it
run the checkout build (`runtime/packages/cli/dist/main.js`) instead, which needs `npm run build`. A running monitor executes the
code it started with: after a change, `status --task <slug>` shows `outdated: true`; apply it with `restart --task <slug>`.

## CI

CI is local only (ADR 0078): there is no GitHub Actions workflow and no `ci-status` branch. Before a push run `npm run ci` (add
`-- --bundle` when the bundle changed, `npm run ci:full` for the slow suites and end-to-end tests) and, for the POSIX paths, the Docker
harness `npm run docker:posix` (ADR 0065 item 4). macOS is verified by hand when a Mac is available; until then it is not verified.

## Conventions

- English in code, comments, identifiers, commit messages and docs; `README.vi.md` is the Vietnamese README.
- No personal data (names, emails, home paths, session ids, tokens) in code, tests, fixtures or docs.
- New configuration key, state rule, API route or command: see "Where to change what" in [architecture.md](architecture.md).
- Decisions go into an ADR under [decisions/](decisions/).
