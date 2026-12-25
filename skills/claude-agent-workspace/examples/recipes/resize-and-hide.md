# Make the terminal larger and hide panels

Give the terminal more room without losing the other panels' settings.

## What you see

Hidden panels leave the screen and can come back; the terminal takes their room.

## How it behaves

`hide` keeps a panel and its settings, `remove` deletes both. A weight is relative to the siblings, so it changes nothing beside a fixed px size: shrink the fixed neighbour, or size the whole split with `"up":1`.

## Built from

`ops/larger-terminal-hide-panels.json` on the layout of `layouts/dev.json`: the token panel is hidden and the project list narrowed. It is one build of this recipe: choose the panels the person calls unnecessary and say which in `--assume`.

## Watch out

Never hide the terminal the person works in. A layout needs at least one placed panel.

## Done when

```sh
$CAW layout verify --expect <HASH> --wait 15
$CAW layout status
```
