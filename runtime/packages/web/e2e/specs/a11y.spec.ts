// The accessibility run in the real browser (CAW-172, ADR 0077 decision 2): every page of the browser contract (each route, the other
// tabs of the session page, the other sections of Settings and the states of the Workspace with its dialogs) and each menu, popover
// and dialog a static scan misses (those of a narrow window at its width), in light and dark, in English and Vietnamese, has no
// axe violation of WCAG 2.0 A and AA, 2.1 AA and 2.2 AA, colour contrast included. The last test proves that the scan sees a page made to fail and reports no text of it.
// The pages and the live QA instance are those of the contract suite (`e2e/qa/contract.ts`). Run it inside the lock after a build.
import { errorResponse } from '../../src/test/fake-api.ts';
import { msg } from '../../src/test/msg.ts';
import type { PlainKey } from '../../src/test/page-matrix.ts';
import {
  CONTRACT_LOCALES,
  CONTRACT_THEMES,
  DESKTOP,
  PHONE,
  contractPages,
  expect,
  openContext,
  openPage,
  pageOf,
  test,
  viewPage,
  type ContractPage,
  type OpenedPage,
} from '../qa/contract.ts';
import { runAxe } from '../support/axe.ts';

/** A menu, popover or dialog: the view of the QA tool it is opened from, what opens it and what proves that it is open. */
interface OpenState {
  readonly id: string;
  readonly view: string;
  /** Default `DESKTOP`. */
  readonly viewport?: typeof DESKTOP;
  /** The steps the view does not take itself. */
  readonly then?: (opened: OpenedPage) => Promise<void>;
  readonly open: string;
  /** The title of a dialog, which tells it from the other dialogs. */
  readonly title?: PlainKey;
}

const click =
  (selector: string) =>
  async ({ page }: OpenedPage): Promise<void> => {
    await page.locator(selector).first().click();
  };

/** A popover by the element around it: its button opens it, and its panel proves that it is open. */
const popover = (id: string, view: string, around: string): OpenState => ({
  id,
  view,
  then: click(`${around} > button`),
  open: `${around} > .popover__panel`,
});

/** The stop and the resume dialog are pages of the contract (`workspace-kill-dialog`, `workspace-resume-dialog`): scanned above. */
const OPEN_STATES: readonly OpenState[] = [
  { id: 'live-popover', view: 'live-popover', open: '.live-popover' },
  { id: 'user-menu', view: 'user-menu', open: '[role="menu"]' },
  { id: 'sessions-filters', view: 'sessions-filters', open: 'main .filter-bar__more .popover__panel' },
  { id: 'activity-filters', view: 'activity-filters', open: 'main .filter-bar__more .popover__panel' },
  { id: 'sessions-columns', view: 'sessions-columns', open: 'main .explorer__tools .popover__panel' },
  { id: 'shortcuts-dialog', view: 'shortcuts-dialog', open: 'dialog.shortcuts-dialog[open]' },
  { id: 'overview-tip', view: 'overview-tip', open: 'main [data-metric="tokens.output"] .popover__panel' },
  { id: 'transcript-toolbar', view: 'transcript-toolbar', open: '.tv-show' },
  { id: 'session-detail-header', view: 'session-detail-header', open: 'main .session-details' },
  popover('state-filter', 'sessions', 'main .filter-bar__row > .popover'),
  popover('transcript-more', 'session-detail-transcript', '.tv-menus > .popover:last-child'),
  popover('session-evidence', 'session-detail-transcript', '.session-header__state .popover'),
  popover('token-breakdown', 'session-detail-transcript', '.session-stat--tokens .popover'),
  // the view opens the sheet only where there is a Menu bar
  { id: 'shell-sheet', view: 'shell-sheet', viewport: PHONE, open: '.sidebar[data-mode="sheet"]:not([hidden])' },
  // below 1024 px the view opens the project list over the pane
  {
    id: 'project-list-overlay',
    view: 'workspace-projects',
    viewport: PHONE,
    open: '.workspace-sidebar[role="dialog"]',
  },
  {
    id: 'new-session-dialog',
    view: 'workspace-projects',
    then: click('.workspace-folder [data-nav-id^="new:"]'),
    open: 'dialog.dialog[open]',
    title: 'workspace.dialog.new.title',
  },
  {
    // the dialog the page opens when the server has no folder picker
    id: 'folder-path-dialog',
    view: 'workspace-projects',
    then: async (opened) => {
      if (opened.fixture === null) throw new Error('the folder path dialog needs the fake API');
      opened.fixture.fake.handlers.terminalPickFolder = () => errorResponse('terminal_unavailable');
      await click('.workspace-sidebar [data-nav-id="other-folder"]')(opened);
    },
    open: 'dialog.dialog[open]',
    title: 'workspace.dialog.folder.title',
  },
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
    const problems: unknown[] = [];
    for (const viewport of [DESKTOP, PHONE]) {
      const context = await openContext(browser, { viewport, theme, locale });
      try {
        for (const state of OPEN_STATES.filter((candidate) => (candidate.viewport ?? DESKTOP) === viewport)) {
          const spec: ContractPage = viewPage(state.view);
          const opened = await openPage(context, qa, spec, locale);
          const { page } = opened;
          try {
            await state.then?.(opened);
            await expect(page.locator(state.open), state.id).toBeVisible();
            if (state.title !== undefined) {
              const name = msg(state.title, undefined, locale);
              await expect(page.getByRole('dialog', { name }), state.id).toBeVisible();
            }
            await expect(page.locator('main .skeleton, main [aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
            const violations = await runAxe(page, { theme, locale });
            if (violations.length > 0) problems.push({ state: state.id, violations });
          } catch (error) {
            // one state that cannot be opened or scanned is a problem of that state; the others are still scanned
            problems.push({ state: state.id, error: error instanceof Error ? error.message.split('\n')[0] : 'failed' });
          } finally {
            await page.close();
          }
        }
      } finally {
        await context.close();
      }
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
