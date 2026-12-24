// The UX and accessibility audit of the first release (CAW-89; report: `docs/ux-accessibility-audit.md`). Every surface of the
// attention center (the "Needs you" strip, the folder chip, the titles of live rows, the header of a pane and its link, the
// attention settings, the two words of `waiting_input` in tiles and lists, the shortcuts dialog) at 360 to 1920 px, in both themes
// and both languages: no horizontal scroll of the page or of the surface, the contrast and tiny-text gates, zero violations of axe.
// Then the keyboard (one Tab stop per list, arrow keys, focus restore, skip links, Escape), 200 percent zoom, forced colours and
// reduced motion. One picture per surface and column is written to `MCS_SHOTS_DIR`, outside the repository, with the measured
// values in `audit-<column>.json`. Run it inside the machine lock (see `contract.ts`).
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';

import type { Browser, Locator, Page } from '@playwright/test';

import { msg } from '../../src/test/msg.ts';
import {
  CONTRACT_LOCALES,
  CONTRACT_THEMES,
  TWO_FRAMES,
  columnTimeoutMs,
  expect,
  openContext,
  openPage,
  shotsDir,
  test,
  viewPage,
} from './contract.ts';
import { FIXTURE_TERMINALS } from './fixture-api.ts';
import type { Viewport } from './global-setup.ts';
import { measure, scrubPaths } from './measure.ts';
import type { QaInstance } from './qa-instance.ts';

/** The window sizes of the audit. 360 px is emulated by the browser context: a real headless window has no width below 500 px. */
const AUDIT_VIEWPORTS: readonly Viewport[] = [
  { width: 360, height: 740 },
  { width: 600, height: 900 },
  { width: 900, height: 700 },
  { width: 1280, height: 720 },
  { width: 1680, height: 1050 },
  { width: 1920, height: 1080 },
];

/** A 1280x720 and a 1440x900 window at 200 percent zoom: half the CSS pixels each way. */
const ZOOMED_VIEWPORTS: readonly Viewport[] = [
  { width: 640, height: 360 },
  { width: 720, height: 450 },
];

const DESKTOP: Viewport = { width: 1440, height: 900 };
const NARROW: Viewport = { width: 600, height: 900 };

/** A surface of the audit: the QA view that draws it and the element that holds it. */
interface Surface {
  readonly view: string;
  readonly root: string;
  /** The surface has no scroll box of its own: nothing inside it may scroll sideways (a data table of a page may). */
  readonly noSidewaysScroll: boolean;
}

const SURFACES: readonly Surface[] = [
  { view: 'workspace-attention', root: '.workspace-sidebar', noSidewaysScroll: true },
  { view: 'workspace-attention-collapsed', root: '.workspace-sidebar', noSidewaysScroll: true },
  { view: 'workspace-attention-header', root: '.workspace-header', noSidewaysScroll: true },
  { view: 'workspace-shortcuts', root: 'dialog.shortcuts-dialog', noSidewaysScroll: true },
  { view: 'settings-attention', root: 'main section.settings-card:has(input[type="number"])', noSidewaysScroll: true },
  { view: 'overview-attention-words', root: 'main', noSidewaysScroll: false },
  { view: 'sessions-attention-words', root: 'main', noSidewaysScroll: false },
];

const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

const AXE_RUN = `axe.run(document, { resultTypes: ['violations'] }).then((result) => result.violations.map(
  (violation) => violation.id + ' (' + violation.impact + '): ' + violation.nodes.slice(0, 3).map((node) => node.target.join(' ')).join(', ')))`;

async function axeViolations(page: Page): Promise<string[]> {
  // evaluated through the debugging protocol: the content security policy of the page does not apply to it
  await page.evaluate(AXE_SOURCE);
  return page.evaluate<string[]>(AXE_RUN);
}

/** Elements of a surface that stick out of it, and (where asked) boxes inside it that scroll sideways. */
function sidewaysScript(surface: Surface): string {
  return `(() => {
    const root = document.querySelector(${JSON.stringify(surface.root)});
    if (!root) return ['the surface is not drawn'];
    const frame = root.getBoundingClientRect();
    const named = (el) => el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(' ').join('.') : '');
    const found = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (el.closest('.sr-only') || el.closest('.xterm') || el instanceof SVGElement) continue;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const style = getComputedStyle(el);
      if (${String(surface.noSidewaysScroll)} && (style.overflowX === 'auto' || style.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1) {
        found.push(named(el) + ' scrolls sideways by ' + (el.scrollWidth - el.clientWidth) + ' px');
      }
      let clipped = false;
      for (let node = el; node && node !== root; node = node.parentElement) {
        if (node !== el && getComputedStyle(node).overflowX !== 'visible') clipped = true;
      }
      if (!clipped && el !== root && (box.right > frame.right + 1 || box.left < frame.left - 1)) {
        found.push(named(el) + ' sticks out by ' + Math.round(Math.max(box.right - frame.right, frame.left - box.left)) + ' px');
      }
    }
    return found.slice(0, 8);
  })()`;
}

interface SurfaceRecord {
  readonly surface: string;
  readonly file: string;
  readonly pageOverflowX: number;
  readonly lowContrastTexts: number;
  readonly worstContrast: number | null;
  readonly tinyText: number;
  readonly nonMonoText: number;
  readonly sideways: readonly string[];
  readonly axe: readonly string[];
}

async function withSurface(
  browser: Browser,
  qa: QaInstance,
  view: string,
  options: Parameters<typeof openContext>[1],
  run: (page: Page) => Promise<void>,
): Promise<void> {
  const context = await openContext(browser, options);
  try {
    const { page } = await openPage(context, qa, viewPage(view), options.locale);
    await run(page);
  } finally {
    await context.close();
  }
}

// ---- TC-AUDUX-01: the matrix -------------------------------------------------------------------------------------------------------

for (const viewport of AUDIT_VIEWPORTS) {
  for (const theme of CONTRACT_THEMES) {
    for (const locale of CONTRACT_LOCALES) {
      const column = `${String(viewport.width)}x${String(viewport.height)} ${theme} ${locale}`;
      test(`TC-AUDUX-01 ${column}: no sideways scroll, contrast, text size and axe on every surface`, async ({
        browser,
        qa,
      }) => {
        test.setTimeout(columnTimeoutMs(SURFACES.length * 2));
        const dir = shotsDir();
        const records: SurfaceRecord[] = [];
        const problems: string[] = [];
        const context = await openContext(browser, { viewport, theme, locale });
        try {
          for (const surface of SURFACES) {
            const { page } = await openPage(context, qa, viewPage(surface.view), locale);
            try {
              await scrubPaths(page, [qa.root, qa.root.split(sep).join('/')]);
              await page.evaluate(TWO_FRAMES);
              const facts = await measure(page);
              const sideways = await page.evaluate<string[]>(sidewaysScript(surface));
              const file = `audit__${surface.view}__${column.replaceAll(' ', '__')}.png`;
              await page.screenshot({ path: join(dir, file), animations: 'disabled', caret: 'hide' });
              const axe = await axeViolations(page);
              records.push({
                surface: surface.view,
                file,
                pageOverflowX: facts.pageOverflowX,
                lowContrastTexts: facts.lowContrastTexts,
                worstContrast: facts.worstContrast,
                tinyText: facts.tinyText,
                nonMonoText: facts.nonMonoText,
                sideways,
                axe,
              });
              const say = (text: string): void => {
                problems.push(`${surface.view}: ${text}`);
              };
              if (facts.pageOverflowX !== 0) say(`the page scrolls sideways by ${String(facts.pageOverflowX)} px`);
              if (facts.lowContrastTexts !== 0) {
                say(`low contrast: ${String(facts.worstContrast)} at ${String(facts.worstContrastNode)}`);
              }
              if (facts.tinyText !== 0) say(`${String(facts.tinyText)} text(s) below 11 px`);
              if (facts.nonMonoText !== 0) say(`${String(facts.nonMonoText)} text(s) outside the monospace stack`);
              for (const found of sideways) say(found);
              for (const violation of axe) say(`axe ${violation}`);
            } finally {
              await page.close();
            }
          }
        } finally {
          await context.close();
          writeFileSync(join(dir, `audit-${column.replaceAll(' ', '-')}.json`), JSON.stringify(records, null, 1));
        }
        expect(problems).toEqual([]);
      });
    }
  }
}

// ---- the keyboard ------------------------------------------------------------------------------------------------------------------

/** What has the focus: where it is and, for a control, its words. */
async function focused(page: Page): Promise<{ where: 'strip' | 'list' | 'body' | 'other'; name: string }> {
  return page.evaluate<{ where: 'strip' | 'list' | 'body' | 'other'; name: string }>(`(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return { where: 'body', name: '' };
    const where = el.closest('.workspace-strip') ? 'strip' : el.closest('.workspace-sidebar__list') ? 'list' : 'other';
    return { where, name: (el.getAttribute('aria-label') || el.textContent || '').trim() };
  })()`);
}

const stripItems = (page: Page): Locator => page.locator('.workspace-strip :is(a, button)');

test('TC-AUDUX-02 the strip is one Tab stop after the list and the arrow keys move inside it', async ({
  browser,
  qa,
}) => {
  await withSurface(
    browser,
    qa,
    'workspace-attention',
    { viewport: DESKTOP, theme: 'light', locale: 'en' },
    async (page) => {
      await page.locator('.workspace-sidebar__filter').focus();
      await page.keyboard.press('Tab');
      expect((await focused(page)).where).toBe('list');
      await page.keyboard.press('Tab');
      expect((await focused(page)).where).toBe('strip');
      await page.keyboard.press('Tab');
      expect((await focused(page)).where, 'one Tab leaves the strip').not.toBe('strip');
      await page.keyboard.press('Shift+Tab');
      expect((await focused(page)).where).toBe('strip');

      const count = await stripItems(page).count();
      expect(count, 'five rows, their mark-as-seen buttons and Dismiss all').toBeGreaterThan(5);
      await page.keyboard.press('Home');
      await expect(stripItems(page).first()).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(stripItems(page).nth(1)).toBeFocused();
      await page.keyboard.press('End');
      await expect(stripItems(page).nth(count - 1)).toBeFocused();
      await page.keyboard.press('ArrowUp');
      await expect(stripItems(page).nth(count - 2)).toBeFocused();
    },
  );
});

test('TC-AUDUX-03 "Mark as seen" and "Dismiss all" keep the focus in the strip', async ({ browser, qa }) => {
  await withSurface(
    browser,
    qa,
    'workspace-attention',
    { viewport: DESKTOP, theme: 'light', locale: 'en' },
    async (page) => {
      const marks = page.locator('.workspace-strip__row button');
      const before = await marks.count();
      expect(before).toBeGreaterThan(1);
      await marks.first().focus();
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await focused(page)).where, { message: 'focus after mark as seen' }).toBe('strip');
      await page
        .locator('.workspace-strip')
        .getByRole('button', { name: msg('workspace.attention.dismissAll') })
        .focus();
      await page.keyboard.press('Enter');
      await expect(marks).toHaveCount(0);
      await expect.poll(async () => (await focused(page)).where, { message: 'focus after dismiss all' }).toBe('strip');
    },
  );
});

test('TC-AUDUX-04 "Skip to project list" reaches a control when the list is closed or folded away', async ({
  browser,
  qa,
}) => {
  const skip = async (page: Page): Promise<void> => {
    const link = page.getByRole('link', { name: msg('shell.skip.projects') });
    await link.focus();
    await page.keyboard.press('Enter');
  };
  const toggle = (page: Page): Locator => page.locator('.workspace-pane [aria-controls="project-list"]');

  // below 1024 px the list is an overlay and starts closed
  await withSurface(
    browser,
    qa,
    'workspace-session',
    { viewport: NARROW, theme: 'light', locale: 'en' },
    async (page) => {
      await skip(page);
      await expect(toggle(page)).toBeFocused();
    },
  );
  // from 1024 px the person can fold the column away
  await withSurface(
    browser,
    qa,
    'workspace-session',
    { viewport: DESKTOP, theme: 'light', locale: 'en' },
    async (page) => {
      await toggle(page).click();
      await expect(page.locator('.workspace-sidebar')).toBeHidden();
      await skip(page);
      await expect(toggle(page)).toBeFocused();
    },
  );
});

test('TC-AUDUX-05 a strip row of the terminal that is already open gives the terminal the focus', async ({
  browser,
  qa,
}) => {
  await withSurface(
    browser,
    qa,
    'workspace-attention-header',
    { viewport: DESKTOP, theme: 'light', locale: 'en' },
    async (page) => {
      const row = page.locator(`.workspace-strip__link[href$="session=${FIXTURE_TERMINALS.waiting}"]`);
      await row.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('[data-terminal] textarea')).toBeFocused();
    },
  );
});

test('TC-AUDUX-06 the key n takes the focus to the next terminal and is silent inside it', async ({ browser, qa }) => {
  await withSurface(
    browser,
    qa,
    'workspace-attention',
    { viewport: DESKTOP, theme: 'light', locale: 'en' },
    async (page) => {
      await page.locator('.workspace-pane h1').click();
      await page.keyboard.press('n');
      await expect(page.locator('[data-terminal] textarea')).toBeFocused();
      const first = page.url();
      await page.keyboard.press('n');
      await page.evaluate(TWO_FRAMES);
      expect(page.url(), 'the program owns the key').toBe(first);
    },
  );
});

test('TC-AUDUX-07 the shortcuts dialog keeps the focus in a short window and gives it back on Escape', async ({
  browser,
  qa,
}) => {
  const context = await openContext(browser, { viewport: { width: 640, height: 360 }, theme: 'light', locale: 'en' });
  try {
    const { page } = await openPage(context, qa, viewPage('workspace'), 'en');
    const opener = page.locator('.workspace-pane h1');
    await opener.focus();
    await page.keyboard.press('Shift+Slash');
    const dialog = page.getByRole('dialog', { name: msg('shortcuts.title') });
    await expect(dialog).toBeVisible();
    // the one control of the dialog is in view, and the whole dialog is within the window
    const close = dialog.getByRole('button', { name: msg('common.close') });
    await expect(close).toBeFocused();
    await expect(close).toBeInViewport();
    expect((await dialog.boundingBox())?.height ?? 0).toBeLessThanOrEqual(360);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  } finally {
    await context.close();
  }
});

/** A `Notification` that has not been asked yet and says yes: a headless browser has none that could be asked. */
const NOTIFICATION_STUB = `(() => {
  class Stub {
    static permission = 'default';
    static requestPermission() { Stub.permission = 'granted'; return Promise.resolve('granted'); }
    close() {}
  }
  Object.defineProperty(window, 'Notification', { configurable: true, value: Stub });
})()`;

test('TC-AUDUX-08 allowing notifications moves the focus to the answer of the browser', async ({ browser, qa }) => {
  const context = await openContext(browser, { viewport: DESKTOP, theme: 'light', locale: 'en' });
  await context.addInitScript(NOTIFICATION_STUB);
  try {
    const { page } = await openPage(context, qa, viewPage('settings-attention'), 'en');
    const allow = page.getByRole('button', { name: msg('settings.attention.permission.allow') });
    await allow.focus();
    await page.keyboard.press('Enter');
    await expect(allow).toHaveCount(0);
    await expect(page.getByText(msg('settings.attention.permission.granted'), { exact: true })).toBeFocused();
  } finally {
    await context.close();
  }
});

test('TC-AUDUX-09 the list overlay holds the strip: Tab stays inside, Escape closes it and gives the focus back', async ({
  browser,
  qa,
}) => {
  await withSurface(
    browser,
    qa,
    'workspace-attention',
    { viewport: NARROW, theme: 'light', locale: 'en' },
    async (page) => {
      const opener = page.locator('.workspace-pane').getByRole('button', { name: msg('workspace.pane.toggleList') });
      const dialog = page.getByRole('dialog', { name: msg('workspace.sidebar.label') });
      await expect(dialog).toBeVisible();
      const seen = new Set<string>();
      for (let press = 0; press < 12; press += 1) {
        await page.keyboard.press('Tab');
        const inside = await dialog.evaluate((root) => {
          const dom = globalThis as unknown as { document: { activeElement: unknown } };
          return (root as unknown as { contains(node: unknown): boolean }).contains(dom.document.activeElement);
        });
        expect(inside, `Tab press ${String(press)} stays in the overlay`).toBe(true);
        seen.add((await focused(page)).where);
      }
      expect([...seen]).toContain('strip');
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(opener).toBeFocused();
    },
  );
});

// ---- the pane header --------------------------------------------------------------------------------------------------------------

for (const viewport of [AUDIT_VIEWPORTS[0], AUDIT_VIEWPORTS[1]]) {
  if (viewport === undefined) throw new Error('the audit has no narrow window');
  const size = `${String(viewport.width)}x${String(viewport.height)}`;
  test(`TC-AUDUX-13 ${size}: a long title does not break the session name of the header apart`, async ({
    browser,
    qa,
  }) => {
    await withSurface(
      browser,
      qa,
      'workspace-attention-header',
      { viewport, theme: 'light', locale: 'vi' },
      async (page) => {
        const name = await page.locator('.workspace-header__name').evaluate((el) => {
          const dom = globalThis as unknown as { getComputedStyle(node: unknown): { lineHeight: string } };
          const node = el as unknown as { offsetHeight: number };
          return { height: node.offsetHeight, line: parseFloat(dom.getComputedStyle(el).lineHeight) };
        });
        expect(name.height / name.line, 'lines of the session name').toBeLessThan(1.5);
      },
    );
  });
}

// ---- 200 percent zoom --------------------------------------------------------------------------------------------------------------

for (const viewport of ZOOMED_VIEWPORTS) {
  const size = `${String(viewport.width)}x${String(viewport.height)}`;
  test(`TC-AUDUX-10 ${size} (200 percent zoom): the project list and the strip can both be read`, async ({
    browser,
    qa,
  }) => {
    await withSurface(browser, qa, 'workspace-attention', { viewport, theme: 'light', locale: 'vi' }, async (page) => {
      await page.screenshot({ path: join(shotsDir(), `audit__zoom__workspace-attention__${size}.png`) });
      const list = page.locator('.workspace-sidebar__list');
      const listHeight = await list.evaluate((el) => (el as unknown as { clientHeight: number }).clientHeight);
      writeFileSync(join(shotsDir(), `audit-zoom-${size}.json`), JSON.stringify({ folderListPx: listHeight }));
      expect(listHeight, 'px of the folder list').toBeGreaterThanOrEqual(120);
      const last = page.locator('.workspace-strip__row').last();
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport();
      const head = page.locator('.workspace-folder__head').first();
      await head.scrollIntoViewIfNeeded();
      await expect(head).toBeInViewport({ ratio: 1 });
      expect((await measure(page)).pageOverflowX).toBe(0);
    });
  });
}

// ---- forced colours and reduced motion ---------------------------------------------------------------------------------------------

/** Whether the focused element draws an outline; forced colours drop shadows, so only an outline counts. */
const OUTLINE_DRAWN = `(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const drawn = [el, el.closest('label')].filter(Boolean).some((node) => {
    const s = getComputedStyle(node);
    return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0;
  });
  return drawn ? null : el.tagName.toLowerCase() + '.' + el.className;
})()`;

/** State dots and activity marks that paint nothing but the canvas. */
const LOST_DOTS = `(() => {
  const canvas = getComputedStyle(document.body).backgroundColor;
  return [...document.querySelectorAll('.state-dot, .workspace-mark')].filter((dot) => {
    const box = dot.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return false;
    const s = getComputedStyle(dot);
    const clear = s.backgroundColor === 'transparent' || /^rgba\\(.*,\\s*0\\)$/.test(s.backgroundColor);
    const filled = s.backgroundImage !== 'none' || (!clear && s.backgroundColor !== canvas);
    const ringed = parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none' && s.borderTopColor !== canvas;
    return !filled && !ringed;
  }).map((dot) => dot.parentElement.className);
})()`;

test('TC-AUDUX-11 forced colours: every surface keeps its focus outline and its state dots', async ({
  browser,
  qa,
}) => {
  test.setTimeout(columnTimeoutMs(SURFACES.length * 2));
  const problems: string[] = [];
  const context = await openContext(browser, { viewport: DESKTOP, theme: 'light', locale: 'en', forcedColors: true });
  try {
    for (const surface of SURFACES) {
      const { page } = await openPage(context, qa, viewPage(surface.view), 'en');
      try {
        await page.screenshot({ path: join(shotsDir(), `audit__forced__${surface.view}.png`) });
        for (const dot of await page.evaluate<string[]>(LOST_DOTS)) {
          problems.push(`${surface.view}: a state dot or mark is not drawn in ${dot}`);
        }
        const controls = page.locator(`${surface.root} :is(a[href], button:not([disabled]), input:not([disabled]))`);
        const count = Math.min(await controls.count(), 12);
        // the keyboard modality: a focus set by a script then draws the ring of :focus-visible
        await page.keyboard.press('Shift');
        for (let at = 0; at < count; at += 1) {
          const control = controls.nth(at);
          if (!(await control.isVisible())) continue;
          await control.focus();
          const without = await page.evaluate<string | null>(OUTLINE_DRAWN);
          if (without !== null) problems.push(`${surface.view}: no focus outline on ${without}`);
        }
      } finally {
        await page.close();
      }
    }
  } finally {
    await context.close();
  }
  expect([...new Set(problems)]).toEqual([]);
});

test('TC-AUDUX-12 reduced motion: nothing on any surface moves', async ({ browser, qa }) => {
  test.setTimeout(columnTimeoutMs(SURFACES.length));
  const problems: string[] = [];
  const context = await openContext(browser, {
    viewport: DESKTOP,
    theme: 'dark',
    locale: 'en',
    reducedMotion: 'reduce',
  });
  try {
    for (const surface of SURFACES) {
      const { page } = await openPage(context, qa, viewPage(surface.view), 'en');
      try {
        const moving = await page.evaluate<number>(
          "document.getAnimations().filter((animation) => animation.playState === 'running' && (animation.effect?.getComputedTiming().duration ?? 0) > 1).length",
        );
        if (moving !== 0) problems.push(`${surface.view}: ${String(moving)} animation(s) run`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await context.close();
  }
  expect(problems).toEqual([]);
});
