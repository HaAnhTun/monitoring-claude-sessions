// AUD-60 to AUD-63 (CAW-132): the layout host by keyboard and for assistive technology, in the built app in Chrome, in English
// and in Vietnamese. Tab reaches the layout menu, the buttons of a proposal and every separator; the separators take the arrow
// keys, Home and End; a tab group takes the arrow keys, Home and End; leaving a preview gives the focus back to Preview; the
// New session control of a layout without a project list works by keyboard. axe finds nothing on each surface in both themes,
// `measure` finds no clipped, tiny or faint text and no sideways scroll, and forced colours and reduced motion keep the marks
// of the host and run no endless animation.
import type { LayoutOp } from '@mcs/shared/layout';
import type { Page } from '@playwright/test';

import { formatMessage } from '../../../src/i18n/format-message.ts';
import type { Locale } from '../../../src/i18n/types.ts';
import { messages } from '../../../src/layout-host/i18n.ts';
import { measure } from '../../qa/measure.ts';
import { runAxe } from '../../support/axe.ts';
import { fittedSize, openSession, signIn, workspace } from '../dom.ts';
import { expect, test, type TerminalApp, type Watch } from '../fixture.ts';
import { endAllSessions, liveSessionNames } from '../workspace-helpers.ts';
import {
  applyLayout,
  breakPanel,
  drawnPanels,
  enableCustomization,
  proposeAsAgent,
  switchTo,
} from './layout-helpers.ts';

test.use({ appPurpose: 'e2e-layout-a11y' });

/** Under the terminal a group of two tabs, so the layout has both kinds of separator and a tab list. */
const TABBED: readonly LayoutOp[] = [
  { op: 'add', use: 'caw.health', id: 'health', beside: 'terminal', side: 'bottom' },
  { op: 'add', use: 'caw.errors', id: 'errors', into: 'health' },
];
/** A change that the tabbed layout allows, and one that it does not (the row of the root would be too narrow). */
const VALID: LayoutOp = { op: 'hide', panel: 'errors' };
const REFUSED: LayoutOp = { op: 'move', panel: 'terminal', side: 'left' };
const LOCALES_AND_PROPOSALS = [
  ['en', 'p-a11e0001'],
  ['vi', 'p-a11e0002'],
] as const;

const say =
  (locale: Locale) =>
  (key: keyof (typeof messages)['en'], args?: Record<string, string | number>): string =>
    formatMessage(messages[locale][key], args, locale);

/** The element with the focus: its role (else its tag) and its name (`aria-label`, else its text). */
function focused(page: Page): Promise<string> {
  return page.evaluate<string>(`(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return '';
    const name = el.getAttribute('aria-label') ?? (el.textContent ?? '').trim().slice(0, 80);
    return (el.getAttribute('role') ?? el.tagName.toLowerCase()) + ':' + name;
  })()`);
}

/** Presses Tab from the start of the page until every one of `wanted` had the focus; answers the order it was reached in. */
async function tabThrough(page: Page, wanted: readonly string[]): Promise<string[]> {
  const seen: string[] = [];
  for (let press = 0; press < 80 && !wanted.every((name) => seen.includes(name)); press += 1) {
    await page.keyboard.press('Tab');
    seen.push(await focused(page));
  }
  return seen;
}

const separatorNames = (page: Page): Promise<string[]> =>
  page.evaluate<string[]>(
    `[...document.querySelectorAll('.lhost-separator')].map((el) => 'separator:' + el.getAttribute('aria-label'))`,
  );

/** Nothing of the page is wider than the window, cut off, smaller than 11 px, outside the font or below the contrast minimum. */
async function expectReadable(page: Page, when: string): Promise<void> {
  const facts = await measure(page);
  expect(
    {
      pageOverflowX: facts.pageOverflowX,
      lowContrastTexts: facts.lowContrastTexts,
      tinyText: facts.tinyText,
      clippedText: facts.clippedText,
      nonMonoText: facts.nonMonoText,
    },
    `${when}: ${facts.worstContrastNode ?? 'no text'}`,
  ).toEqual({ pageOverflowX: 0, lowContrastTexts: 0, tinyText: 0, clippedText: 0, nonMonoText: 0 });
}

/** A signed-in page on a layout with tabs, and optionally with a session in its terminal. */
async function openLayout(
  app: TerminalApp,
  watch: Watch,
  { locale, theme = 'light', session }: { locale: Locale; theme?: 'light' | 'dark'; session?: string },
): Promise<Page> {
  const page = await watch.page({ prefs: { locale, theme } });
  await signIn(page, await app.instance.accessUrl(), locale);
  if (session !== undefined) await openSession(page, app.origin, session, locale);
  return page;
}

test.beforeEach(async ({ app }) => {
  await endAllSessions(app);
  await enableCustomization(app);
  await switchTo(app, 'default');
  const api = app.instance.api(await app.instance.cookie());
  expect((await api.post('/api/v3/layout/reset', { id: 'default' })).status, 'the built-in layout').toBe(200);
  // a proposal that a test left would stand in the bar of the next one
  const { proposals } = (await api.get('/api/v3/layout/proposals')).json as { proposals: { id: string }[] };
  for (const { id } of proposals) await api.post(`/api/v3/layout/proposals/${id}/reject`, {});
});

for (const [locale, pid] of LOCALES_AND_PROPOSALS) {
  const t = say(locale);

  test(`AUD-60 Tab reaches the menu, the proposal and the separators, and they work by keyboard (${locale})`, async ({
    app,
    watch,
  }) => {
    await applyLayout(app, TABBED);
    await proposeAsAgent(app, pid, [VALID], 'FIXTURE hide the errors panel');
    // without a session: a live terminal takes Tab for its program
    const page = await openLayout(app, watch, { locale });
    const bar = page.getByRole('region', { name: t('proposal.region') });
    await expect(bar.getByRole('button', { name: t('proposal.apply'), exact: true })).toBeEnabled();

    const separators = await separatorNames(page);
    expect(separators).toHaveLength(2);
    const menu = `button:${t('switcher.menu')}`;
    const preview = `button:${t('proposal.preview')}`;
    const buttons = [preview, `button:${t('proposal.apply')}`, `button:${t('proposal.reject')}`];
    await test.step('the Tab order', async () => {
      const order = await tabThrough(page, [menu, ...buttons, ...separators]);
      expect(order).toEqual(expect.arrayContaining([menu, ...buttons, ...separators]));
      const at = (name: string): number => order.indexOf(name);
      expect([at(menu), ...buttons.map(at)]).toEqual([at(menu), ...buttons.map(at)].sort((a, b) => a - b));
      expect(at(menu)).toBeLessThan(Math.min(...separators.map(at)));
    });

    await test.step('the preview and its way back', async () => {
      await bar.getByRole('button', { name: t('proposal.preview'), exact: true }).focus();
      await page.keyboard.press('Enter');
      const banner = page.getByRole('region', { name: t('preview.region') });
      await expect(banner).toBeFocused();
      const exit = `button:${t('preview.exit')}`;
      expect(await tabThrough(page, [exit])).toContain(exit);
      await page.keyboard.press('Enter');
      await expect(bar.getByRole('button', { name: t('proposal.preview'), exact: true })).toBeFocused();
    });

    await test.step('the tab group', async () => {
      const tabs = page.getByRole('tab');
      await expect(tabs).toHaveCount(2);
      const [first, second] = [tabs.nth(0), tabs.nth(1)];
      await second.focus();
      for (const [key, now] of [
        ['ArrowRight', first],
        ['ArrowLeft', second],
        ['Home', first],
        ['End', second],
      ] as const) {
        await page.keyboard.press(key);
        await expect(now, key).toBeFocused();
        await expect(now, key).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByRole('tabpanel'), key).toHaveCount(1);
      }
    });

    // last: a size given by the keyboard is written, which makes the proposal older than the layout
    await test.step('the separators', async () => {
      const count = await page.locator('.lhost-separator').count();
      for (let index = 0; index < count; index += 1) {
        const separator = page.locator('.lhost-separator').nth(index);
        const upright = (await separator.getAttribute('aria-orientation')) === 'vertical';
        const value = async (name: 'now' | 'min' | 'max'): Promise<number> =>
          Number(await separator.getAttribute(`aria-value${name}`));
        const press = async (key: string): Promise<void> => {
          await separator.focus();
          await page.keyboard.press(key);
        };
        await press('Home');
        await expect.poll(async () => (await value('now')) - (await value('min'))).toBeCloseTo(0, 0);
        const low = await value('now');
        await press(upright ? 'ArrowRight' : 'ArrowDown');
        await expect.poll(() => value('now')).toBeGreaterThan(low);
        const higher = await value('now');
        await press(upright ? 'ArrowLeft' : 'ArrowUp');
        await expect.poll(() => value('now')).toBeLessThan(higher);
        await press('End');
        await expect.poll(async () => (await value('max')) - (await value('now'))).toBeCloseTo(0, 0);
      }
    });
  });

  test(`AUD-61 the New session control of a layout without a list works by keyboard (${locale})`, async ({
    app,
    watch,
  }) => {
    await applyLayout(app, [{ op: 'remove', panel: 'projects' }]);
    const page = await watch.page({ prefs: { locale } });
    await page.goto(await app.instance.accessUrl());
    const control = page.getByRole('button', { name: t('newSession'), exact: true });
    await expect(control).toBeVisible();
    await expect(workspace(page, locale).sidebar).toHaveCount(0);
    const name = `button:${t('newSession')}`;
    expect(await tabThrough(page, [name])).toContain(name);
    await page.keyboard.press('Enter');
    // the folder picker of the test answers a folder, so a session starts there and its terminal is on the page
    await expect.poll(async () => (await liveSessionNames(app)).length).toBe(1);
    const [session = ''] = await liveSessionNames(app);
    await expect(workspace(page, locale).region(session)).toBeVisible();
    await expect(control).toBeVisible();
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`AUD-62 axe and measure on the surfaces of the host (${theme}, ${locale})`, async ({ app, watch }) => {
      test.setTimeout(300_000);
      await applyLayout(app, TABBED);
      const session = (await app.instance.createSession(app.world.folders.alpha)).name;
      await proposeAsAgent(app, pid, [VALID], 'FIXTURE hide the errors panel');
      const page = await openLayout(app, watch, { locale, theme, session });
      const bar = page.getByRole('region', { name: t('proposal.region') });
      const scan = async (when: string): Promise<void> => {
        expect(await runAxe(page, { locale, theme }), when).toEqual([]);
        await expectReadable(page, when);
      };

      await expect(bar.getByRole('button', { name: t('proposal.apply'), exact: true })).toBeEnabled();
      await scan('the layout with tabs and the proposal bar');
      // the bar takes height from the layout: a panel that no longer fits scrolls, and cuts nothing off
      await page.setViewportSize({ width: 1024, height: 768 });
      await fittedSize(page);
      await scan('the proposal bar in a smaller window');
      await page.setViewportSize({ width: 1440, height: 900 });

      await bar.getByRole('button', { name: t('proposal.preview'), exact: true }).click();
      await expect(page.getByText(t('inert.body')).first()).toBeVisible();
      await scan('a preview');
      await page
        .getByRole('region', { name: t('preview.region') })
        .getByRole('button', { name: t('preview.exit'), exact: true })
        .click();

      await bar.getByRole('button', { name: t('proposal.apply'), exact: true }).click();
      await expect(page.getByRole('status', { name: t('undo.region') })).toBeVisible();
      await expect.poll(() => drawnPanels(page)).toContain('terminal');
      await fittedSize(page);
      await scan('the undo notice');

      await page.setViewportSize({ width: 899, height: 900 });
      await expect(page.locator('.lhost-separator')).toHaveCount(0);
      await expect(page.getByRole('tab').first()).toBeVisible();
      await fittedSize(page);
      await scan('the narrow window');
    });
  }

  test(`AUD-63 forced colours and reduced motion keep the marks of the host (${locale})`, async ({ app, watch }) => {
    await applyLayout(app, TABBED);
    const page = await openLayout(app, watch, { locale });
    const look = (selector: string, property: string): Promise<string> =>
      page.evaluate<string>(
        `getComputedStyle(document.querySelector(${JSON.stringify(selector)})).getPropertyValue(${JSON.stringify(property)})`,
      );
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    const canvas = await look('body', 'background-color');

    // a colour that changes is read once its transition, shortened under reduced motion, is over
    await test.step('a separator is drawn, and marked while it has the focus', async () => {
      await expect.poll(() => look('.lhost-separator', 'background-color')).not.toBe(canvas);
      const resting = await look('.lhost-separator', 'background-color');
      const name = (await separatorNames(page))[0] ?? '';
      expect(await tabThrough(page, [name])).toContain(name);
      expect(await look('.lhost-separator:focus-visible', 'outline-style')).not.toBe('none');
      // forced colours can leave a frame in between: read once no transition of the separator runs any more
      await expect
        .poll(() =>
          page.evaluate<number>(`document.querySelector('.lhost-separator:focus-visible').getAnimations().length`),
        )
        .toBe(0);
      await expect.poll(() => look('.lhost-separator:focus-visible', 'background-color')).not.toBe(resting);
      expect(await look('.lhost-separator:focus-visible', 'background-color')).not.toBe(canvas);
    });

    await test.step('the chosen tab is told from the other', async () => {
      const edge = (chosen: boolean): Promise<string> =>
        look(`.lhost-tab[aria-selected="${String(chosen)}"]`, 'border-bottom-color');
      await expect.poll(() => edge(true)).not.toBe(await edge(false));
      expect(await edge(true)).not.toBe(canvas);
    });

    await test.step('nothing animates without end', async () => {
      await expect
        .poll(() =>
          page.evaluate<number>(
            `document.getAnimations().filter((animation) => animation.effect?.getTiming().iterations === Infinity).length`,
          ),
        )
        .toBe(0);
    });
  });
}

test('AUD-64 the card of a crashed panel and a refused proposal pass axe and use the page font', async ({
  app,
  watch,
}) => {
  await applyLayout(app, TABBED);
  await proposeAsAgent(app, 'p-a11e0003', [REFUSED], 'FIXTURE put the terminal on the left');
  const page = await watch.page({ prefs: { locale: 'en', theme: 'light' } });
  await breakPanel(page, 'errors', 'FIXTURE panel crash');
  watch.allowConsoleError(/FIXTURE panel crash/);
  await signIn(page, await app.instance.accessUrl());
  const card = page.locator('[data-instance="errors"]');
  await expect(card.getByRole('alert')).toContainText(messages.en['crash.title']);
  await expect(card.getByRole('button', { name: messages.en['crash.retry'], exact: true })).toBeVisible();
  const bar = page.getByRole('region', { name: messages.en['proposal.region'] });
  await expect(bar).toContainText('min_width_overflow');
  await expect(bar.getByRole('button', { name: messages.en['proposal.apply'], exact: true })).toBeDisabled();
  expect(await runAxe(page, { locale: 'en', theme: 'light' })).toEqual([]);
  await expectReadable(page, 'a crash card');
});
