# Move a panel

Put one panel somewhere else and keep its id and settings.

## What you see

The panel appears at the new place; the others give it room. A terminal keeps its session.

## How it behaves

An op names a panel id (a key of `panels`), never a type. The place is `into` (a tab of a group), or `side` with or without `beside`.

## Built from

`ops/move-tokens-right.json` on the layout of `layouts/dev.json`: the token panel goes to the right of the terminal. It is one build of this recipe: take the ids from `$MCS layout show --json` and rebuild the op if they differ.

## Watch out

Three panels do not always fit side by side: a `min_width_overflow` finding means the row is too wide for a 1024 px window. Put the panel under another one instead, or into a tab group.

## Done when

```sh
$MCS layout verify --expect <HASH> --wait 15
$MCS layout status
```
