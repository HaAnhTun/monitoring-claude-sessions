# 0120 The layout document `caw.layout/1` and its closed operation vocabulary

Status: Accepted (CAW, 2026-12-25). Owner: shared layout contracts (CAW-109). Related: 0041 (a new dependency needs an ADR), 0079 (monitoring reads, the terminal writes), 0096 (the workspace layout).

## Context

The arrangement of the Workspace page becomes data that the browser, the CLI and an agent can change. The engine that reads it also holds every terminal, so a document from a
file or from an agent must never make it throw, and no field of the document may reach a process.

## Decision

1. **The document.** `caw.layout/1`: `schema`, `id`, `title`, `description?`, `narrow`, `root` (a tree of `split`, `tabs` and `panel` nodes; a size is `{weight}` or `{px}`) and `panels`
   (id to `{use, title?, config}`). A panel in `panels` but not in the tree is parked. Unknown keys are errors, except keys that start with `x-` on the document and on a panel
   instance. **It has no process, session or path field** (invariant I2).
2. **Wire identifiers.** `caw.layout/1` (the document) and `caw.proposal/1` (a staged change).
3. **Operations.** A change is one of seven operations: `add`, `remove`, `move`, `resize`, `hide`, `show`, `set`. They name panels by instance id, never by tree position. This package
   fixes the vocabulary and the `op_*` finding codes; the schema and the pure apply function are the next package.
4. **Ids and limits.** A layout id is a file name, so the Windows device names are refused (`layout/ids.ts`). 24 panels, tree depth 6 (counted in nodes: the root is 1), 2 visible
   terminals, 262,144 bytes per document, 4,096 bytes per panel `config`, 4,096 bytes of `x-` notes per document (`layout/limits.ts`).
5. **One error shape.** A finding is `{severity, code, path, message, hint?, fix?}`; the codes are a closed table (`layout/findings.ts`). No code describes folder mods.
6. **Nothing throws.** Before any schema, a walk with its own stack refuses a value nested more than 24 containers deep or holding more than 4,000 values (`json_too_deep`), and a
   `__proto__` key. The parser also turns a `RangeError` into `json_too_deep` and any other throw into `layout_schema`, without the text of the error.
7. **Safe text.** Titles, descriptions, the request and the assumptions of a proposal refuse control, format (bidirectional, zero-width), separator, unpaired surrogate and
   invisible filler code points. `sanitizeCellText` makes untrusted data safe for one line.
8. **Canonical form.** Keys sorted by UTF-16 code unit at every level, weights rounded to three decimals, `undefined` dropped. The hash input is the compact text; the file is the same
   with two spaces, LF, no BOM and one final newline. `shared` has no `node:crypto`: the engine hashes.
9. **Versions.** A migration chain that is empty for version 1. A newer version is refused (`schema_newer`), never guessed.
10. **The catalogue port.** Code that validates or changes a layout learns about panel types only through `PanelCatalogue` (`layout/catalogue.ts`). `builtin-facts.ts` holds the two types
    of the default layout until the panel registry replaces it.
11. **One public entry.** `@mcs/shared/layout`, pure and isomorphic; the main barrel is not changed. No new dependency: property tests use a seeded generator of our own.

## Evidence

- zod 4.6.5 parses a recursive object schema 1,000 levels deep and throws `RangeError` at 2,000; `JSON.parse` accepts 100,000. `layout/parse.test.ts` holds both deep inputs.
- A tree of depth 6 is 18 containers deep in JSON (the document, then node, `children` and child per level, then the tab `items`), so a pre-scan limit under 18 would refuse valid
  documents. 24 leaves room for a file that wraps a document one level down. `layout/structure.test.ts` parses a document at depth 6 and gets `layout_depth`, not `json_too_deep`, at 7.
- The corpus `shared/test/fixtures/layout/v1/` has literal hashes, computed by code that does not use the writer under test; they hold under key permutation, CRLF, a BOM and zod's
  `jitless` mode (`parse.test.ts`, `jitless.test.ts`).
- The JSON Schema of the document holds no `cwd`, `argv`, `env`, `command`, `autostart`, `path` or `session*` property (`document.test.ts`).

## Alternatives

- **JSON Patch as the edit interface.** It addresses tree positions, which every move breaks.
- **The file in schema key order.** Easier to read, but it needs a second key table that every new field must join.
- **A process-like field with an approval step.** A boundary that rests on a click is not a boundary; the format has nothing to approve.
- **A property-testing library.** Not needed for one generator, and it would be a new dependency (0041).

## Consequences

- A title with an emoji that is joined by a zero-width joiner is refused.
- The vocabulary was fixed without the paper trial of the agent guide having been run (`docs/design/customize-trial-results.md` holds only pending rows). A change it forces before
  the first release of the layout system amends this record; after that it needs a new schema id.
