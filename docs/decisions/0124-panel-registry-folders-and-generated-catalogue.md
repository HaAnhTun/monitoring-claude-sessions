# 0124 Built-in panels are folders, and their catalogue is generated into shared

Status: Accepted (CAW, 2026-12-25). Owner: web panel registry (CAW-117). Related: 0086 (content security policy), 0120 (the layout document and the catalogue port), 0041 (dependencies), 0072 (message catalogues).

## Context

The Workspace page is to draw panels that a layout document names. The web app must load them, and the engine and the CLI must validate a document against the same list of
types, but `tsc -b` builds `shared`, `engine`, `server` and `cli` and not `web`, so they cannot import a panel from the web package. A panel added as before needs a change in
about 15 files, two of them the message catalogues of more than a thousand lines.

## Decision

1. **A built-in panel is one folder** `web/src/panels-registry/<folder>/` with `definition.ts`, `Panel.tsx`, `i18n.ts` and a test. The folder name is the type id with dots written
   as hyphens. `registry.ts` is the only `import.meta.glob`: definitions are read at once, each `Panel.tsx` is a lazy chunk, `_*` folders are skipped. A broken folder fails a test;
   at run time it is left out and the others stay.
2. **The definition is pure data** (`PanelDefinition` in `shared/src/layout/panel-definition.ts`), with names, descriptions and field labels in `en` and `vi`, and config fields of a
   closed vocabulary of twelve types (`fields.ts`) that gives the validator and the defaults. `catalogueFromDefinitions` adapts definitions to the `PanelCatalogue` port of 0120.
3. **The catalogue is generated.** `runtime/scripts/gen-panels.mjs` (`npm run panels`, `panels:check`) loads each `definition.ts` through the type stripping of Node and writes
   `shared/src/layout/builtin-panels.generated.ts`. It imports the source module of the parser, not the barrel, so it runs when the generated file is missing or has a conflict.
   The drift check is a test of the tooling project, not a row of `ci.mjs`.
4. **Words live beside the panel.** `i18n.ts` holds the body text for `useScopedT` and the text of the definition; `definition.ts` imports it, its only run-time import. The
   literal-text audit leaves out exactly these `i18n.ts` files (and that of the layout host), and a parity test holds them.
5. **A panel has no way to act.** Outside `terminal/` and `projects/`, ESLint and a test that reads the sources refuse terminal and write modules, the workspace session and the
   network globals; the host passes the selected session read only. The layout host and the registry's own files refuse the terminal action modules. This is a guard for first-party code, not a sandbox.
6. **One visibility rule.** A hidden panel is unmounted, so the web options of a panel are its chrome and its preview behaviour only.

## Alternatives

- **A hand-written list of types in `shared`.** It is the many-files problem again, and it can disagree with the web app.
- **Literal text in `definition.ts` with a wider exemption of the audit.** It would let a sentence that is not a catalogue entry pass in that file.
- **Panel text in the shared catalogues.** Every new panel would edit the same two large files.

## Consequences

- The text that `definition.ts` reads is in the chunk of the registry, not in the lazy chunk of the panel. A panel's `i18n.ts` holds tens of words, so this is small.
- The folder and the generated file change in one commit. A conflict on the generated file is cured by `npm run panels`.
- The first panel with Vietnamese text in the generated file needs an entry for that file in `scripts/check-text.allow`.
- A new field type, category, permission or requirement is a change of `shared`, not of a panel folder.
