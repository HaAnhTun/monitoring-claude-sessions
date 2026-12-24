# 0121 The customization store

Status: Accepted (CAW, 2026-12-25). Owner: engine customization store (CAW-112). Related: 0052 (a watch is a hint), 0058 (atomic replace), 0079 (monitoring reads, the
terminal writes), 0120 (the layout document).

## Context

The layout of the Workspace page is applied state that a person changes in the browser, and that an agent or a person may also propose by writing files. The server that serves it holds
every terminal, and the CLI must read it with no server running. A crash, a half-written file, a file of a newer version or a link in the folder must never lose what is applied, make the
store read another file of the user, or make it write outside its folder.

## Decision

1. **The folder.** `<instanceDir>/customize/`, entry `@mcs/engine/customize`. The engine owns `active.json`, `settings.json`, `history/<seq>-<hash8>.json`, `proposals/`, `trash/` and
   `*.bad`; `layouts/<id>.json` are working copies that a person or an agent writes. A name from a client is matched against its pattern before it is near a path.
2. **The served document comes from the revision log**, never from a working copy. `history/` holds the applied revisions, the newest 50; the one the pointer names is served only when its
   name, its fields and the hash of its document agree. Without a pointer the built-in `default` is served at number 0, and a first run writes nothing.
3. **The commit point is the atomic rename of `active.json`.** Under the instance mutex (30 s, then `layout_busy`; backup, cleanup and `config set` take the same one): validate, write the
   revision, write the working copy, replace the pointer. After it: one audit line, pruning, the removal of a coalesced revision. A failure after the commit is reported as a code and the
   change stands. A crash before it leaves the old pointer: a revision with the number about to be used is removed and written again, a temporary file of an atomic write is removed, and a
   working copy that already holds the new text is an edit that was not applied.
4. **Nothing a person wrote is lost by a commit.** A working copy that does not hold the served document is copied to `trash/` before it is written over. A reset moves the shadow of a
   built-in to `trash/`; `trash/` keeps the newest 20. An unreadable pointer is copied once to `active.json.bad` before it is replaced.
5. **Undo is a new revision** of an earlier document, so an undo of an undo works and no file is rewritten. Without an earlier revision it is the built-in. A sequence of resizes within
   60 s is one revision, so one drag is one undo step.
6. **No actor.** The store has no notion of who calls: applying, undoing, switching and resetting are the person's gestures in the browser, and no CLI command does them. There is no switch
   that lets the CLI apply. A switch to the layout that is already active does nothing, even when its file was edited: that edit needs Apply.
7. **Hardened reads.** A read looks (`lstat`), opens, then checks what it opened (`fstat`): a regular file, one name (`nlink` 1), the same device and inode as the one looked at. A hard
   link, a junction, a folder that became a link and a file swapped between the look and the open are refused; nothing is written into a linked folder.
8. **Versions.** A file of a newer version is never written over. A newer pointer makes the whole store read-only (`schema_newer`).
9. **Last good wins.** While the store runs, files it cannot use do not change what it serves (status `degraded`). A cold start falls back to the previous valid revision, then to the
   built-in.
10. **The drift rule** (built with proposals): a working copy of the active layout whose normalized hash differs from the applied one becomes a proposal that needs Apply; a change of
    formatting only does not.
11. **The tamper rule** (built with the watcher): while the store runs, `active.json` or the served revision changed by anything else is restored from memory, a valid foreign document is
    kept as a proposal, and `customize.tampered` is audited. A cold start trusts the files: an honest limit, because a process of the same user can write them.
12. **`enabled` is a key of `settings.json` that is read while the app runs** (built with the watcher), not a config key: a config key needs `caw restart`, which ends every terminal.
13. **Audit.** One line per change through the audit writer of the instance, six actions: `customize.apply`, `.undo`, `.switch`, `.reset`, `.rollback`, `.tampered`. It holds ids, numbers
    and fixed words; no title, request or assumption of a document.

## Evidence

- `engine/src/customize/store.test.ts`: each step of the protocol fails in turn and the next load is a valid state; every rejected change leaves the folder byte for byte; two stores racing
  one base through the real mutex, exactly one wins.
- `engine/src/customize/fs.test.ts`: a hard link, a junction and a file swapped between the look and the open are refused. Node 24.14 on Windows 11 gives the same device and inode from
  `lstat` and `fstat` (read as `bigint`); where a platform did not, every read would be refused, never trusted.
- `runtime/tests/tooling/customize-boundary.test.ts`: the store reaches no terminal code (invariant I1).

## Alternatives

- **Serve the working copy and keep old copies as history.** Rejected: a broken or half-written edit would be what the person sees, and a restart would lose the applied document.
- **`lstat` before the read, as the workspace files do.** Rejected: it lets a hard link to another file of the user be parsed, and leaves a gap between the check and the read.
- **A lock of its own.** Not now: the instance mutex already serializes the audit writer. A long backup delays Apply by at most the 30 s wait, then `layout_busy`.

## Consequences

- A revision file and a working copy can be newer than the pointer after a crash; both are harmless and are dealt with by the next change.
- A pointer removed by hand serves the built-in, as a first run does. The history stays; a number is used again only when a change takes it.
- The engine gains the subpath `@mcs/engine/customize`; nothing imports it yet, so the bundle is unchanged.
