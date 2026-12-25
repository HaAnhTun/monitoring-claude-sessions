# HTTP API (v3)

This document explains the conventions of the HTTP API, its endpoint groups, the live stream and the two terminal channels.

Applies to: 4.x

Read next: [api/reference.md](api/reference.md), [architecture.md](architecture.md), [security.md](security.md),
[agent-control.md](agent-control.md)

The server of an instance (a task or the user instance) listens on `127.0.0.1:<port>` only. The full, generated contract (every
route, its parameters, its response schema and its errors) is [api/reference.md](api/reference.md), generated from the route
registry `runtime/packages/shared/src/api/routes.ts`; the JSON Schemas are under `schemas/api/`.

## Rules

- A task instance is read-only: every route it serves is a `GET`, except `POST /api/v3/ingest/nudge`, whose body carries no
  data. The user instance adds the routes that start, write to and kill terminals; they are `POST` routes behind the access code
  (see "Writes and the access code") or, for agent control, behind the secret of a grant (see "Agent control").
- The `Host` and `Origin` checks below are a safeguard, not authentication.
- The web UI is served from `/` with a strict Content Security Policy and loads nothing from the network.

## Conventions

| Topic            | Rule                                                                                                                                                                                      | Source                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Answer           | JSON (`application/json`); the export is JSON lines (`application/x-ndjson`), the streams are `text/event-stream`                                                                         | `shared/src/api/routes.ts`                         |
| Response headers | `X-Request-Id` (`r-` and 12 characters), `X-MCS-Instance`, `X-MCS-Runtime` (version and code stamp), `Cache-Control: no-store`                                                            | `server/src/http/guards.ts`, `server/src/app.ts`   |
| Errors           | `{"error":{"code","message","requestId","details"}}`; the message is one fixed English sentence per code, `details` name a path and an issue code and never a value                       | `shared/src/api/errors.ts`, `server/src/errors.ts` |
| Lists            | `items`, `nextCursor`, `asOfSeq`, `total`, `totalIsLowerBound`, `limit`; `total` is filled when `includeTotal=1` is asked and the route counts                                            | `shared/src/api/entities.ts`                       |
| Pagination       | a keyset cursor, opaque and at most 512 characters, bound to the route, the sort, the direction and the filters; another use answers `cursor_invalid`                                     | `shared/src/api/cursor.ts`                         |
| Filters          | one query key per filter; values of a comma list are OR, filters are AND; a flag is `1`; numbers are plain digits; a repeated key is `param_repeated`, an unknown key `validation_failed` | `shared/src/api/filters.ts`                        |
| Time window      | `range` (`1h`, `6h`, `24h`, `7d`, `30d`, `all`), or `from` with an optional `to`, or `window=1` (the `window_hours` of the instance); they exclude each other (`range_invalid`)           | `filters.ts`                                       |
| Sort             | `sort` and `dir` (`asc`, `desc`); sessions sort by `lastActivity`, `started`, `duration`, `tokens`, `state`, `label` or `errors`                                                          | `filters.ts`                                       |
| Times            | output is ISO-8601 UTC with milliseconds and `Z`; input takes `Z` or an offset                                                                                                            | `shared/src/api/time.ts`                           |
| Ids              | provider ids as they are; a session is addressed by its UUID                                                                                                                              | `shared/src/api/ids.ts`                            |
| Compatibility    | clients ignore unknown fields: fields may be added within v3                                                                                                                              | ADR 0026                                           |

## Request guards

Every request passes these in order (`server/src/http/guards.ts`):

1. A request id and the instance headers.
2. `Host` must be exactly `127.0.0.1:<port>` or `localhost:<port>` (`403 host_not_allowed`).
3. `Origin`, when sent, must be that of the server (`403 origin_not_allowed`); `Sec-Fetch-Site: cross-site` is refused, and
   `same-site` on every method but `GET` (`403 cross_site_request`).
4. The URL is at most 8192 characters (`414 uri_too_long`).
5. The method must be one of the route (`405 method_not_allowed`; `OPTIONS` too, so no preflight succeeds).
6. A `POST` needs `Content-Type: application/json` and `X-MCS-Request: 1` (`403 csrf_rejected`). The one exception is the nudge,
   which takes JSON of at most 256 bytes, no `Origin` and only the id of this instance (`409 instance_mismatch`).
7. The access of the route (see "Writes and the access code").

No answer carries a CORS header.

## Endpoint groups

| Group                              | Routes                                                                                                                                                                                                                                                               |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Health and identity                | `/api/v3/health`, `/api/v3/health/ingest`, `/api/v3/instance`, `/api/v3/config`, `/api/v3/errors`; `/api/health` (compatibility body read by the CLI)                                                                                                                |
| Overview and panels                | `/api/v3/overview`, `/api/v3/panels/:key`                                                                                                                                                                                                                            |
| Sessions                           | `/api/v3/sessions`, `/api/v3/sessions/:sessionId` and its `agents`, `timeline`, `tool-calls`, `transitions`, `usage`                                                                                                                                                 |
| Transcript                         | `/api/v3/sessions/:sessionId/transcript` (a window read from the file on request), `.../transcript/locate`                                                                                                                                                           |
| Across sessions                    | `/api/v3/agents`, `/api/v3/events`, `/api/v3/events/:eventId`, `/api/v3/tool-calls`, `/api/v3/completion`                                                                                                                                                            |
| Search, analytics, export          | `/api/v3/search/transcript`, `/api/v3/search/transcripts`, `/api/v3/analytics/usage`, `/api/v3/analytics/series`, `/api/v3/analytics/tools`, `/api/v3/export`                                                                                                        |
| Work items                         | `/api/v3/work-items`, `/api/v3/work-items/:workItemId`                                                                                                                                                                                                               |
| Alerts                             | `/api/v3/alerts`, `/api/v3/alerts/rules` (read only; the rules are evaluated inside the monitor)                                                                                                                                                                     |
| Ingestion                          | `POST /api/v3/ingest/nudge`, `/api/v3/ingest/probes/:probeSessionId`                                                                                                                                                                                                 |
| Live updates                       | `/api/v3/stream`                                                                                                                                                                                                                                                     |
| Sign-in (user instance)            | `/api/v3/auth/session`, `POST /api/v3/auth/exchange`, `POST /api/v3/auth/logout`                                                                                                                                                                                     |
| Folders and resume (user instance) | `/api/v3/folders`, `POST /api/v3/folders`, `POST /api/v3/folders/:key/remove`, `/api/v3/sessions/:sessionId/resume`                                                                                                                                                  |
| Terminal (user instance)           | `/api/v3/terminal/state`, `/api/v3/terminal/events`, `/api/v3/terminal/restorable`; `POST /api/v3/terminal/sessions`, `.../sessions/:name/kill`, `.../pick-folder`, `.../resume`, `.../open-native`, `.../restorable/forget`; the socket `.../sessions/:name/socket` |
| Layout (user instance)             | `/api/v3/layout` and below it ("Layout routes")                                                                                                                                                                                                                      |
| Agent control (user instance)      | below `/api/v3/terminal/control/` (a person) and `/api/v3/control/` (a grant)                                                                                                                                                                                        |

One example per group, against a task instance on port 8765. The answers are shortened; `<sessionId>` stands for a real id.

**Health and identity**

```bash
curl http://127.0.0.1:8765/api/v3/health
```

```json
{
  "checkedAt": "2026-01-01T10:00:00.000Z",
  "status": "ok",
  "instanceId": "<uuid>",
  "asOfSeq": 127,
  "epoch": "4e95f22f",
  "runtime": { "version": "4.0.0" }
}
```

**Overview and panels** (a panel that the configuration switches off is `404 panel_disabled`)

```bash
curl http://127.0.0.1:8765/api/v3/panels/machine
```

```json
{
  "key": "machine",
  "status": "ok",
  "generatedAt": "2026-01-01T10:00:00.000Z",
  "sources": [{ "source": "memory", "status": "ok" }]
}
```

**Sessions**

```bash
curl "http://127.0.0.1:8765/api/v3/sessions?state=active&sort=lastActivity&limit=1&includeTotal=1"
```

```json
{
  "items": [
    {
      "id": "<sessionId>",
      "label": "build step F",
      "state": {
        "state": "working",
        "basis": "observed",
        "confidence": "high",
        "rule": "S-7b",
        "evidence": [
          { "kind": "transcript:tool_open", "text": "tool Bash open for 33s" }
        ]
      }
    }
  ],
  "nextCursor": "<cursor>",
  "asOfSeq": 127,
  "total": 2,
  "totalIsLowerBound": false,
  "limit": 1
}
```

**Transcript** (access `reader`)

```bash
curl "http://127.0.0.1:8765/api/v3/sessions/<sessionId>/transcript?limit=2"
```

```json
{
  "sessionId": "<sessionId>",
  "agentId": "main",
  "total": 8,
  "from": 6,
  "next": 8,
  "events": [{ "i": 6, "k": "say", "text": "..." }]
}
```

**Across sessions**

```bash
curl "http://127.0.0.1:8765/api/v3/completion?label=build%20step%20F"
```

```json
{
  "outcome": "not_terminal",
  "state": "working",
  "basis": "observed",
  "confidence": "high",
  "sessionId": "<sessionId>",
  "ruleId": "S-7b",
  "resolvedBy": "label",
  "candidates": 1,
  "asOfSeq": 127
}
```

**Search, analytics, export** (search and export are `reader`; the export holds metadata only unless content is asked for)

```bash
curl "http://127.0.0.1:8765/api/v3/export?include=sessions"
```

```json
{
  "type": "header",
  "format": "mcs.export/1",
  "include": ["sessions"],
  "redaction": "standard",
  "includeContent": false
}
```

A search answer says what it did not search (`coverage`, `complete`, `partial`).

**Work items**

```bash
curl http://127.0.0.1:8765/api/v3/work-items
```

```json
{
  "asOfSeq": 127,
  "derivation": "...",
  "items": [
    {
      "id": 10,
      "key": "label:build step F",
      "title": "build step F",
      "source": "label",
      "rule": "W-LBL"
    }
  ]
}
```

**Alerts**

```bash
curl http://127.0.0.1:8765/api/v3/alerts
```

```json
{
  "items": [],
  "nextCursor": null,
  "asOfSeq": 127,
  "total": null,
  "totalIsLowerBound": false,
  "limit": 50
}
```

**Ingestion** (sent by the hook handler; see [hooks.md](hooks.md))

```bash
curl -X POST -H "Content-Type: application/json" -d '{"instanceId":"<uuid>"}' http://127.0.0.1:8765/api/v3/ingest/nudge
```

**Sign-in, folders, terminal** (user instance, port 7690; a session cookie and, for a `POST`, the exact `Origin` and `X-MCS-Request`)

```bash
curl http://127.0.0.1:7690/api/v3/auth/session
curl -b cookies.txt http://127.0.0.1:7690/api/v3/folders
curl -b cookies.txt -H "Origin: http://127.0.0.1:7690" -H "Content-Type: application/json" -H "X-MCS-Request: 1" \
  -d '{"sessionId":"<sessionId>","fork":true}' http://127.0.0.1:7690/api/v3/terminal/resume
```

The first answers `{"authenticated":false}` without a cookie; the last answers `{"session":{...}}`.

**Agent control** (the secret of a grant, no `Origin`)

```bash
curl -H "Authorization: Bearer $CAW_GRANT" -H "Content-Type: application/json" -H "X-MCS-Request: 1" \
  -d '{"text":"run the tests"}' http://127.0.0.1:7690/api/v3/control/sessions/<name>/prompt
```

The answer holds a `token` for the turn, `submittedAt`, the state and `duplicate`.

## Writes and the access code

The routes of the terminal and of the access code exist on the user instance only; a task instance answers
`404 route_not_found` for them. Every route says who may call it (the `Access:` line of the reference):

| Access    | Who may call                                                                                                                                                                     | Routes                                                                                                                                                                                                                                                                                                                                  |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open`    | any local client that passes the `Host` and `Origin` checks                                                                                                                      | the monitor routes (lists, counts, health, the stream) and `authSession`                                                                                                                                                                                                                                                                |
| `reader`  | a valid session cookie, or, on `GET` and `HEAD` only, the control token of the instance (`run/control.token`) as `Authorization: Bearer <token>`; served open on a task instance | the nine routes that return transcript content: `transcriptWindow`, `transcriptLocate`, `searchTranscript`, `searchTranscripts`, `export`, `getEvent`, `listToolCalls`, `sessionToolCalls`, `sessionTimeline`                                                                                                                           |
| `ticket`  | the one-time access code in the body                                                                                                                                             | `authExchange`                                                                                                                                                                                                                                                                                                                          |
| `session` | a valid session cookie                                                                                                                                                           | `authLogout`, `terminalState`, `terminalEvents`, `terminalSocket`, `terminalCreateSession`, `terminalKillSession`, `terminalPickFolder`, `terminalResume`, `terminalOpenNative`, `terminalRestorable`, `terminalRestorableForget`, `listFolders`, `addFolder`, `removeFolder`, `sessionResume`, the eight `control*` routes of a person |
| `grant`   | the secret of a control grant as `Authorization: Bearer <secret>`, with no `Origin` and no `Sec-Fetch-Site`                                                                      | the nine routes below `/api/v3/control/`                                                                                                                                                                                                                                                                                                |

Lists, counts, labels and working folders of every project stay `open` to local clients, so the command line, the skill and the
MCP server keep working; the control token is accepted on `reader` routes and nowhere else, and never on a `POST`.

**Signing in.** A one-time access code (43 characters, valid once and for 120 seconds, at most four outstanding) is minted over
the control channel and printed by the command line tool in a link `http://127.0.0.1:<port>/#code=<code>`. The code is in the
fragment, so it never reaches a log, a `Referer` header or the request line. The page posts it once:

- `POST /api/v3/auth/exchange` with `{"code": "<code>"}` answers `200 {"authenticated": true}` and sets
  `caw_<first 8 hex characters of the instance id>=<credential>; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400`. The cookie
  holds a different value from the code (a credential of 43 characters), so the printed code is useless once exchanged.
- A wrong, expired or used code is `401 access_code_invalid`. After eight wrong codes within 60 seconds every wrong code is
  `429 access_rate_limited` with `Retry-After`; a valid code still redeems.
- A credential lives 24 hours at most and 12 hours without a request; at most 16 are valid at once (the oldest is revoked).
  `POST /api/v3/auth/logout` revokes the credential of the cookie: its terminal sockets close with 4003 and its event streams
  end. A restart of the instance invalidates every credential.

**What a write needs**, checked in this order: the `Host` is `127.0.0.1:<port>` or `localhost:<port>`; the `Origin` header is
present and exactly `http://127.0.0.1:<port>` or `http://localhost:<port>` (`403 origin_not_allowed`; the terminal socket needs
it too); `Content-Type: application/json` and `X-MCS-Request: 1` (`403 csrf_rejected`); the session cookie
(`401 access_required` with `WWW-Authenticate: CAW-Access`); a JSON body of at most 4096 bytes in strict UTF-8
(`413 payload_too_large`, `400 body_invalid_json`) that matches a strict schema (`400 validation_failed`; `details` name the
path and the issue code, never the value). A refused write closes the connection without reading its body. No route takes a
command line, arguments or an environment: the host plans and builds `claude` itself.

## Restore list

`GET /api/v3/terminal/restorable` lists the conversations of the last run that can be offered for resume, with why one cannot (`available`, `policy`, `lastRun`,
`entries`, `spacingMs`, `maxSessions`). `POST /api/v3/terminal/restorable/forget` with `{"ids": [...]}` removes entries and nothing else. Both take the session
cookie only; there is no route that starts a list of sessions (a restore is `terminalResume`, one at a time). See [session-restore.md](session-restore.md).

## Agent control

Two route families that never mix ([agent-control.md](agent-control.md), ADR 0116). The full shapes are in [api/reference.md](api/reference.md).

| Who                       | Routes                                                                             | What                                                                           |
| ------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| a person (session cookie) | `GET /api/v3/terminal/control/state`, `GET .../control/audit`                      | the view (mode, grants, controlled sessions, notes) and the newest audit lines |
| a person                  | `POST .../control/mode`, `.../pause`, `.../resume`                                 | the switch                                                                     |
| a person                  | `POST .../control/grants`, `.../grants/:id/revoke`, `.../sessions/:name/take-over` | grants                                                                         |
| an agent (grant)          | `GET /api/v3/control/grant`, `GET`/`POST /api/v3/control/sessions`                 | what the grant allows; list and start sessions                                 |
| an agent                  | `POST .../sessions/:name/prompt`, `GET .../wait`, `GET .../result`                 | type one prompt, wait, read the answer of a turn                               |
| an agent                  | `POST .../sessions/:name/interrupt`, `.../kill`, `.../note`                        | interrupt, end a started session, put a note                                   |

A route of an agent is refused in this order: any `Origin` (`403 origin_not_allowed`), any `Sec-Fetch-Site` (`403 cross_site_request`), control not on
(`403 control_disabled`), the secret (`401 grant_required` with `WWW-Authenticate: CAW-Grant`, or `429`). Its own error codes: `prompt_invalid` (400),
`grant_required` (401), `control_disabled`, `grant_scope` (403), `grant_not_found` (404), `session_busy`, `session_blocked`, `not_observable`, `human_active`,
`session_replaced`, `taken_over`, `spawn_launch_unsafe` (409), `control_budget` (429), `prompt_unverified` (503), `prompt_stalled`, `interrupt_stalled` (504). The
terminal event stream also carries a `control` frame (the latest view). The control channel has `control-status` and `control-pause`; nothing on it turns control
on. The exit codes of the `term` commands are in [agent-control.md](agent-control.md).

## Layout routes

Sixteen `GET` and `POST` routes below `/api/v3/layout` serve the layout of the Workspace page, on the user instance only
([ADR 0123](decisions/0123-layout-routes.md); the shapes are in [api/reference.md](api/reference.md), the files behind them in
[customization/store.md](customization/store.md)). The reads are `reader` (the slot table, which names sessions, is `session`),
every write is `session`, and a grant of agent control opens none. While customization is off every write but the switch of
customization answers `layout_disabled`. `GET /api/v3/layout` has a weak `ETag`. No route starts, writes to, resizes or ends
a process.

## Live updates

`GET /api/v3/stream` is a server-sent event stream over the change log (ADR 0025, `server/src/stream/`). The first line is
`retry: 3000`.

| Event       | Data                                                                                         | Meaning                                                                                                                            |
| ----------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `hello`     | `instanceId`, `epoch`, `headSeq`, `heartbeatMs`, `serverTime`, `runtimeVersion`, `codeStamp` | sent first                                                                                                                         |
| `change`    | `seq`, `at`, `instanceId`, `kind`, `op`, `sessionId`, `data`                                 | one committed change; `data` is the new entity, or `null` when it is gone or unreadable and the client reads it again              |
| `heartbeat` | `headSeq`, `epoch`, `serverTime`                                                             | every 15 seconds                                                                                                                   |
| `reset`     | `headSeq`, `reason`                                                                          | the client must read again: `cursor_too_old` (more than 2000 behind, or pruned), `cursor_ahead`, `epoch_changed`, `cursor_invalid` |

The kind and op pairs are `session/upsert`, `session/delete`, `agent/upsert`, `workflow/upsert`, `tool_call/upsert`,
`event/append`, `transcript/append`, `work_item/upsert`, `usage/invalidate`, `alert/upsert`, `health/upsert` and
`attempt/upsert`. A client resumes with the `Last-Event-ID` header, or `since=<seq>` and `epoch=<epoch>`; `epoch` changes when the
database is opened again, so a cursor of an earlier server is not trusted. At most 16 streams run per instance
(`503 stream_limit`), and a client that does not read for 30 seconds is dropped. Frames are published only after the commit.

```bash
curl -N http://127.0.0.1:8765/api/v3/stream
```

## Terminal socket

`GET /api/v3/terminal/sessions/:name/socket` (`terminalSocket`, access `session`) upgrades to a WebSocket (RFC 6455, version 13)
that carries one terminal. `:name` matches `^[A-Za-z0-9_-]{1,64}$`. The handshake must offer the subprotocol `caw.terminal.v1`
(the server selects it), carry the cookie and an exact `Origin`, and runs through the same checks as any other request. No
compression is negotiated. A refusal is the normal JSON error envelope on the connection, with no `101`, and the connection
closes:

| Status | Code                                                           | When                                                                                                                                                                                                                                                                                                                                                                                         |
| ------ | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 426    | `upgrade_required`                                             | not a WebSocket upgrade (a plain `GET`, `Upgrade: h2c`, an `Upgrade` that is a list or anything but `websocket`); the answer carries `Upgrade: websocket`                                                                                                                                                                                                                                    |
| 401    | `access_required`                                              | no valid cookie                                                                                                                                                                                                                                                                                                                                                                              |
| 403    | `host_not_allowed`, `origin_not_allowed`, `cross_site_request` | the usual checks; a missing `Origin` is `origin_not_allowed`                                                                                                                                                                                                                                                                                                                                 |
| 400    | `validation_failed`                                            | a bad name, a key that is not 16 bytes in base64, a version other than 13, a `Sec-WebSocket-Protocol` list that cannot be parsed (an empty element, a duplicate, a character that is not a token character; `invalid_format`) or that does not offer `caw.terminal.v1` exactly as written, so `CAW.TERMINAL.V1` does not count (`invalid_value`); `details` name the header, never its value |
| 503    | `terminal_unavailable`                                         | this system cannot run terminals                                                                                                                                                                                                                                                                                                                                                             |
| 404    | `terminal_not_found`                                           | no session of that name                                                                                                                                                                                                                                                                                                                                                                      |
| 503    | `stream_limit`                                                 | 32 sockets on the instance or 8 on one session                                                                                                                                                                                                                                                                                                                                               |
| 503    | `shutting_down`                                                | the server is stopping                                                                                                                                                                                                                                                                                                                                                                       |

**Frames (protocol v1).** Binary frames carry terminal bytes, text frames carry protocol messages; a client sends binary to the
terminal and routes every text frame of the server to its protocol handler, never to the terminal.

| Direction        | Frame                   | Meaning                                                                                                                           |
| ---------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| client to server | binary                  | raw input bytes, written to the process unchanged; at most 262144 bytes per message (`TERMINAL_INPUT_MAX_BYTES`), else close 1009 |
| client to server | text, at most 256 bytes | `{"type":"resize","cols":n,"rows":n}` with whole numbers from 1 to 1000; clamped to 20 to 500 columns and 5 to 200 rows           |
| server to client | text                    | `{"type":"ready","v":1,"cols","rows","replayBytes","viewers"}` first, before any byte                                             |
| server to client | binary                  | the replay snapshot in chunks of at most 64 KiB (`replayBytes` in all), then live output in frames of at most 64 KiB              |
| server to client | text                    | `{"type":"live"}` once the replay is sent                                                                                         |
| server to client | text                    | `{"type":"size","cols","rows"}` to every viewer when any viewer resizes (the last resize wins)                                    |
| server to client | text                    | `{"type":"exit","code","signal"}` after the last output, then the close 4000 (4001 when the kill route ended it)                  |

The replay snapshot and the subscription to live output are one step, so no byte is lost or sent twice between them. Several
viewers may watch one session; the server never echoes input. A malformed text frame (not JSON, a wrong shape, an unknown
`type`, an extra key, a float or a size outside 1 to 1000) closes with 1008; a text frame over 256 bytes closes with 1009; an
unmasked client frame or a reserved bit closes with 1002. The schemas are in
[`schemas/api/terminal-socket.schema.json`](../schemas/api/terminal-socket.schema.json).

**Close codes** (a client tells them apart by number; the reason is a fixed token, never request data):

| Code | Reason           | Meaning                                                                            | A client                                          |
| ---- | ---------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------- |
| 1000 |                  | the client leaves                                                                  |                                                   |
| 1001 | `shutting_down`  | the server is stopping                                                             | reconnects with back-off                          |
| 1002 |                  | protocol error (unmasked frame, reserved bit)                                      |                                                   |
| 1008 | `bad_message`    | a malformed text frame                                                             |                                                   |
| 1009 | `too_big`        | a message over its limit                                                           |                                                   |
| 1011 | `internal_error` | the host failed                                                                    |                                                   |
| 1013 | `slow_consumer`  | the connection holds more than 4 MiB it has not read (beyond the replay just sent) | reconnects; the replay re-synchronises the screen |
| 4000 | `exited`         | the process ended                                                                  | does not reconnect                                |
| 4001 | `killed`         | the kill route ended the process                                                   | does not reconnect                                |
| 4003 | `signed_out`     | logout, or the credential expired or was revoked                                   | shows the locked state                            |

**Backpressure and liveness.** Output is sent as frames of at most 64 KiB, one per turn of the event loop. The process is never
slowed down for a viewer: a viewer that holds more than 4 MiB (or whose output waits for more than 4 MiB) is closed with 1013
and may reconnect for the replay (the replay buffer is 1 MiB by default, `terminal.replayBytes`, and is kept in memory only). The server pings every 30 seconds; a connection that did
not answer by the next tick is terminated. The same tick closes the sockets of a credential that expired. At shutdown every
socket is closed with 1001 and what is still open after one second is terminated. The server logs counts and close codes only,
never a session name, a folder, a keystroke or a byte of output.

## Terminal events

`GET /api/v3/terminal/events` (`terminalEvents`, access `session`) is a server-sent event stream for the session list, so that a
session started in another tab appears and one that exited leaves at once:

- `retry: 3000`, then `hello` (`instanceId`, `epoch`, `serverTime`, `heartbeatMs`), then `sessions` (`version` and the full list
  of live sessions, at most 64), sent on connect and after every change, coalesced to one frame per 50 ms, then `heartbeat`
  (`serverTime`) every 15 seconds.
- Latest wins: a frame is the whole list, so a client keeps the highest `version` and nothing is queued or replayed. A client
  that does not read for 30 seconds is dropped and reconnects.
- At most 8 streams on the instance; the ninth is `503 stream_limit`, answered before any byte of the stream. A browser keeps
  one stream for all its tabs (ADR 0087).
- State and token counts of a row are not on this stream: the row carries a `link` to the monitored session, and the page
  joins it with the monitor stream and the usual queries.

`GET /api/v3/terminal/state` answers the same list once and is the polling fallback while the stream is down. The schemas are in
[`schemas/api/terminal-events.schema.json`](../schemas/api/terminal-events.schema.json). The decisions behind both channels are
in [ADR 0087](decisions/0087-terminal-socket-protocol-and-event-channel.md).

## Session states

`state` is one of `running`, `working`, `waiting_input`, `waiting_tool`, `waiting_agent`, `turn_ended`, `completed`, `failed`,
`stale`, `unknown`, each with evidence, a `basis` and a `confidence`. A transcript alone never yields `completed`: a finished turn
is `turn_ended`. See [architecture.md](architecture.md), "State model"; who may read and write what, in [security.md](security.md).

## Invariants

| Invariant                                                                         | Proof                                                                  |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Every route is in the registry, and the generated reference and schemas match it  | `runtime/tests/tooling/schemas-drift.test.ts`, `npm run schemas:check` |
| Only the listed routes write, and each write passes the guard chain of its access | `runtime/packages/server/src/route-adapter.test.ts`, TC-SEC-12         |
| A foreign `Host` or `Origin` is refused                                           | SEC-02 and SEC-03, `runtime/tests/security/host-origin.test.ts`        |
| A cross-site or form request cannot write                                         | SEC-04 and SEC-05, `runtime/tests/security/csrf.test.ts`               |
| Errors repeat nothing that the client sent                                        | SEC-09, `runtime/tests/security/headers.test.ts`                       |
| A slow stream client costs a bounded buffer and is replayed or reset              | `runtime/packages/server/src/stream/hub.test.ts`                       |

## Safe to change independently

- A new optional response field (clients ignore unknown fields).
- The text of an error message; the code is the contract.

## Change together

- A route: `shared/src/api/routes.ts`, its handler, its access row, `npm run schemas`, the web client (`web/src/data/endpoints.ts`)
  and this document.
- A new change kind: the database `CHECK` of `changes` (a new migration), `shared/src/api/stream.ts`, the hydrator in
  `server/src/stream/` and the web reconciler.
