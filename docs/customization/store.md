# The layout store

Where the layout of the Workspace page is kept, who writes what, and what the app does when a file is not what it expects. This describes the files and the routes; the decisions and
their reasons are ADRs [0120](../decisions/0120-layout-document-and-operations.md) (the document), [0121](../decisions/0121-customization-store.md) (the store),
[0122](../decisions/0122-slots-and-render-report-are-memory.md) (slots and render reports) and [0123](../decisions/0123-layout-routes.md) (the routes).

A layout arranges panels and nothing else. It names no folder, command or session, and applying one never starts, stops, types into or resizes a terminal.

## Where it is

`<CAW_HOME>/instances/user/customize/`. Unless `CAW_HOME` (or its legacy name `MCS_HOME`) is set, it is `%LOCALAPPDATA%\mcs` on Windows and `$XDG_STATE_HOME/mcs` (else `~/.local/state/mcs`) elsewhere. Only the user
instance (`caw start`) has the folder; a task monitor of a repository has no store and no layout route. The start of the user instance creates it with the two documents for an agent
([ADR 0128](../decisions/0128-customize-guide-printed-by-the-binary.md)); every other file of the folder appears when something is written, and a read writes nothing.

| Path                         | Written by                                        | What it is                                                                                                   |
| ---------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `AGENTS.md`, `CLAUDE.md`     | the app                                           | how an agent customizes the app; written again at the start and whenever they differ, so never edited        |
| `settings.json`              | the app, or a person                              | `{ "schema": "caw.customize/1", "enabled": false }`. Read while the app runs, so switching needs no restart. |
| `layouts/<id>.json`          | a person or an agent, and the app when it applies | working copies; a file with the id of a built-in layout shadows it                                           |
| `active.json`                | the app                                           | which revision is applied; replacing it is the commit                                                        |
| `history/<seq>-<hash8>.json` | the app                                           | the applied revisions, the newest 50                                                                         |
| `proposals/<id>.json`        | the app                                           | changes that wait for a person; 20 may wait at once and each expires after 24 hours; 50 files are kept       |
| `trash/<id>-<hex>.json`      | the app                                           | what was replaced or reset, the newest 20                                                                    |
| `active.json.bad`            | the app                                           | the first pointer it could not read                                                                          |

`layouts/` holds at most 24 files that are read; names are the layout id (`^[a-z][a-z0-9-]{0,39}$`) plus `.json`. Every other file in the folder is ignored.

## What is applied

The served document is always a revision file of `history/`, never a working copy. With no `active.json` it is the built-in `default` at revision 0. A change (from the browser, or a
proposal that is applied) is validated first; a document with an error changes nothing. Then the revision, the working copy and last `active.json` are written. A crash before the last
step leaves the old layout applied.

- **Undo** applies an earlier revision as a new one, so an undo can be undone.
- **Switch** applies the file in `layouts/`, or the built-in of that id.
- **Reset** (built-in ids) moves the shadow file to `trash/` and applies the built-in when that layout is the applied one.

## Who may change it

The person, in the browser: every write route needs the session cookie of the app. A program with the control token can read the layout (not which session fills a slot). `enabled: false`
(the default) refuses every write route except the switch itself; the reads still answer. An agent writes a working copy or a proposal; neither is applied before a person says so. The
command line has no verb that applies, undoes, switches or resets. This is consent and audit, not a boundary against another process of the same user, which can write these files.

Every change adds one line to the audit trail of the instance (`audit/changes.md`): the action, the layout id and the revision number, never a title or a request text.

## Changes made to the files while the app runs

The app looks at the folder every second.

- **An edit of the applied layout's file** becomes a proposal that waits for Apply. Formatting alone changes nothing. A file that cannot be used (invalid, too large, of a newer version)
  is a proposal that carries the findings and cannot be applied. A rejected edit is not proposed again.
- **A change of `active.json` or of the applied revision** is undone from memory. A valid foreign document is kept as a proposal, the audit trail says `customize.tampered`, and the
  layout reports `tampered` until a person applies something or rejects that proposal. A cold start trusts the files as they are.
- **A file of a newer version** is never written over. A newer `active.json` makes the whole store read-only.

## When something is wrong

A store that cannot be used never stops the app: it serves the last good layout, or the built-in, and says why in `status` of `GET /api/v3/layout`.

| `status.code`         | Meaning                                                                                        | What to do                                                                               |
| --------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `active_unreadable`   | the pointer, the revision or the folder cannot be read; `source` is `fallback` on a cold start | make `customize/` a real folder (not a file or a link) and readable; then apply a layout |
| `schema_newer`        | a file was written by a newer version                                                          | update the app                                                                           |
| `settings_unreadable` | `settings.json` cannot be used; the switch keeps its last value (off after a start)            | repair or delete the file                                                                |
| `tampered`            | the applied files were changed outside the app and were restored                               | look at the waiting proposal, then apply or reject it                                    |

Links, junctions, hard-linked files and anything that is not a regular file are refused. To start over, stop the app and remove `customize/`: the built-in layout is served again.

## In memory only

Which session fills which slot, and what each browser says it rendered, are never written to a file and are gone after a restart (ADR 0122). A layout that a browser reports as
impossible to render is rolled back once to an earlier one.
