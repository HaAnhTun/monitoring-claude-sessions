# A panel from data CAW already has

A table of all active agents and their status, right of the terminal.

## What you see

One row per active agent: its name, kind, state, last activity and tokens. A click on the name opens the session. With no active agent the panel says so.

## How it behaves

A data panel (`caw.data`) reads one source every few seconds and draws it. It starts nothing and has no button. Its whole definition is its config in the layout, and it is on screen only after the person applies the proposal, so say in `--assume` what it reads.

## Built from

The screen of `layouts/dev.json`. Read `$MCS customize --section data`, then `$MCS customize catalog sources agents`. Write this to `agents-panel.json`:

```json
[{"op":"add","use":"caw.data","beside":"terminal","side":"right","config":{"source":"agents","query":{"state":"active","limit":20},"view":{"kind":"table","columns":[
{"field":"label","render":"text","title":"Agent","link":{"session":"sessionId"}},
{"field":"kind","render":"badge","title":"Kind"},
{"field":"state.state","render":"state","title":"State"},
{"field":"lastActivityAt","render":"relative-time","title":"Last activity"},
{"field":"usage.total","render":"tokens","title":"Tokens"}]},
"empty":"No agent is active"}}]
```

Then stage it and wait: `$MCS layout propose --ops-file agents-panel.json --request "show all active agents and their status" --assume "a table of the agents that are active now"`, then `$MCS layout wait <PID> --timeout 90`.

## Watch out

Use only the fields and query keys that the source prints. Git state, files and transcripts are not sources: say so and propose nothing.

## Done when

```sh
$MCS layout verify --expect <HASH> --wait 15
$MCS layout status
```
