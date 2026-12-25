# 0128 The binary prints what an agent needs to customize the app

Status: Accepted (CAW, 2026-12-25). Owner: the agent surface of the layout stage (CAW-126). Related: 0041 (dependencies), 0049 (documents), 0120 (the layout document), 0121 (the customization store), 0124 (the generated panel catalogue).

## Context

An agent changes the layout of the app through commands. It needs the vocabulary of the exact version that runs: the ops, the panel types, the limits, the finding codes. An
installed skill has no `docs/` and no `schemas/` folder, and a document that restates a table goes stale when the table changes.

## Decision

1. **The text comes from the binary.** `@mcs/shared/customize` (pure, isomorphic, zod only) renders the guide, the manifest of `customize --json`, the catalogue views, the schemas
   and the two home documents. The barrel of `@mcs/shared` is unchanged. The commands are a separate ticket.
2. **A template and generated tables.** `docs/customization/guide.md` and `home-agents.md` are hand-written, with `;;` comments, `@@section` and `{{marker}}`; the tables (ops,
   limits, common findings, exit codes, files never edited) come from the contracts. An unknown marker, an empty table or an unknown section fails the rendering. No condition and no loop.
   `data-panels.md` is the second file of the guide template: the section `customize --section data` prints (data panels), at most 3,000 B.
3. **Committed and checked.** `runtime/scripts/gen-customize.mjs` writes `templates.generated.ts` (the bundle holds no file of `docs/`) and the goldens
   `docs/customization/rendered/`, rendered for version `0.0.0`. `npm run customize:check` and `tests/tooling/customize-drift.test.ts` compare them. It is not a gate of `npm run ci`.
4. **One table of byte budgets** (`budgets.ts`): guide 8,000, manifest 2,000 as printed, panel list 4,000, one panel 3,000, one schema 8,000, home document 2,500. A change of a number is a line here.
5. **One file reads each foreign contract**: `layout-port.ts`, `registry-port.ts`, `sources-port.ts`. The sources port reads the source tables of ADR 0131.
6. **The findings table** has exactly the finding codes, checked both ways; only the codes flagged common are printed in the guide.
7. **The home documents are written by the engine** (`engine/src/customize/home.ts`): before the store starts and on each of its ticks. A missing or older file is written again
   in silence; an edited one too, with one `customize.tampered` line in the audit that names the files and nothing of their text. A failure is a code word once, never a failed start.
8. **`CLAUDE.md` holds the whole text, not `@AGENTS.md`.** That a headless run follows the import is probe S4 of CAW-108, which has not been run. `HOME_CLAUDE_STRATEGY` switches
   to the one-line import when the probe passes; a `CLAUDE.md` of the import form is then not taken for an edit.

## Evidence

Measured on 2026-12-25 with the eight panel types: guide 7,544 B; home `AGENTS.md` 1,021 B; manifest with the longest realistic facts under 1,900 B; panel list 1,122 B; the
largest panel 554 B; limits 388 B; schemas from 119 B to 5,099 B. The JSON Schema of a proposal is 9,241 B when it repeats the layout and the ops, so it names them instead.

## Alternatives

- **Documents in the skill folder.** They restate tables the code already holds, and an agent may read a file of another version than the binary it runs.
- **Generate the whole guide from code.** The words would be strings in TypeScript: a change of wording would be hard to review.
- **Let the store write the home documents.** The command line opens the same store to read; a read must not write.

## Consequences

- The start of the user instance creates `customize/` with the two files. Before, nothing created the folder until a change was made.
- After an edit of a template, `npm run customize` must run; the tooling test fails otherwise.
- The guide has about 450 B of room. A new section is a section of its own with its own budget.
- The folder is no trust boundary: another process of the same user can write it, and the writer only restores the two documents.
