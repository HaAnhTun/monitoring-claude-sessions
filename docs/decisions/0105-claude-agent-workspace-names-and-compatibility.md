# 0105 Claude Agent Workspace: names and the compatibility rule

Status: Accepted (CAW, 2026-12-25). Owner: rename (CAW-64). Amends 0061 (skill, plugin and marketplace names), 0062 (launcher name)
and 0060 (MCP server name).
Related: 0010 (hook handler), 0041 (packages), 0070 (stable hook copy), 0079, 0115 (session marker).

## Context

The session monitor and the terminal panel are one product, Claude Agent Workspace (CAW). The old names sit in two kinds of place:
text that a person reads, and identifiers that two versions of the product exchange or that sit in a user's file (settings entries,
route files, task workspaces, scripts). After an update an old and a new version meet: a new CLI controls a monitor started by the
old bundle, an old hook copy writes for a new server, a rollback runs old code against new files.

The plugin id could not take the product name. Probed with Claude Code 2.1.289 under a temporary `CLAUDE_CONFIG_DIR`:
`claude plugin validate` rejects a plugin named `claude-agent-workspace` ("is reserved: it passes as one of Anthropic's own"; a
third party's plugin name cannot start with `claude-`). A plugin `agent-workspace` holding a skill named `claude-agent-workspace`
passes `--strict` and installs. Renaming the plugin inside an already registered marketplace leaves the installed old plugin as
`failed to load` until it is uninstalled.

## Decision

A name that people read changes. An identifier that old and new versions exchange, or that sits in a user's file, keeps its name.

### Names

| Thing                     | Before                       | After                              | Compatibility                                   |
| ------------------------- | ---------------------------- | ---------------------------------- | ----------------------------------------------- |
| Product                   | Session monitor              | Claude Agent Workspace             | none needed                                     |
| CLI                       | `mcs`, `scripts/mcs.mjs`     | `caw`, `scripts/caw.mjs`           | `mcs` and `scripts/mcs.mjs` stay as aliases     |
| Skill id and folder       | `monitoring-claude-sessions` | `claude-agent-workspace`           | a forwarding folder at the old path (installer) |
| Plugin and marketplace id | `session-monitor`            | `agent-workspace`                  | the old plugin is uninstalled by the user       |
| MCP server name           | `mcs-<slug>`                 | `caw-<slug>` for new registrations | old registrations keep working                  |
| Runtime variables         | `MCS_*`                      | `CAW_*`                            | `MCS_*` still read                              |

The internal npm scope `@mcs/*` stays: the packages are private and no user sees the name.

### Environment variables

1. A runtime variable is named `CAW_<NAME>`. The registry (`shared/src/env.ts`) gives a renamed one the legacy name `MCS_<NAME>`.
   Test and development variables keep their names.
2. A reader takes the first name that is **defined**, `CAW_` before `MCS_`, whatever its value: a bad `CAW_` value never falls back
   (`shared/src/protocol/env-names.ts`). A relative or empty `CAW_HOME` therefore selects the default folder, not `MCS_HOME`.
3. The hook switch is the one exception: a handler does nothing when **either** `CAW_HOOK_DISABLE` or `MCS_HOOK_DISABLE` is `1`.
4. Whoever builds the environment of a child sets **both** spellings, because a hook copy installed by an older version reads only
   the `MCS_` one.
5. `CLAUDE_CONFIG_DIR` is Claude Code's own and is unchanged. Variables that only ever had a `CAW_` name have no legacy name.

### Frozen identifiers: never renamed by a sweep

| Identifier                                                                                                                                | Why                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `--mcs-hook`                                                                                                                              | ownership of the entries in users' settings files                         |
| `--mcs-instance=<id>`, server entry suffixes `/mcs-server.mjs` and `/packages/server/dist/main.js`                                        | process identity: `stop` of one version finds a monitor of another        |
| control address (`\\.\pipe\mcs-<id>`, the abstract and file socket forms)                                                                 | same                                                                      |
| mutex names `mcs-<task, bootstrap or settings>-<16 hex>`                                                                                  | old and new CLI must exclude each other                                   |
| headers `x-mcs-instance`, `X-MCS-Request`, `X-MCS-Runtime`                                                                                | clients and servers of different versions                                 |
| `mcs.cli/1`, `mcs.export/1`, `mcs.mcp/1`, `mcs.diagnostics/1`, `db_format = mcs-monitor-db`, the host of every schema `$id`               | consumers parse them                                                      |
| `mcs.ui.v3` (browser storage key)                                                                                                         | preferences survive an update                                             |
| `mcs-cli.mjs`, `mcs-server.mjs`, `mcs-hook.mjs`, `.mcs-build.json`, the stub `scripts/mcs-hook.mjs`, the copy `<home>/hooks/mcs-hook.mjs` | installed hook entries and code stamps name them                          |
| the default per-user folder name `mcs`                                                                                                    | installed hook entries name `<home>/hooks/mcs-hook.mjs`; nothing is moved |
| `.mcs-installed.json`                                                                                                                     | recognised as an install of an older version                              |
| hook envelope version 1, the route files `routes/<id>.json`, the spool format                                                             | an old handler copy writes for a new server                               |

A test (`tests/tooling/wire-identifiers.test.ts`, to be written with the rename guards) pins these literals and names this ADR when
it fails.

### Deprecation

`MCS_*` runtime names, the `mcs` alias, `scripts/mcs.mjs`, the forwarding folder and the recognition of `.mcs-installed.json` stay
through every 5.x release. Nothing warns at run time (hook and MCP output must stay silent, `--json` output is data); `doctor`
reports legacy variable names. Removing one needs an ADR and a major version.

## Consequences

- Existing task workspaces, databases, running monitors and installed hooks need no data migration. `status` shows `outdated` and
  `restart` moves a monitor.
- A hook copy installed before this change reads only `MCS_HOME`. A person who sets `CAW_HOME` runs `hooks install --yes` once
  (it refreshes the copy; `hooks status` shows it as `stale`) or sets `MCS_HOME` to the same folder.
- A tool that lays one variable over an environment that already holds both spellings must set or delete both.
- The rename lands in steps; each keeps the gates green. A name in the table that still shows the old value in the code has not had
  its step yet.
