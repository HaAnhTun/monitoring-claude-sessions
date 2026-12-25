# 0131 Data panels in the layout document: `caw.data` and ten default-deny sources

Status: Accepted (CAW, 2026-12-25). Owner: shared data panel contracts (CAW-136). Related: 0079 (monitoring reads, the terminal writes), 0084 (access of a route), 0120 (the layout document), 0124 (panel registry).

## Context

A person or an agent wants a panel that the built-in ones do not give, such as all active agents, without code running in the page. The first design was a folder format with a
manifest, an approval ledger, derived permissions and update proposals. All the data such a panel could read comes from open `GET` routes that any local process already reads
without a credential, so a ledger would protect nothing, and the format would be an extension framework.

## Decision

1. **One built-in panel type, `caw.data`.** Its whole spec is its instance `config` in the layout document, with five top-level keys: `source`, `query`, `refreshSeconds`,
   `view` and `empty`. The `set` operation merges at the top level, so it changes one of them. Applying the layout is the consent, and the layout revision is the pin.
2. **Ten sources**, one hand-written table each in `shared/src/layout/data/sources/`: `sessions`, `agents`, `events`, `work-items`, `usage`, `usage-series`, `tools`,
   `overview`, `health` and `alerts`. Every one reads a `GET` route with the access `open`. A table holds the data class (D1: counts, states, tokens, times; D2: may carry prompt
   text), the collection of rows, the query keys a config may set with their value rules, and the readable fields.
3. **Default deny.** A leaf of a response is readable only if the table lists it; every other leaf is excluded with a reason. No source takes `session`, `project`, `workItem`,
   `agent`, a cursor or an absolute time. `usage` groups by `model` or `none` only, because the labels of the other groups are D2; `events` takes no `q` or `tool`. A query that passes its rules is then read by the route's own query schema, as it will be sent: a text is trimmed before its minimum and two keys can contradict each other.
4. **A closed view grammar:** `table` (at most 8 columns), `list` and `stats` (at most 8 tiles, one equality `where`). There is no sort, group, filter or arithmetic in a
   view (that is the query, which the route does), no configuration reference and no free text view. A refresh is 5 to 300 seconds, 10 by default.
5. **Printed forms** for people and agents: `describeSources` (at most 3,600 bytes), `describeSource` (at most 4,000 bytes) and `describeDataPanel`, which says what a panel
   reads, its data class, how often and with which query.
6. **The limits are constants** (`DATA_LIMITS`); a change needs an ADR.

## Evidence

- `shared/src/layout/data/sources-drift.test.ts` turns every response schema into its leaves and fails for a leaf that no table decides, a field whose kind, nullability or
  enum values differ, a query key or value the route does not accept, and a source route that is not an open `GET`.
- Measured on 2026-12-25: the list of the sources prints 1,000 bytes and the largest source (`events`) 1,688 bytes.

## Alternatives

- **Folder mods with approvals.** Rejected for the reason in the context. A real need to share panels between people is the trigger to look again.
- **Columns generated from the response schemas.** A new field would be readable without anyone deciding it.

## Consequences

- A new field of one of these responses fails the drift test until its table reads or excludes it.
- A new source is a table, a line in the reviewed list of the test and a security review of its route.
- The config schema checks shape and query values. That the fields of a view exist in its source and fit their renders is the check of
  `validateDataPanelConfig` (`shared/src/layout/data/validate.ts`): a panel definition with `configKind: 'data'` passes it to the panel catalogue,
  so the engine, the command line and the page read one validator. It proves each fix it offers; through the catalogue port the proof is the one of `validateLayout`.
- This does not protect a session from a prompt-injected agent that runs inside a CAW terminal; a data panel only reads and draws.
