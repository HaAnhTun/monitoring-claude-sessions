# Built-in panels

A built-in panel is one folder here. The layout host shows it; the engine and the command line learn its type from the
generated catalogue (ADR 0124). Copy `_template/` to start. A folder that starts with `_` is not a panel.

## The four files

| File             | Holds                                                                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `definition.ts`  | `export const definition` (`as const satisfies PanelDefinitionInput`) and `export const web`. Pure data: only type imports, and at run time only `./i18n.ts` |
| `Panel.tsx`      | `export default function Panel(props: PanelProps<Config>)`. One lazy chunk per folder                                                                        |
| `i18n.ts`        | `messages` (`{ en, vi }`, the body) and `definitionText` (name, description, field labels as `{ en, vi }`)                                                   |
| `Panel.test.tsx` | Two instances with different config, no URL change, and the Vietnamese text                                                                                  |

The folder name is the id with dots written as hyphens: `tokens.usage` lives in `tokens-usage/` and is the type
`caw.tokens.usage`.

## Commands, from `runtime/`

```bash
npm run panels          # copy the definitions into shared/src/layout/builtin-panels.generated.ts
npm run panels:check    # fail when that file is behind
npx vitest run --project web packages/web/src/panels-registry
```

Commit the folder and the generated file together. `check:text` needs an entry in `scripts/check-text.allow` once the
generated file holds Vietnamese text.

## Rules

- Text only through `useScopedT(messages)`; no text in a component and no `definition.ts` literal.
- No write call, terminal action, session flow or network access. Only `terminal/` and `projects/` may (lint and
  `boundary.test.ts`).
- Never import another panel folder.
- No `id` attribute except through `useId`; no single-character key.
- A `frame` panel draws no heading. A `bare` panel draws its own, at the level of `host.headingLevel`.
- Report the state of the data through `host.setStatus`.
- A hidden panel is unmounted: what must survive goes through `host.usePanelState`, and what the user should be able to see
  and set is a config field.

## Config fields

A closed list of twelve types: `boolean`, `int`, `number`, `string`, `enum`, `multi-enum`, `duration` (whole seconds),
`session`, `folder`, `state-filter`, `range`, `string-list` (`shared/src/layout/fields.ts`). A panel whose settings do not
fit is two panels.
