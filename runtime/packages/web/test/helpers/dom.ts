// The DOM of a hook rendered under Node (CAW-173): a happy-dom window of which only `window` and `document` become
// globals. `fetch`, `AbortController` and the streams stay Node's, so requests reach a real server with no browser rules in
// between. A test that renders a hook imports this file BEFORE anything that loads React or TanStack Query: both look for
// the DOM when they are loaded.
import { Window } from 'happy-dom';

const dom = new Window();
Object.assign(globalThis, { window: dom, document: dom.document });
