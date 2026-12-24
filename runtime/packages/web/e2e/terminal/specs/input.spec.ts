// What the keyboard really delivers to the program behind a real pseudo console (ADR 0110, design workspace-ergonomics 3.5;
// TC-ERGO-04..06): Shift+Enter as a new line that submits nothing, a Vietnamese composition of an input method as exact UTF-8,
// and Ctrl+C on a layout that types no Latin letter there. The bytes are read from the log of the fake claude (what the program
// received), the screen and nothing else through `dom.ts`; key events a test keyboard cannot make go over the DevTools protocol
// (`ergo-helpers.ts`).
import type { CDPSession, Page } from '@playwright/test';

import {
  expectRowCount,
  expectSelectionCleared,
  pasteAnswer,
  rowsStartingWith,
  selectWord,
  terminalInput,
  typeLine,
  waitForRow,
} from '../dom.ts';
import { CDP_CTRL, composeWithIme, pressKeyOfLayout, stdinMark, stdinSince } from '../ergo-helpers.ts';
import { expect, test, type TerminalApp, type Watch } from '../fixture.ts';
import { endAllSessions, openTerminal } from '../workspace-helpers.ts';

test.use({ appPurpose: 'e2e-input' });

/** ESC CR: what Shift+Enter and Alt+Enter send. */
const NEWLINE = '1b0d';
const ENTER = '0d';
const INTERRUPT = '03';

/** The word "Viet" with its tone marks in NFC (U+1EC7, the marked e, is one code point) and the UTF-8 bytes of it. */
const VIET = `vi${String.fromCodePoint(0x1ec7)}t`;
const VIET_HEX = '7669e1bb8774';
/** What a Telex keyboard shows while the word is composed. */
const VIET_STEPS = ['v', 'vi', 'vie', `vi${String.fromCodePoint(0xea)}`, `vi${String.fromCodePoint(0xea)}t`, VIET];

test.beforeEach(async ({ app }) => {
  await endAllSessions(app);
});

async function open(app: TerminalApp, watch: Watch): Promise<{ page: Page; cdp: CDPSession }> {
  const { page } = await openTerminal(app, watch, app.world.folders.alpha);
  await expect(terminalInput(page)).toBeFocused();
  return { page, cdp: await page.context().newCDPSession(page) };
}

test('TC-ERGO-04 Shift+Enter sends ESC CR and submits nothing, Enter sends CR', async ({ app, watch }) => {
  const { instance } = app;
  const { page } = await open(app, watch);

  for (const [key, bytes] of [
    ['Shift+Enter', NEWLINE],
    ['Alt+Enter', NEWLINE],
    ['Enter', ENTER],
  ] as const) {
    await test.step(`${key} delivers ${bytes}`, async () => {
      const mark = stdinMark(instance);
      await page.keyboard.press(key);
      await expect.poll(() => stdinSince(instance, mark)).toBe(bytes);
    });
  }

  await test.step('text around Shift+Enter is one line for the program', async () => {
    const mark = stdinMark(instance);
    await page.keyboard.type('abc');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('def');
    await page.keyboard.press('Enter');
    await waitForRow(page, 'ECHO:abcdef');
    await expect.poll(() => stdinSince(instance, mark)).toBe(`616263${NEWLINE}646566${ENTER}`);
    await expectRowCount(page, 'ECHO:', 1);
  });
});

test('TC-ERGO-05 a Vietnamese composition of an input method reaches the program once, as exact UTF-8', async ({
  app,
  watch,
}) => {
  const { instance } = app;
  const { page, cdp } = await open(app, watch);
  const mark = stdinMark(instance);

  // the working sequence, as recorded on the first run: every step as a composition, then the word inserted
  await composeWithIme(cdp, VIET_STEPS, VIET);
  await expect.poll(() => stdinSince(instance, mark)).toBe(VIET_HEX);

  await page.keyboard.press('Enter');
  await waitForRow(page, `ECHO:${VIET}`);
  expect(stdinSince(instance, mark), 'no step of the composition was sent on its own').toBe(`${VIET_HEX}${ENTER}`);
});

test('TC-ERGO-06 Ctrl+C on a Cyrillic layout copies the selection instead of interrupting', async ({ app, watch }) => {
  const { instance } = app;
  const { page, cdp } = await open(app, watch);
  await typeLine(page, 'copy ergoword');
  await waitForRow(page, 'ECHO:copy ergoword');
  await selectWord(page, 'ECHO:copy', 'ergoword');
  const mark = stdinMark(instance);

  // the key that types a Latin c, as a Russian layout reports it
  await pressKeyOfLayout(cdp, {
    key: String.fromCodePoint(0x441),
    code: 'KeyC',
    windowsVirtualKeyCode: 67,
    modifiers: CDP_CTRL,
  });
  await expectSelectionCleared(page);
  await page.keyboard.press('Control+V');
  await waitForRow(page, pasteAnswer('ergoword'));

  expect((await rowsStartingWith(page, 'PASTE:')).length, 'one paste').toBe(1);
  expect(stdinSince(instance, mark).match(/../g), 'no interrupt byte').not.toContain(INTERRUPT);
});
