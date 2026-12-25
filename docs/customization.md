# Customization

The panels of the Workspace page are data: a layout document says which panels there are, where they are and what their
settings are. A person or an agent can change it; only the person applies a change, in the browser. This page is the way in.

Applies to: 4.x

Read next: [data-panels.md](data-panels.md), [customization/store.md](customization/store.md), [security.md](security.md)

## What can be changed

- Move, resize, hide, show, add and remove panels, change the settings of a panel, and make a new layout.
- Add a data panel: a table, a list or figures over data the monitor already has ([data-panels.md](data-panels.md)).
- Nothing else: a panel runs no code of yours, and a layout names no command, process or session.

Customization is off after an installation. The layout menu of the Workspace page turns it on, and there you also switch,
undo and reset a layout.

## The way of a change

1. An agent asks the installed program what there is: `caw customize` prints the guide, `caw customize catalog` the panel
   types, `caw customize catalog sources` the data sources.
2. It stages a proposal with `caw layout propose`. Nothing on the page changes.
3. You see the proposal in the app window, preview it, and apply or reject it.
4. `caw layout verify` says what the browser drew. An applied change can be undone.

## Where to read more

| You want to                                        | Read                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------ |
| know where a layout is kept and what happens to it | [customization/store.md](customization/store.md)                               |
| add a data panel or a data source                  | [data-panels.md](data-panels.md)                                               |
| judge what a data panel can do                     | [customization/data-panels-security.md](customization/data-panels-security.md) |
| see which test proves what                         | [customization-requirements.md](customization-requirements.md)                 |

## Invariants

| Invariant                                                    | Proof                                                              |
| ------------------------------------------------------------ | ------------------------------------------------------------------ |
| Only a person applies a change; the command line has no verb | [customization/store.md](customization/store.md#who-may-change-it) |
| A data panel reads only the reviewed sources                 | [customization-requirements.md](customization-requirements.md)     |

## Safe to change independently

- The wording of this page.

## Change together

- A new page about the customization and a row of the table above.
