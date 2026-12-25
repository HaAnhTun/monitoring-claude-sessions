// LH-27 (ADR 0122, 0127): a resize by the person in a real browser on a real instance, by pointer and by keyboard, is written
// to the layout, survives a reload and reaches a second browser; the terminal keeps its socket. A size against a layout that
// changed elsewhere is not saved, and said. The slot picker binds and clears a session, and the render report says what was
// drawn without a name.
import type { LayoutOp } from '@mcs/shared/layout';
import type { Page } from '@playwright/test';

import { formatMessage } from '../../../src/i18n/format-message.ts';
import { messages } from '../../../src/layout-host/i18n.ts';
import { openSession, signIn, workspace } from '../dom.ts';
import { expect, test } from '../fixture.ts';
import {
  applyLayout,
  enableCustomization,
  firstColumnPx,
  watchReports,
  watchTerminalTraffic,
} from './layout-helpers.ts';

test.use({ appPurpose: 'e2e-layout-resize' });

const say = (key: keyof (typeof messages)['en']): string => formatMessage(messages.en[key], undefined, 'en');

const separator = (page: Page) => page.locator('.lhost-separator');

/** The width of the first column as the page draws it. */
async function columnWidth(page: Page): Promise<number> {
  const box = await page.locator('.lhost-group > [data-panel]').first().boundingBox();
  return box?.width ?? 0;
}

/** A second of the poll of a page, and one for the request. */
const FOLLOWS = { timeout: 3_000 };

test('LH-27 a resize by pointer and by keyboard is written, survives a reload and reaches a second browser', async ({
  app,
  watch,
}) => {
  await enableCustomization(app);
  const session = await app.instance.createSession(app.world.folders.alpha);
  const page = await watch.page();
  const traffic = watchTerminalTraffic(page);
  const reports = watchReports(page);
  await signIn(page, await app.instance.accessUrl());
  await openSession(page, app.origin, session.name);
  const other = await watch.page();
  await signIn(other, await app.instance.accessUrl());

  const sockets = traffic.opened();
  const start = await columnWidth(page);
  const box = await separator(page).boundingBox();
  if (box === null) throw new Error('the layout has no separator');
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(middle.x, middle.y);
  await page.mouse.down();
  await page.mouse.move(middle.x + 80, middle.y, { steps: 8 });
  await page.mouse.up();

  await expect.poll(() => firstColumnPx(app)).toBeGreaterThan(start + 60);
  const dragged = await firstColumnPx(app);
  await expect.poll(async () => Math.abs((await columnWidth(other)) - dragged), FOLLOWS).toBeLessThanOrEqual(2);
  expect(Math.abs((await columnWidth(page)) - dragged)).toBeLessThanOrEqual(2);

  await separator(page).focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => firstColumnPx(app)).toBeLessThan(dragged - 20);
  const pressed = await firstColumnPx(app);
  await expect.poll(async () => Math.abs((await columnWidth(other)) - pressed), FOLLOWS).toBeLessThanOrEqual(2);

  // the page that resized kept its terminal on the socket it had
  expect(traffic.open(), 'terminal sockets').toBe(1);
  expect(traffic.opened(), 'terminal sockets opened by the resizes').toBe(sockets);

  await page.reload();
  await expect(workspace(page).sidebar).toBeVisible();
  await expect.poll(async () => Math.abs((await columnWidth(page)) - pressed)).toBeLessThanOrEqual(2);

  await expect
    .poll(() => reports().at(-1)?.panels)
    .toEqual([
      { id: 'projects', use: 'caw.projects', status: 'mounted' },
      { id: 'terminal', use: 'caw.terminal', status: 'mounted', attached: 1 },
    ]);
  expect(JSON.stringify(reports())).not.toContain(session.name);
});

test('LH-27 a size dragged on a layout that changed elsewhere is not saved, and said', async ({ app, watch }) => {
  await enableCustomization(app);
  const page = await watch.page();
  await signIn(page, await app.instance.accessUrl());
  await expect(separator(page)).toBeVisible();

  // the other change lands while the write of this page is on its way
  watch.allowFailedLoad('/api/v3/layout/ops', 409);
  await page.route('**/api/v3/layout/ops', async (route) => {
    await applyLayout(app, [{ op: 'resize', panel: 'projects', size: { px: 300 } }]);
    await route.continue();
  });
  await separator(page).focus();
  await page.keyboard.press('ArrowRight');

  await expect(page.locator('.lhost-note')).toHaveText(say('resize.stale'));
  await expect.poll(async () => Math.abs((await columnWidth(page)) - 300)).toBeLessThanOrEqual(2);
  expect(await firstColumnPx(app)).toBe(300);
  await page.unrouteAll({ behavior: 'wait' });
});

test('LH-27 the slot picker binds a session and clears it, and the report follows', async ({ app, watch }) => {
  await enableCustomization(app);
  const slot: LayoutOp = {
    op: 'add',
    use: 'caw.terminal',
    id: 'second',
    config: { bind: 'slot', slot: 'a' },
    side: 'bottom',
  };
  await applyLayout(app, [slot]);
  const shown = await app.instance.createSession(app.world.folders.alpha);
  const picked = await app.instance.createSession(app.world.folders.beta);
  const page = await watch.page();
  const reports = watchReports(page);
  await signIn(page, await app.instance.accessUrl());
  await openSession(page, app.origin, shown.name);
  const second = page.locator('[data-instance="second"]');
  const reported = () =>
    reports()
      .at(-1)
      ?.panels.find((panel) => panel.id === 'second');
  await expect.poll(reported).toEqual({ id: 'second', use: 'caw.terminal', status: 'suspended', attached: 0 });

  await second.getByRole('button', { name: say('slot.pick'), exact: true }).click();
  await page.getByRole('menuitem', { name: picked.name, exact: true }).click();
  await expect(workspace(page).region(picked.name)).toBeVisible();
  await expect.poll(reported).toEqual({ id: 'second', use: 'caw.terminal', status: 'mounted', attached: 1 });

  await second.getByRole('button', { name: say('slot.clear'), exact: true }).click();
  await expect(workspace(page).region(picked.name)).toBeHidden();
  await expect.poll(reported).toEqual({ id: 'second', use: 'caw.terminal', status: 'suspended', attached: 0 });
  // the session goes on: the picker offers it again
  await second.getByRole('button', { name: say('slot.pick'), exact: true }).click();
  await expect(page.getByRole('menuitem', { name: picked.name, exact: true })).toBeVisible();
  expect(JSON.stringify(reports())).not.toContain(picked.name);
  await page.keyboard.press('Escape');
  await applyLayout(app, [{ op: 'remove', panel: 'second' }]);
});
