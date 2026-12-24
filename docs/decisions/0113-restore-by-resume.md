# 0113 Restore by resume: a metadata-only list of open conversations, offered after a restart

Status: Accepted (CAW, 2026-12-24). Owner: terminal host. Refines 0093 (the drain of a shutdown now carries its reason). Related: 0079 (monitoring is read-only, the terminal is
active), 0084 (the terminal write surface), 0090 (the resume decision), 0099 (the access flow of a write). None of them is changed.

## Context

Terminal sessions live inside the app and die when it stops (spec decision Q11), and "session persistence across restarts" is out of scope. After a stop, a restart, an update or
a reboot a person with several conversations open has to remember which ones and resume them one by one.

The reading of Q11 that this decision rests on: both statements are about keeping processes alive. Remembering which conversations were open, so that a person can resume them, is
a different thing. The owner accepted that reading on 2026-12-24. Processes still die, and whatever `claude` was running when it died is lost; only the conversation comes back.

## Decision

1. **A file of ids and times.** `data/terminal-restore.json` of the instance, format v1: at most 64 entries for 14 days, each a session id, the launch folder and two times. Never
   output, a prompt, a title, a token, an argument or the environment. It is written atomically; a corrupt file is kept once as `.bad`; a file of a newer format is never
   overwritten. Every entry is checked again on read, because any local process may write the file, and the stored folder is for display only: a resume takes its folder from the
   database (`packages/engine/src/terminal/restore-store.ts`).
2. **A policy.** `terminal.restore` is `ask` (default) or `off`. `off` reads and writes nothing. `auto` is reserved and refused by the schema, so that it can be added later
   without a silent change of behaviour.
3. **What is recorded and what removes it** (`restore-recorder.ts`):
   - RR1 a terminal that is linked to a session with a tracked transcript records it; RR2 the entry follows the session id of its terminal; RR3 `lastSeenAt` is refreshed at most
     once a minute; RR4 one write 500 ms after the first change of a burst.
   - RR5 a kill by a person or the watchdog removes at once; RR6 an exit with code 0 removes after a 5 s grace; RR7 any other exit and a lost process keep the entry; RR8 an end by
     the shutdown never removes.
   - RR9 the freeze of a shutdown records nothing more, cancels the graces and writes the end of the run; RR10 entries older than 14 days are dropped, and above 64 the oldest that
     no terminal owns go first.

   Only a clean exit removes. Losing the list at the moment it is needed is the costly mistake; a row that should not be there costs one Forget.
4. **The shutdown freeze.** `TerminalCensus.beginDrain(info?)` takes the reason and the force flag from `decideShutdown`, the one place that knows them; the argument is optional,
   so other callers are unchanged. The list is frozen before the terminal service stops new sessions, and written before anything is killed. A stop that no drain came before (a
   signal) is recorded as `signal`. A run that was never closed is `unclean` at the next start.
5. **No new way to start a process.** A restore is the browser's call of the existing resume route (`terminalResume`), one entry after another, paced by
   `terminal.restoreSpacingMs`; the server plans the folder and the arguments and counts against `terminal.maxSessions`. Nothing starts by itself after a restart. A resume that
   continues a session gives the entry to its terminal; a copy takes over nothing.
6. **Two routes, the session cookie only.** `GET /api/v3/terminal/restorable` lists what can be offered and why an entry cannot (the reasons of the resume decision; `checking`
   for the first 30 s while the importer may not have the session yet). An entry that a live terminal owns is not listed. `POST /api/v3/terminal/restorable/forget` removes entries
   and nothing else. The control token is not accepted. There is no operation in the CLI, the MCP server or the skill, so there is nothing to grant to an agent. No new error code.
7. **Logs** carry counts and code words only, never an id or a path.

## Caveats

- **File mode.** The file is requested with mode 0600. On Windows that is a no-op: the ACL of the profile folder applies, and `data/` has no ACL check of its own.
- **Windows shutdown order is unverified.** It is not measured in which order Windows ends the app and the processes of its pseudo consoles at a reboot, nor which exit codes they
  report. The rules do not depend on it in the safe direction: only a clean exit code 0 removes an entry, a drain cancels a pending grace, and a run that was not closed is
  `unclean`. If a session that Windows ends first reports code 0 and the grace runs out before the app is ended, its entry is lost.
- The exit code of a deliberate `/exit` of the real `claude` is not measured either. If it is not 0, a deliberate exit leaves a row until it is forgotten or 14 days pass.
- The list is a file that a process of the same user can write. It can add a row; it cannot choose a folder or a command, and every resume needs a click of the person.

## Evidence

- `packages/cli/test/restore.pty.test.ts` (Windows, real pseudo consoles, the fake `claude`): TC-RST-01, three conversations, the server tree killed, the next start offers three
  as `unclean` and three resumes continue them; TC-RST-02, `stop --force` records `stop`, forced, three terminals, and `status` reports it; TC-RST-03, the kill route removes the
  entry. Three tests passed in about 46 s on the development machine.
- `packages/engine/test/restore.int.test.ts` (the real user services over a scripted pseudo terminal): a forced stop through `decideShutdown`, a second run that offers three, a
  resume that adopts one, a kill that removes it, and an `unclean` run.
- `packages/server/test/terminal/restore.int.test.ts` and `terminal-security.int.test.ts`: the access matrix of the two routes, and no prompt of a transcript in an answer or a
  log.

## Alternatives rejected

- Restore by itself after a restart (`auto`): autostart would start several `claude` processes that nobody watches.
- A spawn route for a whole list: a second way to start processes, for no gain over the resume route.
- Keeping the processes alive in a separate host: that is session persistence, which stays out of scope.
- Removing the entry at every exit except the interrupt code: an end of the processes by the system with another code would empty the list exactly when it is needed.
