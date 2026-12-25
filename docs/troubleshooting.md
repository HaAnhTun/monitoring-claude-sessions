# Troubleshooting

The same table ships to agents as `skills/monitoring-claude-sessions/reference/troubleshooting.md`; keep both in step.
Platform-specific results: [platform-support.md](platform-support.md).

Start with `doctor [--task <slug>]`. It checks Node, the runtime (bundle integrity), the Claude home and, with a task, the
transcripts folder, the configuration, the port, the workspace, the database and whether a running monitor is outdated. Every
failed or warned check prints a `fix:` line. All commands below run through the launcher
`node "<skill dir>/scripts/mcs.mjs" <command>`.

| Symptom | Cause | Fix |
|---|---|---|
| `ERROR: Node >= 22.22.0 is required` | Node is too old | install a current Node LTS (24 recommended) |
| `ERROR: no runtime found` | the skill folder has no `bundle/` (incomplete copy) | reinstall the skill (plugin or `install.mjs`); in a source checkout run `npm ci && npm run build` in `runtime/` |
| `start` says the server did not become healthy | invalid configuration, port range busy, start timeout | `check --task <slug>`; `doctor --task <slug>`; run `serve --task <slug>` in the foreground to see the error; read `logs/boot.log` of the workspace |
| `start` reports a monitor that already runs | one monitor per task | use that URL, or `stop` first; `instances list` shows every task |
| Port already in use | another program holds the port | the next free port is used automatically and printed; `server.portScan` sets how many are tried |
| `invalid regex ... this looks like Python regex syntax` | a workspace from before 4.0, or a pattern in the old syntax | `migrate-workspace --task <slug>` (dry run), then `--apply`; or rewrite the pattern in JavaScript syntax |
| `invalid regex (Invalid character class)` | `-` or another class syntax character unescaped inside `[...]` under the `v` flag | `[a-z\-]` or move `-` out of the class |
| `migrate-workspace` refuses | the monitor of that task runs, or a pattern cannot be translated exactly | `stop --task <slug>` first; a blocked pattern is named by position: rewrite it by hand with `configure` |
| Empty session list | no rule matched, window too short, wrong repository, transcripts folder not found | `discover` shows recent sessions and their first prompt; adjust `session_rules`, `"scope": "any"`, `window_hours`, `repo` or `transcripts_dir` |
| `transcripts.dir` warning in `doctor` | no Claude Code session ran in this repository yet, or another config folder is used | run a session in the repository, set `CLAUDE_CONFIG_DIR` the way Claude Code uses it, or set `transcripts_dir` |
| A finished job shows `IDLE` | a transcript cannot prove completion | `IDLE` is the honest answer; only external evidence completes a session: a finished daemon job, or a finished attempt when `chain_log` and `attempts` are configured |
| A session shows `UNKNOWN` | no readable records, or a tool call pending longer than `pending_tool_grace_seconds` | look at its last events; raise the grace for known long tools |
| Tool calls are missing or named `unknown`, and the error list holds `PERSIST_FAILED` | an earlier version could not store a long tool summary and dropped the record | stop the monitor, run `db reimport --task <slug>` (a dry run; for the app `db reimport --user`), then again with `--yes`, then `start`: the transcripts still on disk are read again. A file above `import.backfillMaxBytes` is counted apart and left as it is (a second read would skip its middle); set the limit above its size first to include it |
| Token numbers marked partial | the token scan of a large file has not reached the end | it converges on later reads; very large files stay unavailable (`limits.usage_max_mb`) |
| `status` shows `outdated: true` | the skill was updated after the monitor started | `restart --task <slug>` |
| 403 from the page | it was opened through another host name (proxy, tunnel, LAN address) | open `http://127.0.0.1:<port>`; never forward the port |
| `instances list` shows two tasks with the same identity | a workspace was copied or renamed | `instances repair --task <slug>` (dry run), then `--yes` with the monitor stopped |
| `stop` says nothing was stopped | the recorded process is gone or is not this monitor | nothing was killed; `status` and `instances list` show what is left |
| `start` says the app will not start from an elevated (Administrator) terminal | the shell is elevated, so every Claude session of the app would run as Administrator | run `start` in a normal terminal; `--allow-elevated` accepts it (every session then runs as Administrator); `doctor` reports it as `app.elevated`. An account that is always elevated (UAC off) needs the option, and autostart fails at sign-in for it |
| No system notification although a session needs you | the setting is off (the default) or the browser blocks it; Windows Focus Assist ("Do not disturb") keeps the toast in the notification center; a hidden or covered window, an app window too, is slowed or frozen by the browser | Settings, Display preferences, card Attention: turn it on and press "Allow notifications"; look in the notification center and at Focus Assist; keep the window open. The tab title, the tab icon and the "Needs you" strip work without it; a script uses `wait` |
| The sessions of the workspace are gone after a restart | sessions end with the app; only the conversations are kept, and nothing starts by itself | open the app: the banner over the project list offers "Restore all"; `status` shows the `restore:` line; `terminal.restore` must be `ask` |
| `doctor` warns `app.restore`, or no restore is offered | `data/terminal-restore.json` of the app is damaged, cannot be read or was written by a newer version | a damaged file is kept as `.bad` and replaced at the next start; for a newer file update the product, or delete that file |
| `term` exits 26 (denied) | control is off or paused, the grant ended, or a person took the session over | a person turns control on in the app window and creates a grant (chip "Agent control"); grants end with the app |
| `term` exits 2 with `this command needs a grant` | `CAW_GRANT` is not set in that shell: a usage error, not a refusal of the app | a person creates a grant in the app window; put its secret into the environment as `CAW_GRANT` |
| `term` exits 28 with `settings: changed_since_grant` | a settings file of a granted folder, or your user settings, changed after the grant was made | create a new grant; it takes the files as they are then |
| `term new` or `term prompt` exits 28 (`spawn_launch_unsafe`) although nothing changed | a new session of that folder would start without permission prompts (the same judgement covers every typed prompt): a flag in `terminal.args`, a permissive or unreadable settings file (the user's, or the folder's `.claude/settings.json` or `settings.local.json`), or no mode named at all (then `claude` starts in `auto`) | the message names the cause, such as `(settings.project: permissive_mode)`: `settings.project` and `settings.local` are the two files of the folder. Set `manual` or `plan` as the default mode in whichever settings file names the other one, project files included (with no mode named anywhere, in your user settings), repair a file that cannot be read, take a permissive flag out of `terminal.args`; then create a new grant. The tick for sessions that skip permission prompts (it covers prompts too) is offered only when `terminal.args` or the user settings already make new sessions start without prompts, or turn hooks off |
| `term new` exits 28 with `hooks_disabled`, `bare_flag` or `safe_mode_flag` | hooks are off (`disableAllHooks` in a settings file, or `--bare` or `--safe-mode` in `terminal.args`), so the new session cannot be held to its settings | the message names the cause, such as `(settings.project: hooks_disabled)` or `(terminal.args: safe_mode_flag)`: `settings.user` is your own settings file, `settings.project` and `settings.local` are `.claude/settings.json` and `.claude/settings.local.json` of the folder. Remove `disableAllHooks` from the named file, or take the flag out of `terminal.args` and restart the app; then create a new grant |

Logs: each workspace has `logs/boot.log` and `logs/runtime.log`. `MCS_LOG_LEVEL=debug` (or `start --log-level debug`) adds
detail; `MCS_DEBUG=1` adds stacks to launcher and CLI errors. Logs are designed to hold no transcript text; still read a log
before you share it.
