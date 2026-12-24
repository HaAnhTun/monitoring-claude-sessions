// Helpers of the input and attention scenarios (`specs/input.spec.ts`, `specs/attention.spec.ts`), on the fixture of the terminal
// browser tests. Nothing here reads the screen or spells a label: that is `dom.ts`.
//
//   stdinMark / stdinSince   which bytes the programs behind the pseudo console really received (the log of the fake claude).
//   composeWithIme           an input method composition in the focused field, over the DevTools protocol, as a Telex or VNI
//                            keyboard of the system does it: the composition grows step by step and is then committed.
//   pressKeyOfLayout         one key press with the `key` and the `code` of another keyboard layout, over the DevTools protocol.
//   stubAttention            a recording `Notification` with a granted permission, and a page whose visibility and focus the test
//                            decides (a headless browser has no window that could be covered or left). Put it on before the app
//                            loads. It also records every text the live region of the page was given.
//   driveSession             types lines into a live session from outside the page, through a terminal socket of the harness.
import { TAG, scaled, stripAnsi, waitFor, type UserInstance } from '@mcs/testkit';
import type { CDPSession, Page } from '@playwright/test';

// ---- what the program received -----------------------------------------------------------------------------------------------------

/** How many bytes the programs of the instance have received so far. */
export function stdinMark(instance: UserInstance): number {
  return instance.fakeLog().stdin().length;
}

/** The bytes received after `mark`, as hex: the chunks of the log joined (the system may split one write). */
export function stdinSince(instance: UserInstance, mark: number): string {
  return instance.fakeLog().stdin().subarray(mark).toString('hex');
}

// ---- the keyboard ------------------------------------------------------------------------------------------------------------------

/** One composition: every text of `steps` replaces the one before it, then `commit` is inserted and the composition ends. */
export async function composeWithIme(cdp: CDPSession, steps: readonly string[], commit: string): Promise<void> {
  for (const text of steps) {
    await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  }
  await cdp.send('Input.insertText', { text: commit });
}

/** The modifier bit of Control in `Input.dispatchKeyEvent`. */
export const CDP_CTRL = 2;

export interface LayoutKey {
  readonly key: string;
  readonly code: string;
  readonly windowsVirtualKeyCode: number;
  readonly modifiers?: number;
}

/** Key down and key up of a key as another layout reports it. */
export async function pressKeyOfLayout(cdp: CDPSession, key: LayoutKey): Promise<void> {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
}

// ---- notifications, visibility and announcements -----------------------------------------------------------------------------------

export interface ShownNotification {
  readonly title: string;
  readonly body: string;
  readonly tag: string;
  readonly silent: boolean;
  /** `Date.now()` of the page when it was shown: the same clock as the test's. */
  readonly at: number;
}

export interface AttentionPage {
  /** The notifications shown so far, oldest first. */
  notifications(): Promise<readonly ShownNotification[]>;
  /** A click on notification `index`, as the system delivers it. */
  clickNotification(index: number): Promise<void>;
  /** What the person can see and where the keyboard is; the page is told the way a browser tells it. */
  setView(view: { readonly visible: boolean; readonly focused: boolean }): Promise<void>;
  /** Every text the live region has held, oldest first. */
  announcements(): Promise<readonly string[]>;
}

const STUB = '__cawAttentionStub';

/** The script of {@link stubAttention}, as text: this project is checked without the types of a browser. */
function stubScript(view: { readonly visible: boolean; readonly focused: boolean }): string {
  return `(() => {
    const view = ${JSON.stringify(view)};
    const shown = [];
    const said = [];
    class RecordingNotification {
      static permission = 'granted';
      static requestPermission() { return Promise.resolve('granted'); }
      constructor(title, options) {
        this.onclick = null;
        shown.push({ title, body: options.body, tag: options.tag, silent: options.silent, at: Date.now(), self: this });
      }
      close() {}
    }
    Object.defineProperty(globalThis, 'Notification', { configurable: true, writable: true, value: RecordingNotification });
    Object.defineProperty(Document.prototype, 'visibilityState', {
      configurable: true,
      get: () => (view.visible ? 'visible' : 'hidden'),
    });
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => !view.visible });
    Document.prototype.hasFocus = () => view.focused;
    let last = '';
    new MutationObserver(() => {
      const text = document.getElementById('live-region')?.textContent ?? '';
      if (text !== last && text !== '') said.push(text);
      last = text;
    }).observe(document, { subtree: true, childList: true, characterData: true });
    globalThis.${STUB} = {
      shown: () => shown.map(({ self, ...record }) => record),
      click: (index) => shown[index].self.onclick(),
      said: () => [...said],
      setView: (next) => {
        Object.assign(view, next);
        document.dispatchEvent(new Event('visibilitychange'));
        if (view.focused) window.dispatchEvent(new Event('focus'));
      },
    };
  })()`;
}

/** Call it before the page loads the app; `view` is what the page starts with. */
export async function stubAttention(
  page: Page,
  view: { readonly visible: boolean; readonly focused: boolean },
): Promise<AttentionPage> {
  await page.addInitScript(stubScript(view));
  return {
    notifications: () => page.evaluate<ShownNotification[]>(`globalThis.${STUB}.shown()`),
    clickNotification: async (index) => {
      await page.evaluate(`globalThis.${STUB}.click(${String(index)})`);
    },
    setView: async (next) => {
      await page.evaluate(`globalThis.${STUB}.setView(${JSON.stringify(next)})`);
    },
    announcements: () => page.evaluate<string[]>(`globalThis.${STUB}.said()`),
  };
}

// ---- a session driven from outside the page ----------------------------------------------------------------------------------------

export interface DrivenSession {
  /** `/rewrite-id <uuid>`: gives this process a session id of its own. */
  rewriteId(id: string): Promise<void>;
  /** `/open-turn`: a prompt in the transcript without an answer, so the session is in a turn. */
  openTurn(): Promise<void>;
  /** `/end-turn`: the answer to that prompt; the turn is over. */
  endTurn(): Promise<void>;
  /** `/status <word> [text]`: what the registry entry of the fake claude says; returns once the program has answered. */
  status(word: 'busy' | 'idle' | 'waiting', text?: string): Promise<void>;
}

/** A terminal socket of the harness on a live session: what a second window would type, without a second window. */
export async function driveSession(instance: UserInstance, name: string): Promise<DrivenSession> {
  const { client, replay } = await instance.ws(name);
  const seen = (): string => stripAnsi(Buffer.concat([replay, client.collected()]));
  const run = async (line: string, tag: string): Promise<void> => {
    const answers = (): number => seen().split(tag).length;
    const before = answers();
    client.sendBinary(Buffer.from(`${line}\r`));
    await waitFor(() => answers() > before, {
      what: `the answer of ${line.split(' ')[0] ?? 'the line'}`,
      timeoutMs: scaled(30_000),
    });
  };
  return {
    rewriteId: (id) => run(`/rewrite-id ${id}`, TAG.rewrote),
    openTurn: () => run('/open-turn', TAG.turnOpened),
    endTurn: () => run('/end-turn', TAG.turnEnded),
    status: (word, text) =>
      run(text === undefined ? `/status ${word}` : `/status ${word} ${text}`, `${TAG.status}${word}`),
  };
}
