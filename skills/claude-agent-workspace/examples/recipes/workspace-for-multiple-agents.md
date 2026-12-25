# A workspace for several agents

Four terminals, a table of the sessions and the token use.

## What you see

Two terminal cells on the left, each with two tabs; the session table on the right; token charts below.

## How it behaves

At most two terminals are visible at once, so more of them go into tabs groups. Each terminal waits under its own slot until the person puts a session in it: a layout starts no process.

## Built from

`layouts/four-agents.json` (also `$CAW layout propose --example four-agents --request "..." --assume "..."`).

## Watch out

Do not give two terminals the same slot, and let only one follow the selected session. A slot stays empty until the person binds it: say that in your answer.

## Done when

```sh
$CAW layout validate four-agents
$CAW layout verify --expect <HASH> --wait 15
$CAW layout status
```
