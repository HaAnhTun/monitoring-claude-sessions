# Install

How to install Claude Agent Workspace (CAW), check the install, update it and remove it.

Next: [quickstart.md](quickstart.md). When something fails: [troubleshooting.md](troubleshooting.md). Once it runs:
[ui-guide.md](ui-guide.md) (the pages), [data-model.md](data-model.md) (what is stored and how states are derived) and
[hooks.md](hooks.md) (optional live events; installing the program adds none).

## Requirements

- **Node.js 22.22.0 or newer** (the floor is the version in the `.nvmrc` file); the Node 24 LTS is recommended. Tested on
  22, 24 and 26. Nothing else is needed to run it: no `npm`, no compiler, no Python, no build.
- **Claude Code**, for the sessions that are monitored. The terminals of the app also need `claude` on the `PATH`.
- A browser on the same machine. The server listens on `127.0.0.1` only.

### Operating system and CPU

"Tested where" names what has run it. There is no hosted CI: the gates run on a maintainer's Windows machine
(`npm run ci`) and, for Linux, in Docker containers (`runtime/scripts/docker-posix.mjs`). The results and their dates are in
[platform-support.md](platform-support.md).

| System                                 | CPU        | Monitor          | Terminals            | Tested where                                                  |
| -------------------------------------- | ---------- | ---------------- | -------------------- | ------------------------------------------------------------- |
| Windows 10 1809 (build 17763) or newer | x64        | yes              | yes                  | local gates on Windows                                        |
| Windows 10 1809 (build 17763) or newer | arm64      | yes              | built, **never run** | unverified: no ARM64 machine                                  |
| Linux, glibc                           | x64        | yes              | no                   | Docker: Node 22, 24 and 26 (Debian)                           |
| Linux, glibc                           | arm64      | yes              | no                   | emulated Docker run: partly verified (process tests time out) |
| Linux, musl (Alpine)                   | x64        | best effort      | no                   | Docker: Node 24 (Alpine)                                      |
| macOS                                  | x64, arm64 | expected to work | no                   | **unverified**: no macOS run                                  |

On a system without the terminals the monitor works and the page says that the terminal is not supported on this system.

## Choose a way

| You want                                         | Do                                            |
| ------------------------------------------------ | --------------------------------------------- |
| Claude Code to start and watch things for you    | [the plugin](#a-claude-code-plugin)           |
| The skill in your skills folder, from a checkout | [the install script](#b-the-install-script)   |
| Only the app or the command line                 | [run from a checkout](#c-run-from-a-checkout) |

All three run the same committed program in `skills/claude-agent-workspace/bundle/`. Use one of the first two, not both:
two installs list the skill twice. Neither installs hooks nor registers an MCP server.

## A. Claude Code plugin

In Claude Code:

```text
/plugin marketplace add HaAnhTun/monitoring-claude-sessions
/plugin install agent-workspace@agent-workspace
```

The same from a terminal:

```text
claude plugin marketplace add HaAnhTun/monitoring-claude-sessions
claude plugin install agent-workspace@agent-workspace
claude plugin list --json
```

The skill is then listed as `agent-workspace:claude-agent-workspace`. Ask Claude to "start the Claude Agent Workspace" or
to "monitor my running sessions".

**Where it lands.** An installed plugin is copied to
`<Claude config folder>/plugins/cache/agent-workspace/agent-workspace/<version>/`; `installPath` in the output of
`claude plugin list --json` names it. The version is part of the path, so **the folder changes with every update**.
Anything that names the old folder must be set up again after an update: an MCP registration ([mcp.md](mcp.md)), the
autostart shortcut (`autostart enable`), a `caw.cmd` or a script of yours. Installed hooks are not affected: they run a
stable copy in the per-user folder.

Update and remove:

```text
claude plugin marketplace update agent-workspace
claude plugin update agent-workspace@agent-workspace
claude plugin uninstall agent-workspace@agent-workspace
```

The same as `/plugin ...` commands inside Claude Code. An update applies at the next start of a Claude Code session, and a
running app or monitor keeps the old code until it is restarted ([Update](#update)).

## B. The install script

```bash
git clone https://github.com/HaAnhTun/monitoring-claude-sessions claude-agent-workspace
cd claude-agent-workspace
node install.mjs --dry-run      # shows every decision, writes nothing
node install.mjs                # into <CLAUDE_CONFIG_DIR or ~/.claude>/skills/claude-agent-workspace
```

| Option                        | What it does                                                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `--project <dir>`             | install into `<dir>/.claude/skills/claude-agent-workspace`                                                                      |
| `--dest <skills dir>`         | install into `<skills dir>/claude-agent-workspace`                                                                              |
| `--force`                     | replace an install that this script made                                                                                        |
| `--dry-run`                   | print the paths and every decision, write nothing                                                                               |
| `--uninstall`                 | remove an install that this script made, and its forwarding folder                                                              |
| `--legacy shim\|remove\|keep` | what to do with the old skill folder of an earlier release (default `shim`; see [migrating](migrating-from-session-monitor.md)) |

`node install.mjs --help` prints the same. The script refuses a destination that it did not make and a destination that
overlaps the checkout; it runs the new copy once before it accepts it.

On Windows, `install-skill.bat` at the repository root runs `node install.mjs --force`, and a plain run offers to write
`caw.cmd` into `%LOCALAPPDATA%\Microsoft\WindowsApps`, so that `caw` works in any terminal.

## C. Run from a checkout

After the `git clone` above nothing has to be installed. On Windows run `start.bat` and `stop.bat`; elsewhere:

```bash
node skills/claude-agent-workspace/scripts/caw.mjs start
node skills/claude-agent-workspace/scripts/caw.mjs stop
```

## The `caw` command

In the documents, `caw <command>` stands for `node "<skill folder>/scripts/caw.mjs" <command>`, where the skill folder is
`skills/claude-agent-workspace` of a checkout, the installed copy, or the `installPath` of the plugin. A `caw` command
exists on the `PATH` only if `install-skill.bat` wrote it (or you made your own). `mcs`, the old name, still works through
every 5.x release.

## Verify the install

```bash
caw --version                   # prints "caw <version>"
caw doctor                      # checks what the app needs
```

Every failed or warned check of `doctor` prints a `fix:` line. Then follow [quickstart.md](quickstart.md).

## What is written where

| Place                                                                                                     | Written by                     | Holds                                                                                             |
| --------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------- |
| The skill folder (checkout, `skills/` copy or plugin cache)                                               | the install                    | the program; CAW does not write into it while it runs                                             |
| The per-user folder, `CAW_HOME` (default `%LOCALAPPDATA%/mcs` on Windows, `~/.local/state/mcs` elsewhere) | the app, `hooks`               | the workspace of the app (`instances/user/`), route files, the hook script copy, settings backups |
| `<repository>/.claude/monitor/tasks/<slug>/`                                                              | `init`, `configure`, a monitor | configuration, audit trail, database, logs and backups of one monitor task                        |
| `<repository>/.claude/settings.local.json` or your user settings file                                     | only `hooks install --yes`     | hook entries                                                                                      |
| The Windows Startup folder                                                                                | only `autostart enable`        | one shortcut                                                                                      |

Transcripts of Claude Code are read in place and never changed.

## Update

Running programs keep the code they started with. The order is **stop, install, start**: stop the app and every monitor
task, update the checkout or the plugin, then start again.

```bash
caw stop                        # the app; refuses while terminals are live
caw stop --task <slug>          # each monitor task that runs
```

With a checkout: `git pull`, then `node install.mjs --force` if you installed a copy. Afterwards `status` shows
`outdated: true` for anything still running the old code; `restart` fixes it. A database that an update must change is
upgraded with a backup first ([operations.md](operations.md#upgrade)).

## Upgrading from earlier releases

- **From a release under the old names (3.x, or 4.0 before the rename):** [migrating-from-session-monitor.md](migrating-from-session-monitor.md).
- **From the Python engine, or any workspace made before 4.0:** the program is Node only now, and it reads JavaScript
  regular expressions only. Convert each task workspace once, with a dry run first:

```bash
caw stop --task <slug>
caw migrate-workspace --task <slug>            # dry run: shows what would change, writes nothing
caw migrate-workspace --task <slug> --apply    # backs up to data/backups/ first, then converts
```

`migrate-workspace --all` converts every workspace of a repository, and needs `--apply --yes` to write.

## Offline use

The program makes no outbound network request: it reads local files and serves `127.0.0.1`. Nothing has to be downloaded
after the install. Getting the files (the plugin marketplace, `git clone`, `git pull`) is what needs the network.

## Uninstall

Stop what runs, undo what you turned on, then remove the files: the steps and the places that keep data are in
[operations.md](operations.md#uninstall).
