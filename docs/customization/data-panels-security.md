# What a data panel can and cannot do

A data panel (`caw.data`) is a table, a list or figures over one source of the monitor, written in the layout document
([data-panels.md](data-panels.md)). It holds no code. An agent may write one, so this page says what that agent, or anyone who
can write the files, gains by it. Each statement is held by a test; the ids (AUD-nn) are in the security audit of the data
panels in the design notes of the repository.

## The ceiling

A data panel reads one of ten sources and draws it. The sources are the allow-list, and the allow-list is the ceiling: ten read
routes that any local program of the person can already call without a credential, each with a closed list of query keys and
fields. What a panel reads is at most counts, states, tokens and times (class D1) or, for `sessions`, `agents`, `events` and
`work-items`, also labels, titles and summaries that may carry prompt text and paths (class D2).

## Never

A data panel never:

- reads transcript text, search results, exports or a single event, and never reads terminal output;
- writes, starts, stops or types anything: it sends `GET` requests only;
- names a session, a project, a work item or an agent, pages through a list, or asks for an absolute time;
- shows a field its source does not list;
- makes a link to an address: the only thing a cell can open is a session of this monitor;
- runs script or markup of a source or of a config: every value is text, cleaned of hidden characters and cut;
- talks to another origin.

## Who can do what

| Adversary | What it can try | What stops it, or what it gets |
|---|---|---|
| An agent that proposes a panel | Name another route, a session, a field with free detail | Refused at `validate` and at `propose`; nothing is staged. Within the list, the person sees what the panel reads before Apply |
| A process of the same user that writes the layout files while CAW runs | Widen a panel behind the person's back | The served layout does not change; the edit becomes a proposal that says so, or is refused past the list |
| The same process, before CAW starts | Write any layout into the files | The files are trusted at a cold start. A config past the list still asks nothing: the page does not draw that document |
| Text from a transcript (a prompt, a command, a tool name) | Markup, hidden or reversing characters, very long text, words that imitate CAW | Drawn as text, cleaned and cut. The first line of a data panel is fixed and says it is one, and it has no input field |
| A prompt-injected agent inside a CAW terminal | Mint an access code, sign in and click Apply | Not stopped by the click. It gains a panel under the same ceiling: it shows D1 and D2 and can send them nowhere |
| A panel that fails or a source that hangs | Take the page or the terminals down | The panel is switched off after three crashes; at most two requests of data panels are in flight, a hidden panel asks nothing, and the refresh is never under 5 seconds |

## Honest limits

1. **Approval is consent and audit, not a boundary.** A process of the same user can get what a signed-in browser has. The
   boundary is the ceiling above, not the Apply button.
2. **D2 text is on the screen.** A panel over sessions or events can show words of your prompts and folder names. It cannot send
   them anywhere; whoever sees your screen can read them.
3. **A switch has no consent line.** Switching to a saved layout applies its file as it is at that moment (within the
   allow-list).
4. **A search is free text.** The `q` of a source is stored in the layout file as written; it could hold an id or a path as a
   search word. It selects rows and gives no further power.
5. **Some D1 words come from transcripts.** Model, tool and MCP server names are whatever the transcript says. They are drawn as
   text.
6. **The load bound is per page.** Each open tab asks for its own panels.
