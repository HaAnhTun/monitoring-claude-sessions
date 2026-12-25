# Development

The repository holds tools only: no task workspaces, no transcripts, no project data. Task workspaces
(`<repo>/.claude/monitor/tasks/`) belong to the monitored project. Read [architecture.md](architecture.md) first.

Applies to: 4.x

Read next: [architecture.md](architecture.md), [testing.md](testing.md), [the contributing guide](../CONTRIBUTING.md)

## Setup

Node 22.22 or newer (24 recommended). All development happens in the npm workspace `runtime/`:

```bash
cd runtime
npm ci
npm run build          # tsc -b for every package, the Vite build of the web UI, the build stamp
```

## Repository layout

| Path                                 | Content                                                                                         |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `runtime/`                           | the npm workspace: all sources, tests and build scripts                                         |
| `runtime/packages/`                  | `shared`, `engine`, `server`, `cli`, `web` and `testkit` ([architecture.md](architecture.md))   |
| `runtime/tests/`                     | the suites that cross packages: isolation, resilience, security, tooling                        |
| `runtime/scripts/`, `runtime/bench/` | build, check, release and benchmark scripts                                                     |
| `skills/claude-agent-workspace/`     | what a user gets: `SKILL.md`, `reference/`, the launcher `scripts/`, `bundle/` and the defaults |
| `.claude-plugin/`                    | the plugin and marketplace manifests                                                            |
| `install.mjs`, `*.bat`               | the install script and the Windows shortcuts                                                    |
| `schemas/`                           | JSON Schemas generated from the contracts of `shared` (`npm run schemas`)                       |
| `docs/`                              | documents, decision records (`decisions/`) and the pictures of the READMEs (`images/`)          |

## Names

The product is Claude Agent Workspace (CAW), its command `caw` (alias `mcs`), its skill folder `claude-agent-workspace`. The npm
packages keep the scope `@mcs/*`, and some identifiers keep `mcs` on purpose (bundle file names, control channel, per-user folder);
the list is in ADR [0105](decisions/0105-claude-agent-workspace-names-and-compatibility.md). A text that names the command goes
through `CLI_NAME` of `@mcs/shared`; a runtime environment variable is named `CAW_<NAME>`.

## Tests and checks

[testing.md](testing.md) describes the layers, the test ids and the flaky-test rules. The visual system of the web UI and its
screenshot harness are in [design-system.md](design-system.md).

| Command (in `runtime/`)                                          | What it runs                                                                                                                                                            |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`                                                       | the unit, web, integration, isolation, resilience and security projects (needs `npm run build` first)                                                                   |
| `npm run test:unit`                                              | unit and web tests only, from the TypeScript sources (no build needed)                                                                                                  |
| `npm run test:tooling`                                           | repository rules: plugin layout, launcher, install script, bundle, documents, the local CI script, environment variables. **Not part of `npm run ci`**: run it yourself |
| `npm run test:pty`                                               | the real-terminal tests (Windows; `SKIPPED` elsewhere)                                                                                                                  |
| `npm run test:pty:soak`                                          | the same, three times in a row, to catch flaky terminals                                                                                                                |
| `npm run test:slow`                                              | the slow suites                                                                                                                                                         |
| `npm run test:e2e`                                               | Playwright end-to-end tests of the web UI                                                                                                                               |
| `npm run test:e2e:terminal`                                      | the browser run with real terminals (Windows with Chrome)                                                                                                               |
| `npm run bench:terminal`                                         | the terminal budgets (`-- --report-only` to print without judging)                                                                                                      |
| `npm run gate:clean -- --out <folder outside the repository>`    | every gate on a clean worktree of the commit, with a report                                                                                                             |
| `npm run lint`, `npm run typecheck`, `npm run format:check`      | ESLint, TypeScript, Prettier                                                                                                                                            |
| `npm run check:deps`, `npm run check:docs`, `npm run docs:check` | the dependency policy (ADR 0041), the documents, the generated tables and command lines                                                                                 |
| `npm run docs:gen`                                               | rewrites the generated tables of `docs/` and `reference/commands.md` of the skill (after a change of a command, a key or a variable)                                    |
| `npm run panels`, `npm run panels:check`                         | copy the definitions of the built-in panels into `@mcs/shared` (run after a change of `panels-registry/`), or fail when that file is behind                             |
| `npm run customize`, `npm run customize:check`                   | write the guide, the home documents and the example wireframes from their sources, or fail when a committed one differs                                                 |
| `npm run evals:paper`, `npm run evals:live`                      | opt-in runs of a real `claude` against the guide: they cost money, need `CAW_REAL_CLAUDE=1` and a Claude config folder made only for them; no gate runs them            |
| `npm run schemas:check`                                          | the generated JSON Schemas and `docs/api/reference.md` are current (`npm run schemas` regenerates)                                                                      |
| `npm run ci`                                                     | every gate in a fixed order with a result table (`npm run ci:full` adds the slow suites and e2e)                                                                        |
| `npm run docker:posix`                                           | the gates in throw-away Linux containers (Node 22, 24, 26, Alpine, arm64 emulation); needs Docker                                                                       |

Tests use temporary folders and synthetic Claude homes from `packages/testkit`, never the real `~/.claude`. Ports in tests stay in
18000-18999.

`npm run dev` runs the server from the TypeScript sources and the Vite dev server with the API proxied to it.

## The bundle

Users run the committed bundle in `skills/claude-agent-workspace/bundle/`, so every change to runtime code must ship a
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

The launcher `skills/claude-agent-workspace/scripts/caw.mjs` runs the bundle when it exists. `CAW_LAUNCHER_MODE=dev` makes it
run the checkout build (`runtime/packages/cli/dist/main.js`) instead, which needs `npm run build`; `scripts/mcs.mjs` is an alias
of it. From a checkout, `start.bat` and `stop.bat` at the repository root run `caw start` and `caw stop`. A running monitor or
app executes the code it started with: after a change, `status` shows `outdated: true`; apply it with `restart` (with
`--task <slug>` for a task). Restarting the app ends its terminals.

## CI

CI is local only (ADR 0078): there is no GitHub Actions workflow and no `ci-status` branch. Before a push run `npm run ci` (add
`-- --bundle` when the bundle changed, `npm run ci:full` for the slow suites and end-to-end tests), `npm run test:tooling`, and, for the POSIX paths, the Docker
harness `npm run docker:posix` (ADR 0065 item 4). macOS is verified by hand when a Mac is available; until then it is not verified.

The harness copies a clean source tree into throw-away containers and runs the gates there as an unprivileged user; it mounts no
folder of the host and removes only the containers of its own run. `--targets`, `--platform`, `--quick`, `--bundle` and
`--smoke` narrow or extend it (`runtime/scripts/docker-posix.mjs`).

## Releasing

A release is done by the maintainer on a clean checkout. Nothing here publishes anything by itself.

1. Set the version: `node scripts/set-version.mjs <version>` writes every `package.json` and the plugin manifests, then
   `npm install --package-lock-only --offline` updates the lockfile.
2. Move the `Unreleased` notes of [the changelog](../CHANGELOG.md) under the version and its date.
3. `npm run schemas`, `npm run docs:gen` and `npm run bundle` (the bundle also writes the third-party notices); commit.
4. `npm run release-check -- --out <file outside the repository>` runs the release steps in order and writes a report.
   `npm run release-check -- --list` names them: the strict CI run, the slow suites, the browser tests, the documents, the
   bundle, the scans for private data in the tree and in the history (`npm run scan:private`), a clean clone and a plugin
   install. `--with-docker` and `--with-install` add the opt-in steps. A skipped required step ends with exit 3.
5. Tag the commit and push the branch and the tag.

## Conventions

- English in code, comments, identifiers, commit messages and docs; `README.vi.md` is the Vietnamese README.
- No personal data (names, emails, home paths, session ids, tokens) in code, tests, fixtures or docs.
- New configuration key, state rule, API route or command: see "Where to change what" in [architecture.md](architecture.md).
- Decisions go into an ADR under [decisions/](decisions/).

## Invariants

| Invariant                                                   | Proof                                                            |
| ----------------------------------------------------------- | ---------------------------------------------------------------- |
| The committed bundle equals a fresh build                   | `npm run bundle:check`; `runtime/tests/tooling/bundle.test.ts`   |
| Exact pins, and every import is declared                    | `npm run check:deps`; `runtime/tests/tooling/check-deps.test.ts` |
| No Python in the repository                                 | `runtime/tests/tooling/python-free.test.ts`                      |
| One licence text, at the root and in the skill folder       | `runtime/tests/tooling/license-files.test.ts`                    |
| The documents name files that exist and commands that exist | `npm run check:docs`, `npm run docs:check`                       |

## Safe to change independently

- A script of `runtime/scripts/` that no gate calls.
- The pictures of `docs/images/`, within the limits of `runtime/tests/tooling/publication-documents.test.ts`.

## Change together

- Runtime code and the bundle, in one commit.
- A contract of `shared`, `schemas/` and `docs/api/reference.md` (`npm run schemas`).
- A command or a configuration key, the generated tables (`npm run docs:gen`) and the documents that teach it.
- `README.md` and `README.vi.md`.
