// The accessibility run in the real browser (CAW-172, ADR 0077 decision 2): every page of the browser contract (each route, the other
// tabs of the session page, the other sections of Settings and the states of the Workspace with its dialogs) and each menu, popover
// and dialog a static scan misses, in light and dark, in English and Vietnamese, has no axe violation of WCAG 2.0 A and AA, 2.1 AA
// and 2.2 AA, colour contrast included. The last test proves that the scan sees a page made to fail and reports no text of it.
// The pages and the live QA instance are those of the contract suite (`e2e/qa/contract.ts`). Run it inside the lock after a build.
import { msg } from '../../src/test/msg.ts';
import {
  CONTRACT_LOCALES,
  CONTRACT_THEMES,
  DESKTOP,
  contractPages,
  expect,
  openContext,
  openPage,
  pageOf,
  test,
  viewPage,
  type ContractPage,
} from '../qa/contract.ts';
import { runAxe } from '../support/axe.ts';

/** The views of the QA tool that open a state a page does not show by itself, and what proves that it is open. */
const OPEN_STATES: readonly { readonly view: string; readonly open: string }[] = [
  { view: 'live-popover', open: '.live-popover' },
  { view: 'user-menu', open: '[role="menu"]' },
  { view: 'sessions-filters', open: 'main .filter-bar__more .popover__panel' },
  { view: 'activity-filters', open: 'main .filter-bar__more .popover__panel' },
  { view: 'sessions-columns', open: 'main .explorer__tools .popover__panel' },
  { view: 'shortcuts-dialog', open: 'dialog.shortcuts-dialog[open]' },
];

/** One column: a theme and a language. Every page of it is opened and scanned once. */
const COLUMNS = CONTRACT_THEMES.flatMap((theme) => CONTRACT_LOCALES.map((locale) => ({ theme, locale })));

const columnTimeoutMs = (pages: number): number => 120_000 + pages * 10_000;

for (const { theme, locale } of COLUMNS) {
  test(`every page: no axe violation (${theme}, ${locale})`, async ({ browser, qa }) => {
    const pages = contractPages();
    test.setTimeout(columnTimeoutMs(pages.length));
    const context = await openContext(browser, { viewport: DESKTOP, theme, locale });
    const problems: unknown[] = [];
    try {
      for (const spec of pages) {
        const { page } = await openPage(context, qa, spec, locale);
        try {
          const violations = await runAxe(page, { theme, locale });
          if (violations.length > 0) problems.push({ page: spec.id, violations });
        } catch (error) {
          // one page that cannot be scanned is a problem of that page; the others are still scanned
          problems.push({ page: spec.id, error: error instanceof Error ? error.message.split('\n')[0] : 'failed' });
        } finally {
          await page.close();
        }
      }
    } finally {
      await context.close();
    }
    expect(problems).toEqual([]);
  });

  test(`every menu, popover and dialog: no axe violation (${theme}, ${locale})`, async ({ browser, qa }) => {
    test.setTimeout(columnTimeoutMs(OPEN_STATES.length));
    const context = await openContext(browser, { viewport: DESKTOP, theme, locale });
    const problems: unknown[] = [];
    try {
      for (const state of OPEN_STATES) {
        const spec: ContractPage = viewPage(state.view);
        const { page } = await openPage(context, qa, spec, locale);
        try {
          await expect(page.locator(state.open)).toBeVisible();
          await expect(page.locator('main .skeleton, main [aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
          const violations = await runAxe(page, { theme, locale });
          if (violations.length > 0) problems.push({ state: state.view, violations });
        } finally {
          await page.close();
        }
      }
    } finally {
      await context.close();
    }
    expect(problems).toEqual([]);
  });
}

/**
 * Adds elements that break three rules to the drawn page: a button without a name, a text in a colour close to its background and a
 * focusable element hidden from assistive technology. The styles are set through the CSSOM, which the content security policy allows.
 */
const BREAK_THE_PAGE = `(() => {
  const main = document.querySelector('main');
  const button = document.createElement('button');
  button.id = 'fixture-unnamed';
  button.type = 'button';
  const faint = document.createElement('p');
  faint.id = 'fixture-faint';
  faint.textContent = 'FIXTURE faint text';
  faint.style.color = 'rgb(119, 119, 119)';
  faint.style.backgroundColor = 'rgb(128, 128, 128)';
  const hidden = document.createElement('div');
  hidden.id = 'fixture-hidden';
  hidden.setAttribute('aria-hidden', 'true');
  const inner = document.createElement('button');
  inner.type = 'button';
  inner.title = 'FIXTURE secret title';
  inner.textContent = 'FIXTURE hidden button';
  hidden.append(inner);
  main.append(button, faint, hidden);
})()`;

/** Adds a faint text to the open modal dialog, on the background the dialog has. */
const FAINT_IN_DIALOG = `(() => {
  const faint = document.createElement('p');
  faint.textContent = 'FIXTURE faint text';
  faint.style.color = 'rgb(119, 119, 119)';
  faint.style.backgroundColor = 'rgb(128, 128, 128)';
  document.querySelector('dialog:modal .dialog__body').append(faint);
})()`;

test('the scan is not idle: a page made to fail is reported, without its text', async ({ browser, qa }) => {
  const theme = 'light';
  const locale = 'en';
  const context = await openContext(browser, { viewport: DESKTOP, theme, locale });
  try {
    const { page } = await openPage(context, qa, pageOf('sessions'), locale);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(msg('route.sessions.title'));
    await page.evaluate(BREAK_THE_PAGE);
    const violations = await runAxe(page, { theme, locale });
    expect(violations.map((violation) => violation.id).sort()).toEqual([
      'aria-hidden-focus',
      'button-name',
      'color-contrast',
    ]);
    expect(violations.map((violation) => violation.count)).toEqual([1, 1, 1]);
    expect(JSON.stringify(violations)).not.toContain('FIXTURE');
    // the same scan, held to one element
    const scoped = await runAxe(page, { include: '#fixture-faint', theme, locale });
    expect(scoped.map((violation) => violation.id)).toEqual(['color-contrast']);

    // inside a modal dialog over a terminal, where the contrast is judged in a pass of its own
    const { page: stopping } = await openPage(context, qa, viewPage('workspace-kill-dialog'), locale);
    expect(await runAxe(stopping, { theme, locale })).toEqual([]);
    await stopping.evaluate(FAINT_IN_DIALOG);
    const inDialog = await runAxe(stopping, { theme, locale });
    expect(inDialog.map(({ id, count }) => [id, count])).toEqual([['color-contrast', 1]]);
    // and the page is as it was: what the pass took out of the layout is back
    await expect(stopping.locator('[data-terminal]')).toBeVisible();
  } finally {
    await context.close();
  }
});
