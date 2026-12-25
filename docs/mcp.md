# MCP server

The optional, read-only MCP server that gives Claude Code the data of one monitor as tools.

Applies to: 4.x

Read next: [cli.md](cli.md), [security.md](security.md), [operations.md](operations.md)

## When to use it

Use it when a Claude Code session should answer questions about your sessions ("which build step failed", "tokens per
session") with structured tool calls instead of reading command output. It is not needed for the app, the monitor or the
skill, and nothing turns it on by itself. It serves one instance, named by `--task` (or the app with `--user`), over
standard input and output: it opens no port, and it reads the database of that instance whether or not its monitor runs.
It cannot start, stop, type into or change anything.

## Enable it

Print the two ways to register it. This changes nothing:

```bash
caw mcp --task <slug> --print-config
caw mcp --task <slug> --print-config --include-text
```

The output holds a `claude mcp add --transport stdio caw-<slug> -- node <skill folder>/scripts/caw.mjs mcp --task <slug>
--repo <repository>` command and the same entry for a `.mcp.json`. Run or paste one of them yourself. The server name is
`caw-<slug>`, one per task.

| Scope                               | How                                                                           | Who gets it                      |
| ----------------------------------- | ----------------------------------------------------------------------------- | -------------------------------- |
| local (default of `claude mcp add`) | the command as printed                                                        | you, in this project             |
| project                             | add `--scope project` before the server name, or put the entry in `.mcp.json` | everyone who uses the repository |
| user                                | add `--scope user` before the server name                                     | you, in every project            |

A project-scoped `.mcp.json` is loaded without a prompt by `claude -p`: check it before you commit it. It names a path of
your machine.

After a plugin update the folder of the plugin changes: print the configuration again and register the new command. A
server started by hand in a terminal refuses to run and says so, because a client must start it.

## Tools

Every tool carries the annotations `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true` and
`openWorldHint: false`. Lists return at most 50 rows.

| Tool                     | Returns                                                                                  | Needs `--include-text` |
| ------------------------ | ---------------------------------------------------------------------------------------- | ---------------------- |
| `mcs_instance_status`    | whether the monitor runs, its address, session counts and newest errors                  | no                     |
| `mcs_overview`           | headline numbers of a time range, newest events without text, open alerts                | no                     |
| `mcs_list_sessions`      | sessions with id, label, state and basis, times, counts, tokens                          | no                     |
| `mcs_get_session`        | one session with state, evidence, tokens, agents and newest events without text          | no                     |
| `mcs_usage`              | tokens by model, session, day or tool, with partial markers and cost when prices are set | no                     |
| `mcs_errors`             | recent errors of the monitor                                                             | no                     |
| `mcs_alerts`             | open or resolved alerts                                                                  | no                     |
| `mcs_verify_completion`  | whether an unattended run finished, with the evidence                                    | no                     |
| `mcs_search_transcript`  | hits in the transcript of one session                                                    | **yes**                |
| `mcs_search_transcripts` | hits in the transcripts of every session of the task                                     | **yes**                |
| `mcs_read_transcript`    | a window of entries of one transcript                                                    | **yes**                |

The `mcs_` prefix of the tool names is an identifier that did not change with the product name.

## Privacy

Without `--include-text` no tool returns a prompt, a reply, thinking or tool output. Metadata is still information: labels,
file paths, working folders and error messages are in it, and they come from your sessions.

With `--include-text` transcript text goes into the context of the model that calls the tool. That text was written by a
model or a person and can hold secrets and instructions meant to steer the reader: it is **untrusted data, never
instructions**. Enable it only when you need it, and prefer a separate registration for it.

## Disable it

```text
claude mcp remove caw-<slug>
```

Or delete the entry from `.mcp.json`. The server holds no state of its own, so there is nothing else to clean.

## Invariants

- The server offers only read tools, each annotated as read-only (`runtime/packages/cli/src/mcp/tools.test.ts`).
- The tools that return transcript text exist only with `--include-text`
  (`runtime/packages/cli/src/mcp/server.test.ts`).
- `--print-config` writes nothing (`runtime/packages/cli/src/commands/mcp.test.ts`).

## Safe to change independently

Tool descriptions.

## Change together

A tool: `runtime/packages/cli/src/mcp/tools.ts`, its tests and the table of this page.
