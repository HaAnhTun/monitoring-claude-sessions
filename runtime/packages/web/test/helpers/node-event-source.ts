// An `EventSourceLike` over `fetch` streaming, so that the stream clients of the web run under Node against a real server
// (CAW-173). Injected through their `esFactory`. It behaves like the browser object where the clients can tell: one `open`
// when the answer is a 200, named frames as `MessageEvent`s, one `error` when the stream is refused, ends or is cut, and
// silence after `close()`. It never reconnects by itself: the clients own that.
import type { EventSourceLike } from '../../src/stream/stream-client.ts';

export interface SseFrame {
  readonly event: string;
  readonly id: string | undefined;
  readonly data: string;
}

export interface NodeEventSource extends EventSourceLike {
  readonly url: string;
  /** Every frame delivered, in the order of the wire. */
  readonly frames: readonly SseFrame[];
  /** Ends the connection the way a network drop does: the client gets one `error` event. */
  cut(): void;
}

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 2;

export function createNodeEventSource(url: string, headers: Readonly<Record<string, string>> = {}): NodeEventSource {
  const abort = new AbortController();
  const frames: SseFrame[] = [];
  const listeners = new Map<string, ((e: MessageEvent<string>) => void)[]>();
  let readyState = CONNECTING;

  let buffer = '';
  let event = '';
  let id: string | undefined;
  let data: string[] = [];

  /** A function, so that the compiler does not narrow the state away between two awaits. */
  const closed = (): boolean => readyState === CLOSED;

  function dispatch(): void {
    if (data.length > 0) {
      const frame: SseFrame = { event: event === '' ? 'message' : event, id, data: data.join('\n') };
      frames.push(frame);
      for (const fn of listeners.get(frame.event) ?? []) fn(new MessageEvent(frame.event, { data: frame.data }));
    }
    event = '';
    id = undefined;
    data = [];
  }

  function line(text: string): void {
    if (text === '') {
      dispatch();
      return;
    }
    if (text.startsWith(':')) return;
    const colon = text.indexOf(':');
    const name = colon < 0 ? text : text.slice(0, colon);
    const rest = colon < 0 ? '' : text.slice(colon + 1);
    const value = rest.startsWith(' ') ? rest.slice(1) : rest;
    if (name === 'event') event = value;
    else if (name === 'id') id = value;
    else if (name === 'data') data.push(value);
  }

  function feed(text: string): void {
    buffer += text;
    let end = buffer.indexOf('\n');
    while (end >= 0 && !closed()) {
      line(buffer.slice(0, end).replace(/\r$/, ''));
      buffer = buffer.slice(end + 1);
      end = buffer.indexOf('\n');
    }
  }

  function fail(): void {
    if (closed()) return;
    readyState = CLOSED;
    abort.abort();
    source.onerror?.(new Event('error'));
  }

  const source: NodeEventSource = {
    url,
    frames,
    get readyState() {
      return readyState;
    },
    onopen: null,
    onerror: null,
    addEventListener(type, fn) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    close() {
      readyState = CLOSED;
      abort.abort();
    },
    cut: fail,
  };

  async function run(): Promise<void> {
    const response = await fetch(url, {
      headers: { Accept: 'text/event-stream', ...headers },
      signal: abort.signal,
    });
    if (response.status !== 200 || response.body === null || closed()) {
      fail();
      return;
    }
    readyState = OPEN;
    source.onopen?.(new Event('open'));
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done || closed()) break;
      feed(decoder.decode(chunk.value, { stream: true }));
    }
    fail();
  }

  // the caller sets its handlers after the factory returns: nothing is delivered before the first await resolves
  run().catch(fail);
  return source;
}
