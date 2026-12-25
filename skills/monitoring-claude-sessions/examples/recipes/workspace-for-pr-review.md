# A compact workspace for reviewing pull requests

A new layout: the project list, one terminal and what happened lately.

## What you see

The project list on the left, the terminal above the newest events.

## How it behaves

It is a new document with its own id, so the current layout stays as it was. The terminal follows the session picked in the list.

## Built from

`layouts/pr-review.json` (also `$MCS layout propose --example pr-review --request "..." --assume "..."`). There is no git, diff or pull request panel: say so in `--assume`, and use what the catalogue has.

## Watch out

Check `$MCS customize catalog panels` first: if a panel type differs or is unavailable, build the document from this recipe, not from the file.

## Done when

```sh
$MCS layout validate pr-review
$MCS layout verify --expect <HASH> --wait 15
```
