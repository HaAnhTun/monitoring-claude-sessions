# 0130 Examples live in the skill folder; the texts an agent reads are tested

Status: Accepted (CAW, 2026-12-25). Owner: the discovery layer of the layout stage (CAW-129). Related: 0062 (the self-contained skill folder; item 1 is amended here),
0128 (what the binary prints), 0129 (the layout commands).

## Context

An agent copies from a working example more reliably than it builds one from prose. It meets the customization commands through the skill, so the skill has to say that they exist,
and every command any of these texts names has to be real: a stale verb costs the person a failed attempt. The skill folder had a closed list of top-level entries.

## Decision

1. **`examples/` is a documented entry of the skill folder** (amends 0062 item 1). The installer copies the whole folder, so it needs no change.
   - `layouts/NAME.json` with `NAME.wireframe.txt`: five example layouts; `layout propose --example NAME` stages one.
   - `ops/NAME.json`: operation files for `--ops-file`; each applies to one of the example layouts.
   - `recipes/NAME.md`: the five headings `What you see`, `How it behaves`, `Built from`, `Watch out`, `Done when`. A recipe is the brief and the files are one build of it. One
     recipe holds the words for the two requests that are refused (a git panel, a new theme).
   - `layouts-invalid/`: a first draft that must keep its findings (`x-expects` names them). It is a test fixture and is not listed for copying.
   - `index.json`: generated; what `customize catalog examples` reads (0129 item 8), with the file, the size, the digest and, for an op file, the layout it applies to.
2. **The generator owns what is computed.** `npm run customize` writes the wireframes and the index from the files and from one table in `scripts/gen-customize.mjs`;
   `customize:check` and the tooling tests compare the bytes.
3. **The router of `SKILL.md`** (at most 1,200 bytes) sends an agent to `customize` and states the four rules: propose only, no terminal, verify, do not invent. The description
   gains one sentence (at most 220 characters) that names the look of the app too, so that a request for a theme reaches the guide, which says honestly that there is none.
4. **The executed guide.** The unit suite reads the command table from `help --json` and checks every command of the guide template, the home `AGENTS.md`, the router and the
   recipes: the command exists, its options exist, the values are among the choices, and none of them applies, undoes, resets or switches.
5. **No example names a process, a session or a path**, and every example validates with no error and no warning against the built-in panels of this version.
6. **Acceptance by a real agent** is measured, not gated. The paper trial (`runtime/packages/cli/test/evals/`, run by hand with `runtime/vitest.evals.config.ts`) is the cheap
   form; the live suite on a running app is separate work. Neither is part of `npm test` or of `npm run ci`.

## Evidence

- `tests/tooling/customize-examples.test.ts`: validation, goldens, index, sizes, recipes, no process or path keys.
- `packages/cli/test/examples-pipeline.int.test.ts`: every example layout is staged, applied through the session routes and validates clean; every op file applies on its layout;
  the invalid draft stages nothing.
- `packages/cli/src/customize/docs-commands.test.ts`: the executed guide. `tests/tooling/plugin-layout.test.ts` and `install-skill.test.ts`: the entry, the router, the copy.
- `claude plugin validate --strict` on a copy of the skill folder with `examples/`, under a temporary configuration folder, passed on 2026-12-25.

## Alternatives

- **Documents in `docs/` only.** An installed skill has no `docs/`, so the agent could not read them.
- **Examples inside the bundle.** They are hand-written files that a person reviews as diffs, and the bundle is build output.

## Consequences

- A change of the layout format, of a panel field or of a command fails a test until the examples and texts follow.
- Data panels and their examples are not part of this record; they add to the corpus and to the router when they exist.
