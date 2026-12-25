# 0106 Installer migration of the legacy skill folder

Status: Accepted (CAW, 2026-12-25). Owner: rename (CAW-72). Amends 0061 (item 7, install path (b)).
Related: 0010 (hook handler), 0070 (stable hook copy), 0082 (native terminal files), 0105 (names and compatibility).

## Context

The skill folder is now `claude-agent-workspace` (ADR 0105). An install made by an older release sits in
`<skills>/monitoring-claude-sessions`, and things outside it name that path: hook entries written by older releases call
`scripts/mcs-hook.mjs` (without the file every hook event adds a `hook_non_blocking_error` line to the transcript), and MCP
registrations, `.bat` files and personal scripts call `scripts/mcs.mjs`. Leaving the old folder as it is loads two skills that
do the same thing. A running app maps the native terminal files of its skill folder: Windows lets such a folder be renamed but
not deleted.

## Decision

`install.mjs` looks at the old folder only after the new copy is in place and has passed its self-check, so the new copy never
depends on it.

### Markers and states

| State   | Detection                                                                                           | What the installer may do |
| ------- | --------------------------------------------------------------------------------------------------- | ------------------------- |
| absent  | no entry                                                                                            | nothing                   |
| ours    | real folder, `.mcs-installed.json`, `SKILL.md` named `monitoring-claude-sessions`, no checkout sign | follow `--legacy`         |
| shim    | real folder, `.caw-legacy-shim.json`, no `SKILL.md`, `scripts/` not a link                          | follow `--legacy`         |
| foreign | anything else: no marker, another name, a link or junction, a file, a checkout                      | nothing; print a warning  |

A checkout sign is `.git`, `runtime/package.json` or `.claude-plugin`; a folder that contains the source checkout, or lies
inside it, is foreign as well.

### `--legacy shim|remove|keep`

The default is `shim`; any other value is a usage error (exit 2).

- `shim`: the old folder becomes a forwarding folder with three files and **no `SKILL.md`**, so Claude Code does not load it
  as a skill: `scripts/mcs.mjs` (a copy of `compat/legacy-launcher.mjs`, which calls `run` of the new `caw.mjs` as program
  `mcs`), `scripts/mcs-hook.mjs` (a copy of `compat/legacy-hook.mjs`: the hook stub pointed at the new handler, silent, always
  exit 0) and the marker `.caw-legacy-shim.json`. A second run builds it again.
- `remove`: the old folder is deleted.
- `keep`: the old folder stays; the installer says that two skills will load.

`--uninstall` removes the new install and the forwarding folder (not with `--legacy keep`), and never an old install that was
not migrated. `--dry-run` prints the decisions and writes nothing. `--project` and `--dest` apply to their skills folder.

### Safety and rollback

1. The forwarding folder is built in a temporary sibling. The old folder is renamed to `<name>.bak-<UTC stamp>`, the new one
   renamed into place and both scripts run with `--version`. On any failure the old folder is renamed back and the run ends
   with exit 1; the new copy stays installed and `--force` retries.
2. A backup loses its `SKILL.md` first and its install marker last. A removal that fails (a running app holds files) is a
   warning and exit 0, for the backup of the old folder and for the backup of a normal `--force` reinstall. A later install
   removes leftovers that carry a backup name and one of the markers. The order for an update is stop, install, start.
3. When `config/defaults.json` or `runtime/defaults.json` of an old install differs from the release before the rename (the
   sha256 of both files at commit `12005cf`), its backup is kept without `SKILL.md` and the installer says so, with `shim` and
   with `remove`. An older release than that one also differs and is kept.
4. The installer never reads or writes a settings file. `hooks install --yes` rewrites old hook entries to the stable copy.

## Consequences

- Old hook entries, MCP registrations and scripts keep working after an update through every 5.x release (ADR 0105).
- The skill folder ships `compat/`, which is inert where it lies (the plugin cache copies it too).
- The forwarding hook is a second copy of the hook stub; a tooling test fails when the two drift. It ends without the
  top-level await of the stub, so that the file parses as ES2020.
- A removal by `--uninstall` while an app runs from the folder can still fail part way; stop the app first.
- Residual risk: a Claude Code version that reports a skills folder entry without `SKILL.md`. `--legacy remove` is the way out.

## Alternatives rejected

- **Keep the old folder with its `SKILL.md`:** two skills with the same triggers.
- **A link or junction from the old path to the new folder:** brings `SKILL.md` along, so the skill loads twice, and a later
  removal of the old path would reach into the new folder.
- **Rewrite the user's settings and MCP registrations:** the installer would edit files it does not own.
- **Stop a running app before removing a backup:** the installer never signals a process (ADR 0079).
