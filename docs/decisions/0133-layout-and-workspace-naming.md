# 0133 Naming: a layout is the document, the Workspace is the page

Status: Accepted (CAW, 2026-12-26). Owner: documentation of release 1 of the layout system (CAW-135). Related: 0091 (the user
instance as a workspace of kind `user`), 0096 (the Workspace route), 0105 (names), 0120 (the layout document), 0126 (the page
hosts a layout), 0129 (the layout commands).

## Context

The word "workspace" already means two things in this product: the page at `/` (ADR 0096) and the folder of a monitor instance,
`<repo>/.claude/monitor/tasks/<slug>/` or `<CAW_HOME>/instances/user/` (ADR 0091). The layout system adds a document that says
which panels stand on the page. Calling that document a "workspace" too would make a command, a file or a sentence mean one of
three things.

## Decision

| Word                 | Means                                                                 | In code and commands                                              |
| -------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------- |
| **layout**           | the arrangement document, `caw.layout/1`, one file per layout         | `customize/layouts/<id>.json`, `caw layout`, `@mcs/shared/layout` |
| **Workspace** (page) | the page at `/`, which draws the applied layout                       | `pages/workspace`, `LayoutHost`                                   |
| **task workspace**   | the folder of a monitor instance; unchanged                           | `engine/src/workspace`                                            |
| **panel**            | one tile of a layout: a type in the registry, an instance in a layout | `panels-registry/`, `use: "caw.<type>"`                           |
| **monitor panel**    | the six server-fed panels of a task monitor                           | `PanelKey`; documents always say "monitor panel"                  |
| **slot**             | a named run-time binding of a terminal panel to a session             | memory of the server, never a file                                |
| **proposal**         | a staged change with findings that waits for Apply                    | `customize/proposals/<pid>.json`                                  |

1. **Commands and files say "layout".** `caw layout` and `caw customize`; there is no `caw workspace` command.
2. **The page stays the Workspace** in the interface, its route and its code. The interface names layouts "Layouts".
3. **A layout is not a workspace.** It holds no folder, project, session or process; a "new workspace" that a person asks an
   agent for is a new layout with a new id.

## Evidence

- `packages/shared/src/layout/document.ts`: the schema id `caw.layout/1` and no field for a folder, session or process.
- `docs/customization.md` and `docs/layout-host.md` use the words as above.

## Alternatives

- **"Workspace" for the document.** Rejected: three meanings for one word, and `caw workspace` would read as the folder of an
  instance.
- **Rename the page.** Rejected: the route, the interface text and ADR 0096 stay; only the new thing gets a new word.

## Consequences

- A text about customizing says "layout" for what is changed and "Workspace" for the page it shows on.
