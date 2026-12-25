// Agent control in the browser (CAW-104, TC-E2E-70; design amendment A.14) on the fixture of this suite: a real instance, the
// fake claude behind a real pseudo console, the built app in Chrome. A person turns control on, creates a script grant over a
// running session, sees the secret once, takes the session back and pauses; then the same surfaces in Vietnamese and in the dark
// theme. axe runs on the drawer, the dialog and the strip in both languages.
//
// The secret never reaches a title, a message or a log here: every check of it compares booleans.
import { routes } from '@mcs/shared';
import { httpRequest } from '@mcs/testkit';
import type { Page } from '@playwright/test';

import { runAxe } from '../../support/axe.ts';
import { agentControl, openSession, signIn } from '../dom.ts';
import { expect, test, type TerminalApp } from '../fixture.ts';
import { endAllSessions } from '../workspace-helpers.ts';

test.use({ appPurpose: 'e2e-control' });
test.afterEach(async ({ app }) => {
  await endAllSessions(app);
});

const SECRET = /^cawg_[A-Za-z0-9_-]{43}$/;

/** A request of a program with the grant: no cookie and nothing a browser adds. */
async function asScript(app: TerminalApp, secret: string, urlPath: string) {
  const reply = await httpRequest(app.instance.port, urlPath, { headers: { Authorization: `Bearer ${secret}` } });
  return { status: reply.status, body: JSON.parse(reply.body) as unknown };
}

async function axeClean(page: Page, include: string, locale: 'en' | 'vi', theme: 'light' | 'dark'): Promise<void> {
  expect(await runAxe(page, { include, locale, theme }), include).toEqual([]);
}

// The two scripts below run in the page. They are text: this project is checked without the types of a browser, and a value
// goes in as JSON.

/** Takes everything around the element out of the layout, and remembers how each one was shown. */
function hideAround(selector: string): string {
  return `(() => {
    for (let node = document.querySelector(${JSON.stringify(selector)}); node && node !== document.body; node = node.parentElement) {
      for (const sibling of node.parentElement.children) {
        if (sibling === node) continue;
        sibling.setAttribute('data-e2e-display', sibling.style.display);
        sibling.style.display = 'none';
      }
    }
  })()`;
}

const SHOW_AGAIN = `(() => {
  for (const hidden of document.querySelectorAll('[data-e2e-display]')) {
    hidden.style.display = hidden.getAttribute('data-e2e-display');
    hidden.removeAttribute('data-e2e-display');
  }
})()`;

/**
 * axe on the dialog that creates a grant. It is a second modal dialog over the drawer, and axe can then judge the contrast of no
 * text of it. So everything around it is taken out of the layout for the moment of the scan, as `support/axe.ts` does around
 * one modal.
 */
async function axeCleanOnTop(page: Page, include: string, locale: 'en' | 'vi', theme: 'light' | 'dark') {
  await page.evaluate(hideAround(include));
  try {
    await axeClean(page, include, locale, theme);
  } finally {
    await page.evaluate(SHOW_AGAIN);
  }
}

/** Whether the secret stands anywhere in the document, in a field or in the storage of the page. */
function keeps(page: Page, secret: string): Promise<boolean> {
  return page.evaluate<boolean>(`(() => {
    const texts = [
      document.documentElement.outerHTML,
      JSON.stringify(Object.entries(globalThis.localStorage)),
      JSON.stringify(Object.entries(globalThis.sessionStorage)),
      ...Array.from(document.querySelectorAll('input, textarea'), (field) => field.value),
    ];
    return texts.some((text) => text.includes(${JSON.stringify(secret)}));
  })()`);
}

test('TC-E2E-70 a person creates a script grant, sees the secret once, takes the session back and pauses', async ({
  app,
  watch,
}) => {
  const { instance, origin, world } = app;
  const session = (await instance.createSession(world.folders.alpha)).name;

  const page = await watch.page({ prefs: { theme: 'light', locale: 'en' } });
  await signIn(page, await instance.accessUrl());
  await openSession(page, origin, session);
  const ui = agentControl(page);
  await expect(ui.chip).toHaveText(ui.chipText.off);
  await expect(ui.strip).toHaveCount(0);

  await ui.chip.click();
  await expect(ui.allow).not.toBeChecked();
  // the switch moves when the server answered, so it is clicked and then awaited
  await ui.allow.click();
  await expect(ui.allow).toBeChecked();
  await expect(ui.chip).toHaveText(ui.chipText.on);
  await axeClean(page, '.control-drawer', 'en', 'light');

  await ui.newGrant.click();
  await ui.label.fill('e2e script');
  await ui.session(session).check();
  await axeCleanOnTop(page, 'dialog:has(.control-choices)', 'en', 'light');
  await ui.confirm.click();
  await expect(ui.secret).toBeVisible();
  const secret = (await ui.secret.textContent()) ?? '';
  expect(SECRET.test(secret), 'the dialog shows a secret of a grant').toBe(true);
  await axeCleanOnTop(page, 'dialog:has(.control-secret)', 'en', 'light');
  expect((await asScript(app, secret, routes.controlWhoami.path)).status).toBe(200);

  await ui.closeCreate.click();
  await expect(ui.secret).toHaveCount(0);
  expect(await keeps(page, secret), 'the closed dialog left no secret behind').toBe(false);
  await ui.newGrant.click();
  await expect(ui.label).toHaveValue('');
  await expect(ui.secret).toHaveCount(0);
  await ui.cancel.click();
  await expect(ui.chip).toHaveText(ui.chipText.oneGrant);
  await ui.closeDrawer.click();

  await expect(ui.controlledBy).toContainText('e2e script');
  await axeClean(page, '.workspace-control', 'en', 'light');
  await ui.takeOver(session).click();
  await expect(ui.takenOver).toBeVisible();
  expect((await asScript(app, secret, routes.controlSessions.path)).body).toEqual({ sessions: [] });

  await ui.chip.click();
  await ui.pauseAll.click();
  await expect(ui.paused).toBeVisible();
  await expect(ui.chip).toHaveText(ui.chipText.paused);
  await axeClean(page, '.control-drawer', 'en', 'light');
  expect((await asScript(app, secret, routes.controlWhoami.path)).status).toBe(403);
  await watch.close(page);

  // the same surfaces in Vietnamese, dark
  const second = (await instance.createSession(world.folders.beta)).name;
  const other = await watch.page({ prefs: { theme: 'dark', locale: 'vi' } });
  await signIn(other, await instance.accessUrl(), 'vi');
  await openSession(other, origin, second, 'vi');
  const vi = agentControl(other, 'vi');
  await expect(vi.chip).toHaveText(vi.chipText.paused);
  await vi.chip.click();
  await expect(vi.paused).toBeVisible();
  await axeClean(other, '.control-drawer', 'vi', 'dark');
  await vi.resume.click();
  await expect(vi.chip).toHaveText(vi.chipText.on);
  await vi.newGrant.click();
  await vi.label.fill('e2e kich ban');
  await vi.session(second).check();
  await axeCleanOnTop(other, 'dialog:has(.control-choices)', 'vi', 'dark');
  await vi.confirm.click();
  await expect(vi.secret).toBeVisible();
  await axeCleanOnTop(other, 'dialog:has(.control-secret)', 'vi', 'dark');
  await vi.closeCreate.click();
  await vi.closeDrawer.click();
  await expect(vi.controlledBy).toContainText('e2e kich ban');
  await axeClean(other, '.workspace-control', 'vi', 'dark');
  await watch.close(other);
});
