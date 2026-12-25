// Polite screen reader announcements through one live region (04 section 6.6 rule 6). The region is cleared first and set
// 30 ms later so that an identical message is announced again (legacy behaviour); an identical message within 500 ms is
// dropped unless forced (React Strict Mode runs effects twice). The newest message wins, except over an alert: until the
// region has held an alert for 30 ms, the newest other message waits. The live region component supplies `setText`.

export const ANNOUNCE_DELAY_MS = 30;
export const ANNOUNCE_DEDUPE_MS = 500;

type TimerHandle = ReturnType<typeof setTimeout>;

export interface AnnouncerSink {
  /** Sets the text content of the live region. */
  setText(text: string): void;
  now?(): number;
}

export interface AnnounceOptions {
  /** Said even when the same message was said within the dedupe window. */
  force?: boolean;
  /** Only a later alert replaces it before the region has held it, so that one has to say what is still unsaid. */
  alert?: boolean;
}

export interface Announcer {
  /** Returns false when the message was empty or dropped as a duplicate. */
  announce(message: string, options?: AnnounceOptions): boolean;
  /** Cancels a pending update and drops the waiting message. */
  dispose(): void;
}

export function createAnnouncer(sink: AnnouncerSink): Announcer {
  let timer: TimerHandle | null = null;
  let lastMessage = '';
  let lastAt = Number.NEGATIVE_INFINITY;
  const now = (): number => sink.now?.() ?? Date.now();
  // True from the announcement of an alert until the region has held it; `waiting` is said after that.
  let alerting = false;
  let waiting = '';

  function write(message: string, alert: boolean): void {
    if (timer !== null) clearTimeout(timer);
    alerting = alert;
    sink.setText('');
    timer = setTimeout(() => {
      timer = null;
      sink.setText(message);
      if (alert) timer = setTimeout(release, ANNOUNCE_DELAY_MS);
    }, ANNOUNCE_DELAY_MS);
  }

  function release(): void {
    timer = null;
    alerting = false;
    const next = waiting;
    waiting = '';
    if (next !== '') write(next, false);
  }

  return {
    announce(message, options) {
      if (message === '') return false;
      const at = now();
      if (options?.force !== true && message === lastMessage && at - lastAt < ANNOUNCE_DEDUPE_MS) return false;
      lastMessage = message;
      lastAt = at;
      const alert = options?.alert === true;
      if (alerting && !alert) waiting = message;
      else write(message, alert);
      return true;
    },
    dispose() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      alerting = false;
      waiting = '';
    },
  };
}
