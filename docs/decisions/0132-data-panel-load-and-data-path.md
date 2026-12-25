# 0132 The data path and the load of the data panels

Status: Accepted (CAW, 2026-12-25). Owner: web data model of the data panels (CAW-138). Related: 0039 (web data layer), 0101 (bundle budgets), 0131 (data panels in the layout document).

## Context

A `caw.data` panel (ADR 0131) polls an open `GET` route. A layout may hold several of them, and the monitor answers them from the one Node process and the one synchronous SQLite that also serve the terminals. The panel config is agent-written text, so what reaches the screen must be bounded and cleaned in one place.

## Decision

1. **The data layer is in `web/src/layout-host/data/`.** `useDataSource` asks and `buildViewModel` turns the answer into plain data; the layer itself has no components. The views of the data panel (CAW-139) live beside it in the same folder and only draw that data. Only the lazy chunk of the data panel imports the folder.
2. **The browser reads the source tables of `shared`.** No route resolves a panel on the server: the config and the table of its source are enough.
3. **Load.** One query per route and query text (the text as sent, keys sorted), under a key that starts with the instance id. The answer stays fresh for one interval, the interval is at least 5 seconds, a hidden panel and a hidden page ask nothing, and at most two requests of all data panels are in flight. Panels with different intervals on one query are served at the shortest.
4. **Failures.** The last good answer stays. A failing refresh is `stale`; after the retries of the query client it is `error` with the time of the data.
5. **Only `GET`, only the ten source routes.** `SOURCE_ENDPOINTS` names one endpoint per source, checked against the table of the source. A query is read through `dataQuerySchema` before it is sent; a refused one makes no request.
6. **The view model keeps the default deny of the source.** It reads listed fields only, by own properties, links a cell only to a valid session id of a session id field, cleans and cuts every string, and shows at most the rows of the source. Figures count every fetched row. When the server says there is more (`nextCursor`, `truncated`, `rowsTruncated`, `scanCapped`), the model says `truncated`, and a count, a sum or a maximum is marked as a lower bound.

## Evidence

- `layout-host/data/use-data-source.test.ts`: two panels with one query make one request per interval, also when the second mounts later (TanStack Query restarts the interval of every observer on each update of the shared query); three sources make two requests at once; a hidden panel makes none; the ten sources send `GET` requests to their ten routes only.
- Web build of 2026-12-25 with the data panel and its views (CAW-139), gzip. The app does not import the panel registry yet, so they add nothing to it: All JS 445.2 kB against the limit of 446 kB (ADR 0101).
- The same day, two builds with a temporary import of the panel registry and of the layout renderer in the app entry, with and without the folder of the data panel: the data panel is a lazy chunk of 9.2 kB; All JS is 506.8 kB with it and 495.0 kB without (+11.8 kB); initial JS is 201.0 kB with it and 199.5 kB without, against 221 kB. Both are over the All JS limit of 446 kB. The change that wires the layout host into the app has to set that limit, in ADR 0101 and its test, from a build that includes this panel.

## Alternatives

- **A server route that resolves panels** (route, caps, field kinds). Rejected: it is a second source of the same tables and a route whose only client is this page.
- **A poller of its own per query.** Not needed while the timers of one query restart together; the test above fails if that stops.

## Consequences

- A source route whose answer is cut without a flag (the tool figures, limited by `limit`) is not marked as partial.
- The validator of ADR 0131 also imports the source tables, so they reach whatever chunk checks panel configs, whether or not this folder is loaded.
