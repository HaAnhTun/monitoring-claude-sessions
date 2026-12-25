# Troubleshooting

The same table ships to agents as `skills/claude-agent-workspace/reference/troubleshooting.md`; keep both in step.
Platform-specific results: [platform-support.md](platform-support.md).

Start with `doctor [--task <slug>]`. It checks Node, the runtime (bundle integrity) and the Claude home; without a task it
checks what the app needs (`claude`, the terminal, the port, its workspace); with a task, the transcripts folder, the
configuration, the port, the workspace, the database and whether a running monitor is outdated. Every
failed or warned check prints a `fix:` line. All commands below run through the launcher
`node "<skill dir>/scripts/caw.mjs" <command>` (written `caw` in the rows about the app).
Without `--task`, `--repo` or `--root`, the commands `start`, `stop`, `restart`, `status`, `serve`, `verify`, `doctor`,
`check`, `events` and `wait` act on the app.

| Symptom | Cause | Fix |
|---|---|---|
| `ERROR: Node >= 22.22.0 is required` | Node is too old | install a current Node LTS (24 recommended) |
| `ERROR: no runtime found` | the skill folder has no `bundle/` (incomplete copy) | reinstall the skill (plugin or `install.mjs`); in a source checkout run `npm ci && npm run build` in `runtime/` |
| `start` says the server did not become healthy | invalid configuration, port range busy, start timeout | `check --task <slug>`; `doctor --task <slug>`; run `serve --task <slug>` in the foreground to see the error; read `logs/boot.log` of the workspace |
| `start` reports a monitor that already runs | one monitor per task | use that URL, or `stop --task <slug>` first; `instances list` shows every task |
| Port already in use | another program holds the port | the next free port is used automatically and printed; `server.portScan` sets how many are tried |
| `invalid regex ... this looks like Python regex syntax` | a workspace from before 4.0, or a pattern in the old syntax | `migrate-workspace --task <slug>` (dry run), then `--apply`; or rewrite the pattern in JavaScript syntax |
| `invalid regex (Invalid character class)` | `-` or another class syntax character unescaped inside `[...]` under the `v` flag | `[a-z\-]` or move `-` out of the class |
| `migrate-workspace` refuses | the monitor of that task runs, or a pattern cannot be translated exactly | `stop --task <slug>` first; a blocked pattern is named by position: rewrite it by hand with `configure` |
| Empty session list | no rule matched, window too short, wrong repository, transcripts folder not found | `discover` shows recent sessions and their first prompt; adjust `session_rules`, `"scope": "any"`, `window_hours`, `repo` or `transcripts_dir` |
| `transcripts.dir` warning in `doctor` | no Claude Code session ran in this repository yet, or another config folder is used | run a session in the repository, set `CLAUDE_CONFIG_DIR` the way Claude Code uses it, or set `transcripts_dir` |
| A finished job shows `IDLE` | a transcript cannot prove completion | `IDLE` is the honest answer; only external evidence completes a session: a finished daemon job, or a finished attempt when `chain_log` and `attempts` are configured |
| A session shows `UNKNOWN` | no readable records, or a tool call pending longer than `pending_tool_grace_seconds` | look at its last events; raise the grace for known long tools |
| Tool calls are missing or named `unknown`, and the error list holds `PERSIST_FAILED` | an earlier version could not store a long tool summary and dropped the record | stop the monitor, run `db reimport --task <slug>` (a dry run; for the app `db reimport --user`), then again with `--yes`, then `start --task <slug>` (for the app `start`): the transcripts still on disk are read again. A file above `import.backfillMaxBytes` is counted apart and left as it is (a second read would skip its middle); set the limit above its size first to include it |
| Token numbers marked partial | the token scan of a large file has not reached the end | it converges on later reads; very large files stay unavailable (`limits.usage_max_mb`) |
| `status` shows `outdated: true` | the skill was updated after the monitor started | `restart --task <slug>` |
| 403 from the page | it was opened through another host name (proxy, tunnel, LAN address) | open `http://127.0.0.1:<port>`; never forward the port |
| `instances list` shows two tasks with the same identity | a workspace was copied or renamed | `instances repair --task <slug>` (dry run), then `--yes` with the monitor stopped |
| `stop` says nothing was stopped | the recorded process is gone or is not this monitor | nothing was killed; `status --task <slug>` and `instances list` show what is left (for the app `status`) |
| `start` says the app will not start from an elevated (Administrator) terminal | the shell is elevated, so every Claude session of the app would run as Administrator | run `start` in a normal terminal; `--allow-elevated` accepts it (every session then runs as Administrator); `doctor` reports it as `app.elevated`. An account that is always elevated (UAC off) needs the option, and autostart fails at sign-in for it |
| No system notification although a session needs you | the setting is off (the default) or the browser blocks it; Windows Focus Assist ("Do not disturb") keeps the toast in the notification center; a hidden or covered window, an app window too, is slowed or frozen by the browser | Settings, Display preferences, card Attention: turn it on and press "Allow notifications"; look in the notification center and at Focus Assist; keep the window open. The tab title, the tab icon and the "Needs you" strip work without it; a script uses `wait` |
| The sessions of the workspace are gone after a restart | sessions end with the app; only the conversations are kept, and nothing starts by itself | open the app: the banner over the project list offers "Restore all"; `status` shows the `restore:` line; `terminal.restore` must be `ask` |
| `doctor` warns `app.restore`, or no restore is offered | `data/terminal-restore.json` of the app is damaged, cannot be read or was written by a newer version | a damaged file is kept as `.bad` and replaced at the next start; for a newer file update the product, or delete that file |
| `term` exits 26 (denied) | control is off or paused, the grant ended, or a person took the session over | a person turns control on in the app window and creates a grant (chip "Agent control"); grants end with the app |
| `term` exits 2 with `this command needs a grant` | `CAW_GRANT` is not set in that shell: a usage error, not a refusal of the app | a person creates a grant in the app window; put its secret into the environment as `CAW_GRANT` |
| `term` exits 28 with `settings: changed_since_grant` | a settings file of a granted folder, or your user settings, changed after the grant was made | create a new grant; it takes the files as they are then |
| `term new` or `term prompt` exits 28 (`spawn_launch_unsafe`) although nothing changed | a new session of that folder would start without permission prompts (the same judgement covers every typed prompt): a flag in `terminal.args`, a permissive or unreadable settings file (the user's, or the folder's `.claude/settings.json` or `settings.local.json`), or no mode named at all (then `claude` starts in `auto`) | the message names the cause, such as `(settings.project: permissive_mode)`: `settings.project` and `settings.local` are the two files of the folder. Set `manual` or `plan` as the default mode in whichever settings file names the other one, project files included (with no mode named anywhere, in your user settings), repair a file that cannot be read, take a permissive flag out of `terminal.args`; then create a new grant. The tick for sessions that skip permission prompts (it covers prompts too) is offered only when `terminal.args` or the user settings already make new sessions start without prompts, or turn hooks off |
| `term new` exits 28 with `hooks_disabled`, `bare_flag` or `safe_mode_flag` | hooks are off (`disableAllHooks` in a settings file, or `--bare` or `--safe-mode` in `terminal.args`), so the new session cannot be held to its settings | the message names the cause, such as `(settings.project: hooks_disabled)` or `(terminal.args: safe_mode_flag)`: `settings.user` is your own settings file, `settings.project` and `settings.local` are `.claude/settings.json` and `.claude/settings.local.json` of the folder. Remove `disableAllHooks` from the named file, or take the flag out of `terminal.args` and restart the app; then create a new grant |
| The app says terminals are not supported on this system | the terminal needs Windows 10 build 17763 or newer on x64 or arm64, and its two native files in `bundle/native/` | monitoring works on every system; `doctor --user` says why (`app.pty`, `app.windows`); on a supported Windows, reinstall |
| `stop` or `restart` of the app exits 3 (`TERMINALS_LIVE`) | terminal sessions are live and stopping the app ends them | close them in the page first, or repeat with `--force` when you accept that they end |
| The page says "Access link needed" | no sign-in, or it is over: the credential lasts 24 hours (12 hours without use) and ends with every restart of the app; a login link is valid once, for 120 seconds | run `caw open` (or `start.bat`); `caw open --print` shows the link instead of opening the browser; a sign-in at Windows start (autostart) opens no browser |
| `doctor` says `app.claude` was not found, or a terminal does not start | `claude` is not on the PATH of the app, or `terminal.command` names a program that cannot be started (only `.exe`, `.com`, `.cmd` and `.bat`) | `caw config set terminal.command <path to claude>`, then `caw restart`; an npm `claude.cmd` shim works, but an argument with a character that `cmd.exe` reads is refused |
| `status` shows `port: 7690 was busy; using 7691` | another program holds port 7690 | use the address that is shown, or set a free port with `caw config set server.port <number>` and `caw restart` |
| The app does not start at sign-in, or the wrong copy starts | the Startup shortcut names an old or another launcher (`doctor --user`: `app.autostart`) | `caw autostart enable` rewrites it; `caw autostart disable` removes it |
| Two skills are listed, the old `monitoring-claude-sessions` and `claude-agent-workspace` | the old folder was not made by `install.mjs` (your own copy, a link, a checkout), or `--legacy keep` left an install it made | a folder the installer did not make: remove it by hand (`--legacy remove` leaves it); one it made: `node install.mjs --force --legacy remove` |
| The plugin `session-monitor` shows as deprecated or failed to load | the plugin is now `agent-workspace` | update the marketplace, install `agent-workspace`, uninstall `session-monitor`: the steps are in [the migration guide](migrating-from-session-monitor.md) |
| `doctor` warns `env.legacy-names` | a variable is still set under its old `MCS_` name | set the `CAW_` name instead; the old one works through every 5.x release |

Logs: each workspace has `logs/boot.log` and `logs/runtime.log`; the workspace of the app is `instances/user/` in the
per-user folder (`CAW_HOME`), and `status` shows its `logs:` folder. `CAW_LOG_LEVEL=debug` (or `start --log-level debug`) adds
detail; `CAW_DEBUG=1` adds stacks to launcher and CLI errors (the old `MCS_` names still work). Logs are designed to hold no transcript text; still read a log
before you share it.

With `app.openAppWindow` the app window has a browser profile of its own, `run/browser-profile` in the workspace of the app.
The browser sets no size limit for it: delete the folder while the app is stopped when it has grown large.
