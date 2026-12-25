# Migrating from Session monitor

The session monitor is now part of **Claude Agent Workspace** (CAW): the same monitor, plus an app with terminals. Names that
people read changed; identifiers that old and new versions exchange did not (ADR
[0105](decisions/0105-claude-agent-workspace-names-and-compatibility.md)). Task workspaces, their databases and installed hooks
need no conversion.

## Names

| Thing | Before | Now | What still works |
|---|---|---|---|
| Product | Session monitor | Claude Agent Workspace | |
| Command | `mcs`, `scripts/mcs.mjs` | `caw`, `scripts/caw.mjs` | `mcs` and `scripts/mcs.mjs` |
| Skill and its folder | `monitoring-claude-sessions` | `claude-agent-workspace` | a forwarding folder at the old path |
| Plugin and marketplace | `session-monitor` | `agent-workspace` | a deprecated `session-monitor` entry |
| Variables | `MCS_HOME`, `MCS_LOG_LEVEL`, ... | `CAW_HOME`, `CAW_LOG_LEVEL`, ... | the `MCS_` names |
| MCP server name | `mcs-<slug>` | `caw-<slug>` for new registrations | old registrations |
| Per-user folder | `.../mcs` | the same folder | |

The old names work through every 5.x release.

## Order of an update

`caw` in this guide is short for `node "<skill folder>/scripts/caw.mjs"`, the folder being, for example,
`~/.claude/skills/claude-agent-workspace`: a `caw` command is on PATH only if `install-skill.bat` wrote `caw.cmd` for you.

**Stop, install, start.** A running app or monitor keeps executing the old code, and on Windows a running app holds files of its
skill folder.

```bash
caw status                      # the app, if you had one
caw stop                        # refuses while terminals are live; close them or add --force
caw stop --task <slug>          # each monitor task that runs
```

Before the rename the command was `mcs`: use it, or `node <old skill folder>/scripts/mcs.mjs`, for the two `stop` lines.

## Installed with `install.mjs`

From a checkout of the new version (`--dry-run` first shows every decision and writes nothing):

```bash
node install.mjs --dry-run
node install.mjs                # add --force when claude-agent-workspace is already installed
```

The installer copies the new folder, checks that it runs, and only then looks at the old folder
`<skills>/monitoring-claude-sessions` (ADR [0106](decisions/0106-installer-migration-of-the-legacy-skill-folder.md)):

| The old folder | What happens by default |
|---|---|
| was installed by this script | it becomes a forwarding folder without `SKILL.md`: old hook entries, MCP registrations and scripts keep working |
| anything else (your own copy, a link, a checkout) | it is left alone with a warning, whatever `--legacy` says; two skills may load until you remove it by hand |

For a folder this script made, `--legacy remove` deletes it instead and `--legacy keep` leaves it (an old install that stays
loads as a second skill). When `config/defaults.json` or `runtime/defaults.json` of the old install was edited, its backup
is kept (without `SKILL.md`) and the installer says where. A backup that cannot be removed because a running app holds its
files is a warning: stop the app and delete it, or let a later install do it. `--project <dir>` migrates the folder in a
project's `.claude/skills`. `install-skill.bat` runs `node install.mjs --force` on Windows.

## Installed as a plugin

The installed `session-monitor` plugin keeps loading for now. Move to the new id, with `<marketplace>` being the name you
registered the marketplace under (`session-monitor` when you followed the old instructions; a rename inside the source does not
change it):

```text
/plugin marketplace update <marketplace>
/plugin install agent-workspace@<marketplace>
/plugin uninstall session-monitor@<marketplace>
```

Until you uninstall the old one, the same skill is listed twice.

## Hooks

| Your settings entry runs | After the update |
|---|---|
| `<per-user folder>/hooks/mcs-hook.mjs` (installed by a 4.x `hooks install`) | keeps working untouched |
| `scripts/mcs-hook.mjs` in the old skill folder (older releases) | keeps working through the forwarding folder |
| a file inside a plugin cache | breaks at every plugin update, as before |

Run `caw hooks status` to see which you have. `caw hooks install --yes` rewrites old entries to the stable copy and refreshes
the copy.

**If you set `CAW_HOME`:** a hook copy installed by an older version reads only `MCS_HOME`. Run `caw hooks install --yes` once
(`hooks status` shows the copy as `stale` until then), or keep `MCS_HOME` set to the same folder.

## MCP registrations, scripts and permissions

- A registered MCP server such as `node <skills>/monitoring-claude-sessions/scripts/mcs.mjs mcp --task <slug>` keeps working through the
  forwarding folder. For a new registration run `caw mcp --task <slug> --print-config`.
- Scripts and `.bat` files that call `mcs.mjs` work: the new folder has the alias, the old path has the forwarding script.
- Look for the old path where you wrote it yourself: `~/.claude.json` and a project's `.mcp.json`, `permissions.allow` rules of
  Claude Code (the agent now runs `scripts/caw.mjs` in the new folder), desktop and Start menu shortcuts, scheduled tasks. The
  installer reads and writes none of these.

## Your data

- The per-user folder keeps its default name `mcs`; `CAW_HOME` only overrides it. Nothing is moved.
- Task workspaces (`<repo>/.claude/monitor/tasks/<slug>/`) and their databases are used as they are. A monitor started by the
  old version shows `outdated: true` in `status`; `restart --task <slug>` moves it.
- A workspace from before 4.0 still needs `caw migrate-workspace --task <slug>` (a dry run unless `--apply`).
- The app has its own workspace, `instances/user/` in the per-user folder; a task is never turned into it.
- A session is resumed in the folder it recorded. If you rename or move a project folder, its old sessions cannot be resumed
  from the app (`folder_missing`); they stay readable in the monitor.

## Environment variables

Set the `CAW_` name; while both are defined, it wins over the `MCS_` name. `caw doctor` lists the old names that are in use
(check `env.legacy-names`). The full table: [configuration.md](configuration.md#environment-variables).

## Coming from the terminal panel (MTOP)

The two settings of its `app.env` are keys of the app now:

```bash
caw config set terminal.command claude
caw config set terminal.args '["--model","opus"]'
caw restart
```

`terminal.command` takes the value of `CLAUDE_CMD`, and `terminal.args` the arguments of `CLAUDE_ARGS` as a JSON list, one
argument per element.

## Going back

1. `caw stop` and `stop --task <slug>` for what runs, then `caw autostart disable`: the Startup shortcut names the
   launcher that the next step removes.
2. `node install.mjs --uninstall` from the new checkout: it removes the new install and the forwarding folder. If
   `install-skill.bat` wrote `%LOCALAPPDATA%\Microsoft\WindowsApps\caw.cmd`, delete that file too: it names the same
   launcher.
3. Check out the release you had before and run its installer. The session monitor before this program is commit `12005cf`.

Task workspaces need no change in either direction. The old release reads `MCS_HOME` only.

## If something is off

| Symptom | Fix |
|---|---|
| Two skills are listed | a folder the installer did not make (your own copy, a link, a checkout): remove it by hand; after `--legacy keep`: `node install.mjs --force --legacy remove` |
| The old plugin shows deprecated or failed to load | the three `/plugin` commands above |
| Hook errors after removing the old folder | `caw hooks install --yes` |
| `doctor` warns `env.legacy-names` | set the `CAW_` name |
| A monitor shows `outdated: true` | `restart --task <slug>` |

More: [troubleshooting.md](troubleshooting.md).
