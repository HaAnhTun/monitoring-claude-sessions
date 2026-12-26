# 0139 Dependency upgrade for the advisories of December 2026

Status: Accepted (CAW, 2026-12-26). Owner: tooling. Amends 0041 (one upgrade under its policy, one new transitive development
package) and 0063 (the root `rolldown` and the copy of Vite are no longer the same version). Related: 0060 (MCP SDK), 0081 (`ws`).

## Context

On 2026-12-26 `npm audit --audit-level=low` in `runtime/` listed 23 vulnerable packages (2 critical, 5 high, 16 moderate), 9 of
them in the production tree (`npm audit --omit=dev`). Some of those ship in the committed bundle.

The rule for this upgrade: the smallest jump that is patched, a version that is public for at least 3 days, exact pins, and no
refresh of packages without an advisory beyond what the chosen versions require.

"Patched" counts the advisories of the npm audit database and also the security fixes that a project announces in its release
notes for the same major line. Three packages had such fixes above the first version that the audit accepts.

## Decision

All chosen versions were published at least 3 days before 2026-12-26. "In bundle" means `THIRD-PARTY-NOTICES.txt` lists the package.

### Direct dependencies

| Package             | Old     | New     | Published  | In bundle | Advisories                               |
| ------------------- | ------- | ------- | ---------- | --------- | ---------------------------------------- |
| `zod`               | 4.6.5   | 4.6.6   | 2026-10-11 | yes       | GHSA-mrhx-c7xc-m3w5                      |
| `ws`                | 8.22.0  | 8.23.4  | 2026-12-18 | yes       | GHSA-37g9-w4hg-h9qr, and see below       |
| `react-router`      | 8.4.0   | 8.5.1   | 2026-10-27 | yes       | GHSA-2rq8-3rm6-2w8f, GHSA-qhgm-jj2j-75wj |
| `vite`              | 8.3.4   | 8.3.7   | 2026-11-09 | no        | GHSA-p4f5-76q4-ffq7                      |
| `happy-dom`         | 20.14.6 | 21.0.4  | 2026-10-20 | no        | GHSA-834v-8h66-3h79, GHSA-c8p4-j97h-3vg8 |
| `eslint`            | 10.12.0 | 10.15.0 | 2026-11-13 | no        | through `minimatch`                      |
| `typescript-eslint` | 8.71.1  | 8.73.0  | 2026-11-16 | no        | through `minimatch`                      |

### Transitive packages, moved inside the ranges of their parents

| Package               | Old           | New           | Published  | In bundle | Advisories                                                                                                                         |
| --------------------- | ------------- | ------------- | ---------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `body-parser`         | 2.3.0         | 2.4.0         | 2026-10-22 | yes       | GHSA-27r3-jxmh-p828                                                                                                                |
| `qs`                  | 6.16.0        | 6.16.1        | 2026-10-14 | yes       | GHSA-6pq8-jhm2-2vcw                                                                                                                |
| `fast-uri`            | 3.1.8         | 3.1.9         | 2026-10-19 | yes       | GHSA-w74x-v6f9-j3xg, GHSA-xhq7-xmqj-769h, GHSA-wjr9-j795-jxcr, GHSA-333x-w4r6-6crp                                                 |
| `cross-spawn`         | 7.0.6         | 7.1.2         | 2026-11-29 | no        | GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f                                                                      |
| `hono`                | 4.13.13       | 4.13.28       | 2026-12-22 | no        | GHSA-4m76-xfj5-7975, GHSA-h7mg-cq63-vhpq, GHSA-46wx-v44x-9hh2, GHSA-4h7h-rv7c-7m2v, GHSA-3gg2-335m-rxc6, GHSA-fchq-xxfc-3c5m       |
| `@hono/node-server`   | 2.1.5         | 2.1.13        | 2026-12-15 | no        | GHSA-jpvv-r467-5p4w, GHSA-qv5m-9pm6-hqp3                                                                                           |
| `semver`              | 6.3.1, 7.8.5  | 6.3.2, 7.8.6  | 2026-11-02 | no        | GHSA-rfgr-cjwv-66j6                                                                                                                |
| `minimatch`           | 10.2.6        | 11.0.10       | 2026-11-30 | no        | GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4                                                                                           |

### Why some versions are above the first one the audit accepts

- `ws` 8.23.4: the release notes of 8.23.2 (GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr) and 8.23.4 (GHSA-8862-65x6-997w,
  GHSA-25qv-j4h4-x525) announce remote denial-of-service fixes. `ws` is the server of the terminal WebSocket.
- `hono` 4.13.28: 4.13.27 and 4.13.28 announce further security fixes (routers, `mount()`, `validator()`, `HEAD`, JSX streaming).
- `@hono/node-server` 2.1.13: 2.1.7, 2.1.10, 2.1.11 and 2.1.13 announce security fixes.
- These ids were not in the npm audit database on 2026-12-26.
- `cross-spawn` 7.1.2: 7.1.1 closes the last advisory, but since 7.1.0 a batch file found on `PATH` lost its own folder; 7.1.2
  fixes that.
- `minimatch` 11.0.10: there is no patched 10.x, and 11.0.6 to 11.0.9 carry GHSA-3924-r96c-gp9w. `eslint` 10.15.0 and
  `typescript-eslint` 8.73.0 are the first releases that accept `minimatch` 11, so no `overrides` entry is needed.

### Required by the versions above

- `@eslint/config-array` 0.23.5 to 0.23.6 (`eslint` 10.15.0).
- `@isaacs/nonrecursive-glob-match` 1.1.0, new, required by `minimatch` 11.0.10. Development only (lint). BlueOak-1.0.0, one
  maintainer (the author of `minimatch`), first published 2026-10-26, no install script.
- `vite` 8.3.7 requires `rolldown ~1.2.18` and `postcss ^8.5.32`: `postcss` 8.5.29 to 8.5.32, and `rolldown` 1.2.18 with its
  bindings and `@oxc-project/types` 0.156.0 under `node_modules/vite/`.

No `overrides` entry was added. The lock entries of the packages above were set to the chosen versions and checked with
`npm install`, `npm ls` and `npm ci`; no other entry changed its version.

### The root `rolldown` stays 1.2.13

`rolldown` has no advisory. 1.2.18 writes the module comments of a bundle as `// path` instead of `//#region path`.
`scripts/bundle.mjs` (which removes `node_modules/` from those lines), `scripts/bundle-notices.mjs` (which reads them to tell a
vendored copy from a bundled package) and the bundle tests depend on the old form: with 1.2.18 the Node bundle carried install
paths and the notices listed two packages that are not vendored. The root pin therefore stays, the Node bundles keep their
format, and only the web build uses 1.2.18 through Vite. A later upgrade of the root `rolldown` adapts those three files first.

## Consequences

- `npm audit` reports 0 vulnerabilities on 2026-12-26.
- Two copies of `rolldown` are installed until the root pin moves (ADR 0063 assumed one).
- `happy-dom` 21 does not load stylesheets or iframes unless a setting turns it on. No test needed it; no setting was added.
- `typescript-eslint` 8.73.0 reports more (`no-unsafe-class-instance-assignment` is new in the strict set) and the types of
  `rolldown` 1.2.18 deprecate `onwarn`: three places in test code changed. No rule was turned off.
- `ws` 8.23 limits automatic pongs that are not yet written (`maxPendingAutoPongs`, default 60). The terminal server keeps the
  default.
- The transitive versions are held by the lock file only; `package.json` does not pin them.

## Alternatives rejected

- `npm audit fix`, with or without `--force`: it takes the newest version of each package, not the smallest patched one.
- `overrides` to force `minimatch` 11 under the old `eslint`: newer minor releases of the two direct packages do it in range.
- The root `rolldown` at 1.2.18: it changes the format of the Node bundles for a package without an advisory.

## Left for later

Newer releases exist and were not taken (among them `vite` 8.4, `hono` 5, `@hono/node-server` 2.2, `cross-spawn` 8, `minimatch`
11.0.11 and later, `ws` above this line). None was needed for an advisory known on 2026-12-26.
