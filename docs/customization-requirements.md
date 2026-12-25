# Customization requirements

What the customization of the Workspace page promises, and the test that proves each promise. This page has the rows of the
data panels only; the rows for the rest of the layout system are not written yet.

Applies to: 4.x

Read next: [customization.md](customization.md), [data-panels.md](data-panels.md), [testing.md](testing.md)

## Data panels

A file is named from the repository root. A test id is in the title of a test of one of the files of its row.

| Id     | Requirement                                                                                                                                             | Proving ids                       | Files                                                                                                                                                                                                                                                                    |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| DPR-01 | A data panel reads only the ten reviewed sources, each an open `GET` route, and sends nothing but `GET`                                                 | DP-01a, DP-01b, DP-09             | `runtime/packages/shared/src/layout/data/sources-drift.test.ts`, `runtime/packages/web/src/layout-host/data/use-data-source.test.ts`                                                                                                                                     |
| DPR-02 | Each field of a source is default deny: a response leaf is readable or excluded with a reason, and no other shows                                       | DP-01d, DP-05d, DP-07             | `runtime/packages/shared/src/layout/data/sources-drift.test.ts`, `runtime/packages/shared/src/layout/data/corpus.test.ts`, `runtime/packages/web/src/layout-host/data/view-model.test.ts`                                                                                |
| DPR-03 | A config names no session, project, work item, agent, paging cursor or absolute time                                                                    | DP-01i, DP-02d, AUD-50            | `runtime/packages/shared/src/layout/data/sources-drift.test.ts`, `runtime/packages/shared/src/layout/data/config.test.ts`, `runtime/packages/engine/src/customize/data-adversarial.test.ts`                                                                              |
| DPR-04 | A config past the allow-list is refused at validate and at propose, stages nothing and is never asked for                                               | AUD-50, AUD-63, AUD-73            | `runtime/packages/engine/src/customize/data-adversarial.test.ts`, `runtime/packages/server/test/data-panels-adversarial.int.test.ts`, `runtime/packages/web/e2e/terminal/specs/data-panels-security.spec.ts`                                                             |
| DPR-05 | A hostile string of a source or of a config is drawn as text, cleaned of hidden characters and cut                                                      | DP-07, DP-11, AUD-51, AUD-72      | `runtime/packages/web/src/layout-host/data/view-model.test.ts`, `runtime/packages/web/src/panels-registry/data/Panel.test.tsx`, `runtime/packages/engine/src/customize/data-adversarial.test.ts`, `runtime/packages/web/e2e/terminal/specs/data-panels-security.spec.ts` |
| DPR-06 | The proposal bar says what each added or changed data panel reads                                                                                       | DP-12, AUD-55                     | `runtime/packages/web/src/layout-host/ProposalBar.test.tsx`, `runtime/packages/engine/src/customize/data-adversarial.test.ts`                                                                                                                                            |
| DPR-07 | The file of the applied layout, `active.json` or the applied revision, changed while the app runs, does not widen what is served; it becomes a proposal | AUD-52, AUD-53, AUD-54, AUD-64    | `runtime/packages/engine/src/customize/data-adversarial.test.ts`, `runtime/packages/server/test/data-panels-adversarial.int.test.ts`                                                                                                                                     |
| DPR-08 | The load is bounded: two requests in flight, at least 5 seconds between refreshes, nothing while hidden                                                 | DP-08, AUD-71                     | `runtime/packages/web/src/layout-host/data/use-data-source.test.ts`, `runtime/packages/web/e2e/terminal/specs/data-panels.spec.ts`                                                                                                                                       |
| DPR-09 | A data panel that keeps crashing is switched off and the terminal keeps its program                                                                     | AUD-74                            | `runtime/packages/web/e2e/terminal/specs/data-panels-security.spec.ts`                                                                                                                                                                                                   |
| DPR-10 | Every open `GET` route has a data class; no open route answers transcript text, and no D1 source draws prompt text                                      | AUD-60, AUD-61, AUD-62            | `runtime/packages/server/test/data-panels-adversarial.int.test.ts`                                                                                                                                                                                                       |
| DPR-11 | Data panels load under the page policy with no violation and no axe finding, in both languages                                                          | AUD-70                            | `runtime/packages/web/e2e/terminal/specs/data-panels.spec.ts`                                                                                                                                                                                                            |
| DPR-12 | What an agent reads about data panels matches the source tables and the validator                                                                       | DP-13, DP-14, DP-15, DP-16, DP-17 | `runtime/tests/tooling/data-docs.test.ts`                                                                                                                                                                                                                                |
| DPR-13 | What a person reads about data panels matches the source tables, and these rows name tests that exist                                                   | DP-18, DP-19, DP-20               | `runtime/tests/tooling/data-panel-docs.test.ts`                                                                                                                                                                                                                          |

## Invariants

| Invariant                                      | Proof                                           |
| ---------------------------------------------- | ----------------------------------------------- |
| Each id of a row is in a title of a named file | `runtime/tests/tooling/data-panel-docs.test.ts` |

## Safe to change independently

- The wording of a requirement, as long as it says what its tests prove.

## Change together

- A test id named here and the title of its test.
