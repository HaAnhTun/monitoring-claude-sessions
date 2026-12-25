# Instance isolation (4.0)

This document says what each instance owns, how its identity is checked and which test proves that one instance cannot harm
another.

Applies to: 4.x

Read next: [architecture.md](architecture.md), [data-model.md](data-model.md), [hooks.md](hooks.md), [security.md](security.md)

An instance is one server process with one workspace folder, one database, one control channel and one port. A **task instance**
watches one repository; the **user instance** is the app of one person (ADR 0001, 0091).

## Workspace layout

A task workspace is `<repo>/.claude/monitor/tasks/<slug>/` (`engine/src/workspace/paths.ts`). The workspace of the app has the
same shape at `<CAW_HOME>/instances/user/` (`engine/src/user-instance/paths.ts`).

| Path            | Content                                                               | Written by                                            |
| --------------- | --------------------------------------------------------------------- | ----------------------------------------------------- |
| `task.json`     | task identity                                                         | `init`                                                |
| `config.json`   | overrides of the shared monitor defaults                              | `init`, `configure`                                   |
| `runtime.json`  | overrides of the runtime section (optional)                           | `configure`                                           |
| `instance.json` | `instanceId`, `slug`, kind, `hooks.enabled`, versions                 | `init`, `hooks enable`, `upgrade`, `instances repair` |
| `README.md`     | notes for a person                                                    | `init`                                                |
| `state.json`    | port and pid of the running server; removed by a clean stop           | the server                                            |
| `audit/`        | change and decision log                                               | the CLI                                               |
| `data/`         | `monitor.db`, `spool/`, `backups/`, `exports/`                        | the server, the hook handler, backup                  |
| `logs/`         | runtime logs                                                          | the server                                            |
| `run/`          | control token; for the app also the browser profile of the app window | the server, the browser                               |

None of these folders or files may be a link, and the workspace must resolve inside its tasks root (`resolveWorkspace`:
`SLUG_INVALID`, `WORKSPACE_ESCAPE`, `WORKSPACE_SYMLINK`). A slug matches `^[a-z0-9][a-z0-9-]{0,47}$` and is not a reserved
device name (`shared/src/ids.ts`). Writers of one workspace are serialised by a task mutex (`engine/src/platform/mutex.ts`, ADR
0005). On Windows and Linux the operating system releases it when its holder dies; on other hosts it is a lock file that is
taken over when the process named in it is dead, with a narrow race in that takeover (UNVERIFIED on a real macOS).

The per-user folder `CAW_HOME` holds `instances/` (the app), `routes/` (the hook routes, one file per instance that takes hook
events), `hooks/` (the installed hook copy), `backups/settings/` (settings files that the hook installer replaced), `locks/`
(the mutex lock files of hosts other than Windows and Linux), `logs/` and `terminals/` (child process records of the app).

## Shared and owned

| Shared by every instance, read only                                                             | Owned by exactly one instance                                                                              |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| the runtime code (bundle), `config/defaults.json`, `runtime/defaults.json`, the Node executable | the workspace folder and its database                                                                      |
| the transcripts of the Claude home                                                              | its process, control channel name and bound port                                                           |
| installed hook entries in a settings file                                                       | its route file in `CAW_HOME/routes/` (none for an instance that reads every project, [hooks.md](hooks.md)) |

There is no global database, no global cache and no route from one instance to another.

## Identity

| Where                          | Check                                                                                                                                       | Failure                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| every command                  | slug valid, workspace inside the tasks root, no link                                                                                        | `SLUG_INVALID`, `WORKSPACE_ESCAPE`, `WORKSPACE_SYMLINK`                                           |
| reading `instance.json`        | its `slug` is the folder name                                                                                                               | `IDENTITY_MISMATCH`; `caw instances repair --task <slug>` gives a copied workspace a new identity |
| server boot                    | the `--mcs-instance=` argument is the id of the workspace                                                                                   | exit 11                                                                                           |
| opening the database           | `meta.instance_id` is the instance id                                                                                                       | exit 11, never repaired on its own                                                                |
| second server of one workspace | the control channel is taken                                                                                                                | exit 12                                                                                           |
| a `kind: "user"` workspace     | it lies in the user root                                                                                                                    | exit 17 (`boot.ts`)                                                                               |
| `stop`                         | the control channel answers with this instance id; a process is killed only after its command line proves it is the server of this instance | nothing is killed (ADR 0006)                                                                      |

## Ports and processes

A task uses the `port` of its configuration (default 8765) and the app uses 7690; a taken port makes the server try the next
`server.portScan` (19) ports. The bind is the reservation: there is no port file to clean. The control channel is a named pipe on
Windows, an abstract socket on Linux and a socket file below the temporary folder elsewhere (`shared/src/control-address.ts`,
ADR 0005). A process is never signalled because of a pid alone.

## Guarantees and the tests that prove them

The integration tests run real processes of the built runtime (`runtime/tests/isolation/`, run with `npm run test:isolation`
after a build). `T-ISO-n` is the id in the test titles.

| Guarantee                                                            | Test ids                                         | Test file                                                                                                   |
| -------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| ISO-1: A cannot read the private state of B                          | T-ISO-01, T-ISO-02                               | `runtime/packages/engine/src/workspace/paths.test.ts`                                                       |
|                                                                      | T-ISO-03, T-ISO-04 (API, stream, CLI)            | `runtime/tests/isolation/read-isolation.test.ts`                                                            |
|                                                                      | T-ISO-05 (a copied database is refused)          | `runtime/tests/isolation/db-identity.test.ts`                                                               |
| ISO-2: A cannot overwrite the configuration of B                     | T-ISO-06, T-ISO-08                               | `runtime/tests/isolation/config-write-isolation.test.ts`                                                    |
|                                                                      | T-ISO-07 (hostile key names)                     | `runtime/packages/engine/src/ops/config.test.ts`, `runtime/packages/engine/src/workspace/fsio.test.ts`      |
| ISO-3: the token totals of A exclude B                               | T-ISO-09, T-ISO-10                               | `runtime/tests/isolation/token-isolation.test.ts`                                                           |
| ISO-4: the search of A excludes B                                    | T-ISO-11, T-ISO-12                               | `runtime/tests/isolation/search-isolation.test.ts`                                                          |
| ISO-5: stopping or cleaning A does not stop B                        | T-ISO-13, T-ISO-14, T-ISO-15                     | `runtime/tests/isolation/lifecycle-isolation.test.ts`                                                       |
| ISO-6: restarting or killing A does not damage B                     | T-ISO-16, T-ISO-17                               | `runtime/tests/isolation/restart-isolation.test.ts`, `runtime/tests/isolation/data-crash-isolation.test.ts` |
| ISO-7: no conflicting port, process or state                         | T-ISO-18, T-ISO-19, T-ISO-20, T-ISO-21, T-ISO-22 | `runtime/tests/isolation/ownership-isolation.test.ts`                                                       |
| ISO-8: upgrades overwrite no user file and reach no other instance   | T-ISO-24, T-ISO-26                               | `runtime/tests/isolation/upgrade-isolation.test.ts`                                                         |
|                                                                      | T-ISO-27 (`config migrate`)                      | `runtime/packages/cli/test/config-migrate.int.test.ts`, `runtime/packages/engine/src/ops/config.test.ts`    |
| ISO-9: a hook event reaches only the instances that watch its folder | T-HK-05                                          | `runtime/tests/isolation/hook-routing-isolation.test.ts`                                                    |
| The app and the task instances do not touch each other               | cases 1 to 8                                     | `runtime/tests/isolation/user-instance-isolation.test.ts` (case 7 is in the hook routing file)              |

No test carries the id T-ISO-25 (the launcher leaves workspaces alone): the launcher has no code that reads or writes a
workspace (`skills/claude-agent-workspace/scripts/caw.mjs`), but no isolation test proves it. T-ISO-23 does not exist, because
there is one engine (ADR 0066).

## Invariants

| Invariant                                             | Proof                                                             |
| ----------------------------------------------------- | ----------------------------------------------------------------- |
| Each row of the guarantee table                       | the test file in that row                                         |
| The test set-up cleans up its own processes and ports | `runtime/tests/isolation/setup-selftest.test.ts`                  |
| A workspace is a real folder inside its tasks root    | `runtime/packages/engine/src/workspace/paths.test.ts`             |
| Tests never touch a real settings file                | `runtime/packages/engine/src/hooks/installer/settings-io.test.ts` |

## Safe to change independently

- The port defaults and `server.portScan`, with `docs/configuration.md`.
- What the logs and the diagnostics of one instance record.

## Change together

- A new file or folder in the workspace: `WORKSPACE_JSON_FILES` or `WORKSPACE_DIRS` (`engine/src/workspace/paths.ts`), the
  layout table above and a row of `config-write-isolation.test.ts`.
- The server entry names or the `--mcs-instance=` argument: `engine/src/platform/markers.ts`, the lifecycle commands and both
  runtime layouts.
- The control address: `shared/src/control-address.ts`, the server, the engine probe and `docs/platform-support.md`.
