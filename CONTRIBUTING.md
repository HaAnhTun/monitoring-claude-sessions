# Contributing

Claude Agent Workspace is a Node and TypeScript project. Everything about building, testing and releasing it is in
[docs/development.md](docs/development.md); this page holds only what to know before a change.

## Before you start

- Read [docs/architecture.md](docs/architecture.md). Its "Where to change what" table names the files of a new command,
  configuration key, route or state rule.
- A security problem is not reported in an issue or a pull request: see [SECURITY.md](SECURITY.md).
- Every new dependency needs a decision record first
  ([ADR 0041](docs/decisions/0041-dependency-policy.md)). Decisions of that weight go to `docs/decisions/`.

## A change

1. Write the test first. Tests use temporary folders and the synthetic data of `runtime/packages/testkit`, never your own
   Claude Code folder.
2. Keep code, comments, identifiers, commit messages and documents in English. `README.vi.md` is the Vietnamese README:
   change it together with `README.md`.
3. Leave personal data out of code, fixtures, documents and pictures: no names, e-mail addresses, home paths, session ids,
   tokens or transcript text.
4. A change of the runtime code ships a rebuilt bundle in the same commit (`npm run bundle`, run in `runtime/`).
5. Run the gates in `runtime/`: `npm run ci` (add `-- --bundle` when the bundle changed) and `npm run test:tooling`. CI is
   local only; nothing runs them for you.
6. In the pull request, say what you ran, on which operating system, and what you did not run.

Contributions are under the [MIT licence](LICENSE.txt) of the project.
