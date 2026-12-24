# Manual acceptance script

A person runs this script on Windows before a release: about 10 minutes, about 12 with the optional parts. It checks by hand
what the automated tests of [testing.md](testing.md) cannot see, such as the native folder dialog and the real `claude`.
Anything unexpected is a defect to file, not a step to skip.

## Before you start

- Windows 11, Node 22.22 or newer, Chrome or Edge.
- A clean checkout of `main`. The committed bundle runs as it is; no build and no `npm ci` is needed.
- A logged-in `claude`, or the fake one of the tests when there is no login (it prints `READY` and answers with marker lines).
- One `cmd.exe` console, opened in the checkout. Define `caw` there, and put the fake on `PATH` if you use it, before the app
  starts (the app takes `claude` from the `PATH` of the console that starts it):

```bat
doskey caw=node "%CD%\skills\monitoring-claude-sessions\scripts\caw.mjs" $*
rem only for the fake claude:
node runtime\packages\testkit\assets\fake-claude.mjs --install "%TEMP%\fakebin"
set "PATH=%TEMP%\fakebin;%PATH%"
```

- Note the processes now, to compare at step M11: `tasklist | findstr /i "OpenConsole conhost claude node"`.

## Steps

| Step | Do                                                                                                                                                                                                                                 | Expect                                                                                                                                                                                                                                                                                                         | Min |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| M0   | `caw status`, then `netstat -ano \| findstr :7690`                                                                                                                                                                                 | If the app runs, `caw stop` it. No line from `netstat`. If another program holds the port, use `caw start --port 7691` in M1 and that port below.                                                                                                                                                              | 0.5 |
| M1   | `caw start`                                                                                                                                                                                                                        | A `started:` line with the address, exit 0 within about 5 s. The browser opens the app; after the page has loaded, the address bar no longer holds a `#code=` part.                                                                                                                                            | 1   |
| M2   | Look at the sidebar. In the Preferences menu switch the theme (dark, light) and the language (English, Vietnamese). Narrow the window to about 600 px.                                                                             | Folders from the memory index with mark, relative time and summary, plus folders found in the Claude home. Both themes are readable. No horizontal page scroll; the terminal keeps at least 80 columns.                                                                                                        | 1   |
| M3   | Under a folder choose "New session" and confirm. Type `/help` and Enter, then `/status`. Resize the window. Select text with the mouse, press Ctrl+C, paste elsewhere. Press Ctrl+V with a text of several lines in the clipboard. | The real `claude` screen with colours (the fake prints `READY` and marker lines). The screen reflows at the new width. Ctrl+C with a selection copies and does not interrupt. Ctrl+V pastes without sending the lines. Note the working set of the idle `claude` in Task Manager for [testing.md](testing.md). | 2   |
| M4   | Close the tab, then `caw open`.                                                                                                                                                                                                    | The browser opens again, the session is still listed, a click shows the earlier screen once (not twice), and typing works.                                                                                                                                                                                     | 1   |
| M5   | `caw open --print`, and paste the printed `login:` address into a second browser. Then paste the same address again in a private window.                                                                                           | Both browsers show the session, and typing in one appears in both. The second use of the address shows the locked state (a link works once).                                                                                                                                                                   | 1   |
| M6   | "Other folder...": cancel once, then choose a folder that is not listed.                                                                                                                                                           | The native Windows folder dialog. Cancel does nothing and shows no error. A session starts in the chosen folder (`/status`, or `/cwd` with the fake).                                                                                                                                                          | 1   |
| M7   | "Stop session", Cancel; "Stop session" again and confirm. In another session type `/exit`.                                                                                                                                         | Cancel keeps the session. Confirm removes the row and its `claude` process. `/exit` removes the row within about a second.                                                                                                                                                                                     | 1   |
| M8   | Open the overview and the Sessions page from the menu. On an older monitored session use "Resume in terminal". Optional: send one short prompt in a live session and watch its row.                                                | The monitoring pages work as before. The resumed session runs `claude --resume <id>` (with the fake, `/args` shows it). A row shows the state and the tokens.                                                                                                                                                  | 1   |
| M9   | In Git Bash run the four requests below.                                                                                                                                                                                           | `401`, `403`, `403`, and a status line with `401` and no `101`.                                                                                                                                                                                                                                                | 1   |
| M10  | `caw status`. Then search the folder and the logs it prints for the code of the used address of M5 (the part after `#code=`): `findstr /s /i /c:"<code>" "<folder>\*" "<logs>\*"`.                                                 | No match.                                                                                                                                                                                                                                                                                                      | 0.5 |
| M11  | With one live session: `caw stop`, `echo %ERRORLEVEL%`, then `caw stop --force`, `netstat -ano \| findstr :7690` and the `tasklist` line of the start.                                                                             | The first stop refuses with exit 3 and the number of sessions, and stops nothing. The second exits 0. No listener. No console host and no `claude` of this run is left.                                                                                                                                        | 1   |
| M12  | `caw autostart status`, then `caw check`.                                                                                                                                                                                          | Autostart is off (do not enable it). The checks for `claude`, the terminal module and the port pass.                                                                                                                                                                                                           | 0.5 |
| M13  | Optional: double-click `start.bat`, start a session, then double-click `stop.bat`.                                                                                                                                                 | The app starts and opens. `stop.bat` asks before it ends the live session. No stray console window stays.                                                                                                                                                                                                      | 0.5 |

## The four requests of M9

Run them in Git Bash while the app runs, with the port of M1.

```bash
base=http://127.0.0.1:7690
# 1: no access code
curl -s -o /dev/null -w "%{http_code}\n" -X POST $base/api/v3/terminal/sessions \
  -H "Content-Type: application/json" -H "X-MCS-Request: 1" -H "Origin: $base" -d "{}"
# 2: a foreign origin
curl -s -o /dev/null -w "%{http_code}\n" -X POST $base/api/v3/terminal/sessions \
  -H "Content-Type: application/json" -H "X-MCS-Request: 1" -H "Origin: http://evil.example" -d "{}"
# 3: a foreign host name
curl -s -o /dev/null -w "%{http_code}\n" $base/api/v3/terminal/state -H "Host: evil.example"
# 4: a terminal socket without a cookie
curl -i -N --max-time 5 -H "Connection: Upgrade" -H "Upgrade: websocket" -H "Sec-WebSocket-Version: 13" \
  -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" -H "Sec-WebSocket-Protocol: caw.terminal.v1" \
  -H "Origin: $base" $base/api/v3/terminal/sessions/x-1/socket
```
