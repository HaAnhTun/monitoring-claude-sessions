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

## Not built yet

The proposal bar, the preview, the undo notice and the layout menu of CAW-124 need the layout host of CAW-123. Their decisions are added here with them. One gap is known:
the body of `layoutUndo` takes `to` only, so a browser cannot say which applied layout it means to undo. An undo notice that must not undo a newer change needs a base hash in that
body and the check in the store.

## Alternatives

- **The browser's own revalidation** (no `If-None-Match` from the page). Rejected: the page would parse and validate the full answer on every poll.
- **The events stream instead of a poll.** Rejected: that stream is of the terminals, and a layout has no part in it (0123, decision 9).
- **A higher limit for every write.** Rejected: the server takes more on two routes only.

## Consequences

- The endpoint names of the layout point into `layoutRoutes`, so a test that walks every endpoint walks both tables.
- No page imports the hooks yet, so the schemas of the layout routes are not in the bundle. The first page that does pays their weight (0123, 0101).
