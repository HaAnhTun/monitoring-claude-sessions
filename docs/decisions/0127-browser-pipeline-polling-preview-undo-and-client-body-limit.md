# 0127 The browser side of the layout routes: an ETag poll, writes into the cache, and a body limit per call

Status: Accepted (CAW, 2026-12-25). Owner: web area (CAW-124). Extends 0099 (the writes of the browser).
Related: 0122 (slots and the render report), 0123 (layout routes), 0124 (the panel registry).

## Context

The layout routes (0123) are served by the user instance. A browser has to see a change that a file edit or a proposal of an agent made, without the events stream of the terminals,
and it has to send operation batches of up to 16 KiB and reports of up to 8 KiB through a client that refused every body over 4 KiB.

## Decision

1. **A poll with a condition.** `ApiClient.getIfChanged` sends the tag it holds as `If-None-Match` and reads a 304 as "not modified"; a 304 to a request with no condition stays a
   failure. `useServerLayout` polls `GET /layout` every 2 s while the page is visible and on focus, keeps the same object on a 304, and asks once a minute while the server says
   that customization is off. It sends nothing on a task instance or without the session cookie. The last good answer stays, marked as degraded, when a poll fails.
2. **No new feature flag.** `GET /instance` says which kind of instance it is, and only the user instance has the routes; whether customization is on is `enabled` of the answer.
3. **A body limit per call.** `post` keeps 4096 bytes unless the call passes `maxBodyBytes`, which is the number of the route definition. The guard stays a programming error
   before any request.
4. **A write goes into the cache.** The snapshot a write answers replaces the cached one after the poll in flight is cancelled, with no tag, so the next poll takes a full answer.
   No write is retried; a refused one reads the layout again.
5. **Panels cannot import the write module** (`useLayoutMutations` is in the banned list of 0124).
6. **The layout bar is part of the host frame.** It stands above the layout on the Workspace page, once the server has answered a signed-in browser: the title of the layout and a
   menu with switch, "Undo last change", "Reset to the built-in layout" (after a question) and the switch of customization. While customization is off the bar holds the menu only,
   so the person can turn it on; a proposal that waits is not shown then.
7. **A proposal is shown, never applied by itself.** The bar says who proposed it (an agent, an edited file, a person), the request and the assumptions as text, the changes, and
   offers Preview, Apply and Reject. Apply sends the hash of the candidate that was shown. A stale or invalid proposal cannot be applied. Reject leaves an edited layout file as it is.
8. **A preview is inert.** `?preview=<pid>` draws the candidate with every panel that may act (`preview: 'inert'`, 0124) as a frame: its module is not loaded, so no socket opens,
   and nothing is written. Customization that is off, or a browser without the session, ignores the parameter.
9. **An undo names what it takes back.** The body of `layoutUndo` takes `baseHash` (an extension of 0123): when it is not the hash of the applied layout, the server answers
   `layout_stale` and nothing changes. The notice after an apply stays 30 s and sends the hash the apply produced; the menu item sends the hash of the layout on the screen.
10. **A resize is its own consent** (CAW-125). A size the person gives a splitter, by pointer or keyboard, is written as `resize` operations with the hash of the layout it was
    made on, without a proposal: after 600 ms of quiet, one request at a time, and only when a dry run keeps the dragged proportions. A layout that changed elsewhere wins and the
    page says that the size was not saved. Sizes the page itself narrowed or folded are not written. Only the layout of the server is written, never a preview.

## Alternatives

- **The browser's own revalidation** (no `If-None-Match` from the page). Rejected: the page would parse and validate the full answer on every poll.
- **The events stream instead of a poll.** Rejected: that stream is of the terminals, and a layout has no part in it (0123, decision 9).
- **A higher limit for every write.** Rejected: the server takes more on two routes only.
- **A check of the hash in the browser before an undo.** Rejected: a change between the check and the write would be undone.
- **A toast for the undo.** Rejected: a toast has no button and lasts a few seconds; the menu item is the path by keyboard that outlives the notice.

## Consequences

- The endpoint names of the layout point into `layoutRoutes`, so a test that walks every endpoint walks both tables.
- The Workspace page pays the weight of the schemas of the layout routes and of the bar (about 4.5 kB of all JavaScript; the limits of 0101 hold as they are).
- On the user instance the Workspace page has one more row for the layout bar, also while customization is off.
