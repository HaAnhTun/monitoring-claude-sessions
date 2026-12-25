# Session restore

The sessions of the workspace end when the app stops. After a stop, a restart, an update or a reboot the app remembers which conversations were open and offers
to resume them with `claude --resume`. Only the conversation comes back: a command that was running when the session ended is lost. Nothing starts by itself.
The decision: [ADR 0113](decisions/0113-restore-by-resume.md).

## What you see

- A banner over the project list, "N sessions were open", with how the last run ended (stopped, restarted, upgraded, ended by the system, or not shut down
  cleanly), and the buttons "Restore all" and "Dismiss". Dismiss hides the banner; the rows stay.
- Inside each folder, one dimmed row per conversation, "not running", with "Restore" and "Forget". A row that cannot come back says why (the transcript is
  gone, the folder is missing or unknown, or the session is open in another program; where a copy is possible the button is "Resume a copy"). For the first
  30 seconds a row may say "checking" while the transcript is read.
- "Restore all" resumes one after another, 400 ms apart (`terminal.restoreSpacingMs`), and stops at the limit of sessions (`terminal.maxSessions`).

Each restore is the ordinary resume of the app: the folder comes from the database, the arguments from `terminal.args`, and your click in the signed-in page is
the only trigger. There is no restore command for the CLI, the MCP server or the skill.

`caw status` has a `restore:` line with the number of conversations and how the last run ended, and `caw doctor` has the check `app.restore`.

## What is stored

`data/terminal-restore.json` in the folder of the app holds ids and times only: for each conversation its session id, the folder it was started in and two
times. Never output, a prompt, a title, a token, an argument or the environment. The folder is shown, never used to start anything.

- At most 64 entries, each kept for 14 days after it was last seen.
- A clean end of a session (`/exit`, exit code 0) or stopping it in the app removes its entry; a crash or another exit code keeps it.
- A damaged file is kept once as `.bad` and replaced. A file written by a newer version is never overwritten: restore is then unavailable and `caw doctor`
  warns.
- The file is requested with mode 0600, which does nothing on Windows, where the access list of your profile applies.
- Any process of your account can write the file. It can add a row; it cannot choose a folder or a command, and each resume needs your click.

## Turning it off

`caw configure --user --set 'terminal.restore="off"' --reason "<why>"`, then restart the app. With `off` nothing is recorded or offered, and the file is left
as it is. See [configuration.md](configuration.md).

## Not measured

The order in which Windows ends the app and its sessions at a reboot, and the exit code of a deliberate `/exit` of the real `claude`, are not measured. If a
session that Windows ends first reports exit code 0, its entry can be lost. Step TC-RST-07 of the [manual script](manual-acceptance.md) measures it.
