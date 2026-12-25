# Terminal lifecycle audit of the layout system: engine and server layers

The audit of invariant I1 (a layout never creates, resumes, kills, signals or resizes a process) and of what follows from it
for a session that runs while its layout changes. It covers the engine and the server layers; the browser layer (the web host
of the panels) is a separate audit.

## Method

Both layers use a real pseudo console and the fake claude of the testkit. The suites are part of the project `pty` and run on
Windows only (`npm run test:pty`).

| Layer  | File                                                                 | What runs                                                                                                        |
| ------ | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Engine | `runtime/packages/engine/test/terminal/layout-lifecycle.pty.test.ts` | The production terminal service and the real customization store, with the built-in panel types, in one process. |
| Server | `runtime/packages/server/test/terminal/layout-lifecycle.pty.test.ts` | One real app started through the built CLI, driven over HTTP and the terminal socket with one viewer attached.   |

Around each scenario the suites compare:

- the process: the same pid and start time (server: `createdAt` of the session and the answer of the process itself);
- what reached it: the log of the fake claude has no new line, so no byte was typed and no resize arrived;
- what a viewer sees: no new output and no new text frame, and a viewer that attaches now is replayed the same bytes;
- the viewers: the count is what it was (server: within 2 seconds);
- the processes of the run are the same ones (engine: the child registry of the service too);
- engine only: the terminal service reported no change.

A session that ends is the one scenario with an event of the terminal in it. The session that stays is compared from before
the other one ends to after the sweep, and the processes of the ended one are gone (server: the processes of the run are
those from before it was created). Server: both fake claudes write one log, so that log has no new typed byte and no new
resize. Engine: each writes its own log, the log of the session that stays has no new line, and the service reported no
change of that session.

## Scenarios and results

| Scenario                                                | Engine | Server |
| ------------------------------------------------------- | ------ | ------ |
| A batch of operations; hide and show the terminal panel | AUD-01 | AUD-21 |
| Tab switch (a layout that differs in the tab in front)  | AUD-02 | AUD-21 |
| Layout switch, undo, reset                              | AUD-01 | AUD-21 |
| Render failure that rolls the layout back               | AUD-03 | AUD-22 |
| Foreign file edit (tamper)                              | AUD-04 | AUD-23 |
| Inert preview: a proposal that nobody applies           | AUD-05 | AUD-23 |
| 50 random layouts                                       | AUD-06 | AUD-24 |
| 300-step fuzz                                           | AUD-07 | AUD-25 |
| A second client                                         | AUD-08 | AUD-26 |
| Slot rebind; a session that ends is swept from its slot | AUD-09 | AUD-27 |
| Failing writes and tick jobs of the store               | AUD-10 |        |
| Event streams cut and the monitor's source not readable |        | AUD-28 |

Every scenario passed. No defect was found in the engine or server code, so no product code changed. To see that the server
suite can fail, the hook that sweeps the slots when a session ends was removed from the built route module: AUD-27 then timed
out waiting for the sweep.

In the server suite a move is followed by what the page does when a panel is mounted again: a new socket, one `resize` with
the size the session has, and the old socket closed. The session ignores a size it already has, so the process sees nothing.

For AUD-28 the fake claude first writes a transcript that the monitor links to the session and tracks. The `projects` folder
of the Claude home is then replaced by a file, and the layout changes only after the ingestion health of the app
(`/api/v3/health/ingest`) reports the tracked transcript as missing.

## Observations

- The server applies the size floor by clamping (20 columns by 5 rows), so a `resize` for a tiny box would resize the process
  rather than be dropped. Keeping such a frame off the wire is the work of the size gate of the web host; the browser audit has
  to prove it.
- While the files of the store were tampered with, the snapshot says `tampered` until the person applies something or rejects
  the proposal. That is by design (ADR 0121).
- The layout routes never remove their listener on the terminal sessions. The app and its terminal host end together, so
  nothing outlives them.

## Not covered here

- What the browser sends: the number of socket frames per move, the size floor, and the mount behaviour of the terminal panel.
- A monitor that stalls, as opposed to one that cannot read its source (ADR 0079 keeps both in one process).
- Linux and macOS: terminals are Windows only, so the `pty` suites skip there.
