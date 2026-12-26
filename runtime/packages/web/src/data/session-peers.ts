// The tabs of one browser share one terminal session, so ending it in one tab ends it for all of them (design 04 4.5). A tab
// that hears of it from the server can already have a request of its own under way: that request is answered 401, which the
// browser writes to the console. So the tab that locks says it before it asks the server, and waits until every other tab has
// stopped reading. `BroadcastChannel` carries the words; a shared Web Lock, held by every listening tab, says how many answers
// to wait for. The listener of the locking tab hears it too and does the same, so every handler may run twice. A browser without
// either of them skips this and each tab learns of the lock as before.

/** `ending`: stop reading. `held`: done. `ended`: the session is over. `kept`: the server still holds it, read on. */
export type PeerWord = 'ending' | 'held' | 'ended' | 'kept';

export const SESSION_CHANNEL = 'caw-session';
export const SESSION_PEER_LOCK = 'caw-session-peer';
/** The longest a lock of the page waits for another tab (a frozen one never answers). */
export const PEER_ANSWER_MS = 500;
/** A tab that heard `ending` and nothing after it (the other tab was closed meanwhile) reads again after this. */
export const PEER_SILENCE_MS = 15_000;

interface PeerMessage {
  word: PeerWord;
  from: string;
}

function isMessage(value: unknown): value is PeerMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'word') === 'string' &&
    typeof Reflect.get(value, 'from') === 'string'
  );
}

function openChannel(): BroadcastChannel | null {
  return typeof BroadcastChannel === 'function' ? new BroadcastChannel(SESSION_CHANNEL) : null;
}

function locks(): LockManager | null {
  if (typeof navigator === 'undefined') return null;
  const manager: unknown = Reflect.get(navigator, 'locks');
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- a browser without Web Locks has no such property
  return typeof manager === 'object' && manager !== null ? (manager as LockManager) : null;
}

/** Tells the answers of the listeners apart. */
function newName(): string {
  return `${String(Date.now())}-${String(Math.random()).slice(2)}`;
}

function post(channel: BroadcastChannel, word: PeerWord, from: string): void {
  const message: PeerMessage = { word, from };
  channel.postMessage(message);
}

export interface PeerHandlers {
  /** Stops the reads of this tab; the answer goes out once the promise settles. */
  ending: () => Promise<void>;
  ended: () => void;
  kept: () => void;
}

/** Listens for a tab that locks until the returned function is called. */
export function listenToPeers(handlers: PeerHandlers): () => void {
  const channel = openChannel();
  if (channel === null) return () => undefined;
  const me = newName();
  let silence: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  const heard = (): void => {
    if (silence !== null) clearTimeout(silence);
    silence = null;
  };
  channel.onmessage = (event: MessageEvent<unknown>): void => {
    const message = event.data;
    if (!isMessage(message)) return;
    if (message.word === 'ending') {
      heard();
      silence = setTimeout(handlers.kept, PEER_SILENCE_MS);
      void handlers.ending().then(() => {
        if (!closed) post(channel, 'held', me);
      });
    } else if (message.word === 'ended') {
      heard();
      handlers.ended();
    } else if (message.word === 'kept') {
      heard();
      handlers.kept();
    }
  };

  let leave: () => void = () => undefined;
  const staying = new Promise<void>((resolve) => {
    leave = resolve;
  });
  const manager = locks();
  void manager?.request(SESSION_PEER_LOCK, { mode: 'shared' }, () => staying).catch(() => undefined);

  return () => {
    closed = true;
    leave();
    heard();
    channel.close();
  };
}

/** How many tabs listen, this one included. */
async function peerCount(): Promise<number> {
  const manager = locks();
  if (manager === null) return 0;
  const state = await manager.query();
  return (state.held ?? []).filter((lock) => lock.name === SESSION_PEER_LOCK).length;
}

export interface SessionEnding {
  /** The session is over: the other tabs lock. */
  ended(): void;
  /** The server refused or was not reached: the other tabs read again. */
  kept(): void;
}

/** Tells the tabs that the session is about to end, and resolves once each of them has stopped reading. */
export async function announceSessionEnding(): Promise<SessionEnding> {
  const channel = openChannel();
  if (channel === null) return { ended: () => undefined, kept: () => undefined };
  const me = newName();
  const expected = await peerCount().catch(() => 0);
  const answered = new Set<string>();
  await new Promise<void>((resolve) => {
    const giveUp = setTimeout(resolve, expected === 0 ? 0 : PEER_ANSWER_MS);
    channel.onmessage = (event: MessageEvent<unknown>): void => {
      const message = event.data;
      if (!isMessage(message) || message.word !== 'held') return;
      answered.add(message.from);
      if (answered.size >= expected) {
        clearTimeout(giveUp);
        resolve();
      }
    };
    post(channel, 'ending', me);
  });
  const last = (word: PeerWord): void => {
    post(channel, word, me);
    channel.close();
  };
  return {
    ended: () => {
      last('ended');
    },
    kept: () => {
      last('kept');
    },
  };
}
