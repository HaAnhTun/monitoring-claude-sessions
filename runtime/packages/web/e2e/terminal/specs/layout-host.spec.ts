// LH-19 and LH-20 (ADR 0126): the layout host on a real instance, a real pseudo console with the fake claude and the built app
// in Chrome. Fifty layouts applied one after the other keep the same program and its screen, one socket per visible terminal
// and at most one resize per change; the first load breaks no rule of the page policy, and each panel is a chunk of its own.
import type { LayoutOp } from '@mcs/shared/layout';
import type { Page } from '@playwright/test';

import {
  fittedSize,
  focusTerminal,
  openSession,
  rowsStartingWith,
  screenFlat,
  signIn,
  typeLine,
  waitForRow,
  workspace,
} from '../dom.ts';
import { expect, test } from '../fixture.ts';
import {
  applyLayout,
  awaitLayout,
  drawnPanels,
  enableCustomization,
  panelChunks,
  watchTerminalTraffic,
} from './layout-helpers.ts';

test.use({ appPurpose: 'e2e-layout' });

const HEALTH = { op: 'add', use: 'caw.health', id: 'health' } as const;
const DROP: LayoutOp = { op: 'remove', panel: 'health' };

/** Ten gestures that leave the terminal at least 80 columns at 1440 px; the walk ends where it began, five times over. */
const GESTURES: readonly (readonly LayoutOp[])[] = [
  [{ op: 'move', panel: 'terminal', side: 'left' }],
  [{ op: 'move', panel: 'terminal', side: 'right' }],
  [{ ...HEALTH, beside: 'terminal', side: 'bottom' }],
  [{ op: 'move', panel: 'health', beside: 'terminal', side: 'top' }],
  [{ op: 'resize', panel: 'projects', size: { px: 360 } }],
  [DROP],
  // a panel added into the tab of the terminal would hide it, so this one goes under the whole layout
  [{ ...HEALTH, side: 'bottom' }],
  [DROP],
  [{ op: 'resize', panel: 'projects', size: { px: 280 } }],
  [{ op: 'resize', panel: 'projects', size: { px: 320 } }],
];
const ROUNDS = 5;

/** Asks the fake claude for its process ids and answers the line it wrote. */
async function askPid(page: Page): Promise<string> {
  const before = (await rowsStartingWith(page, 'PID:')).length;
  await focusTerminal(page);
  await typeLine(page, '/pid');
  await expect.poll(async () => (await rowsStartingWith(page, 'PID:')).length).toBeGreaterThan(before);
  return (await waitForRow(page, 'PID:')).trim();
}

/** The terminal of `session` is connected and shows the replay of the same program: its last answer is on the screen. */
async function expectAttached(page: Page, session: string, marker: string, when: string): Promise<void> {
  const ui = workspace(page);
  await expect(ui.region(session), when).toBeVisible();
  await expect(ui.statusLine, when).toHaveText('');
  await expect.poll(() => screenFlat(page), { message: when }).toContain(marker);
}

test('LH-19 the first load draws the default layout under the page policy, one chunk per panel', async ({
  app,
  watch,
}) => {
  const page = await watch.page();
  await signIn(page, await app.instance.accessUrl());
  await expect(page.locator('[data-instance="projects"]')).toBeVisible();
  expect(await drawnPanels(page)).toEqual(['projects', 'terminal']);
  await expect(page.locator('#project-list')).toBeVisible();
  expect(panelChunks()).toEqual([
    'activity',
    'data',
    'errors',
    'health',
    'monitor',
    'projects',
    'tasks',
    'terminal',
    'tokens-usage',
  ]);
  // the fixture fails the test for any securitypolicyviolation or console error of the page
  expect(watch.violations()).toEqual([]);
});

/** The width of the project column: 320 px, and 280 px in a window narrower than 1280 px (design 05 section 7.4). */
async function listWidth(page: Page): Promise<number> {
  const box = await page.locator('.lhost-group > [data-panel]').first().boundingBox();
  return box?.width ?? 0;
}

test('LH-19 the project column keeps its width, also when the sign-in answers late', async ({ app, watch }) => {
  const page = await watch.page();
  await signIn(page, await app.instance.accessUrl());
  await expect.poll(() => listWidth(page)).toBeCloseTo(320, -1);
  // the column is folded while the page does not know yet whether there is one
  await page.route('**/api/v3/auth/session', async (route) => {
    await page.waitForTimeout(1000);
    await route.continue();
  });
  await page.reload();
  await expect(workspace(page).sidebar).toBeVisible();
  await expect.poll(() => listWidth(page)).toBeCloseTo(320, -1);
  await page.unrouteAll({ behavior: 'wait' });
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.reload();
  await expect.poll(() => listWidth(page)).toBeCloseTo(280, -1);
});

test('LH-18 a folded column is hidden only while the terminal header can bring it back', async ({ app, watch }) => {
  await enableCustomization(app);
  const page = await watch.page();
  await signIn(page, await app.instance.accessUrl());
  const session = (await app.instance.createSession(app.world.folders.alpha)).name;
  await openSession(page, app.origin, session);
  const ui = workspace(page);
  await ui.listToggle.click();
  await expect(ui.sidebar).toBeHidden();
  // the terminal goes behind a new tab, and its header with it
  await awaitLayout(page, await applyLayout(app, [{ ...HEALTH, into: 'terminal' }]));
  await expect(ui.sidebar).toBeVisible();
  await page.getByRole('tab', { name: 'Terminal' }).click();
  await expect(ui.sidebar).toBeHidden();
  await ui.listToggle.click();
  await expect(ui.sidebar).toBeVisible();
  // the tests of this file share the instance: the next one starts from the default layout
  await applyLayout(app, [DROP]);
});

test('LH-20 fifty layouts: the same program and screen, one socket, at most one resize per change', async ({
  app,
  watch,
}) => {
  test.setTimeout(420_000);
  const { instance, origin, world } = app;
  await enableCustomization(app);
  const page = await watch.page();
  const traffic = watchTerminalTraffic(page);
  await signIn(page, await instance.accessUrl());
  const session = (await instance.createSession(world.folders.alpha)).name;
  await openSession(page, origin, session);
  await focusTerminal(page);

  const [ready = ''] = await rowsStartingWith(page, 'READY pid=');
  expect(ready).not.toBe('');
  const marker = await askPid(page);

  let layouts = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    // asked again in each round: the lines a resize prints push an older answer off the screen
    expect(await askPid(page), `process of round ${String(round + 1)}`).toBe(marker);
    for (const ops of GESTURES) {
      const sent = traffic.resizes().length;
      const revision = await applyLayout(app, ops);
      await awaitLayout(page, revision);
      layouts += 1;
      await expectAttached(page, session, marker, `layout ${String(layouts)}`);
      expect(traffic.open(), 'terminal sockets').toBe(1);
      const size = await fittedSize(page);
      expect(size.cols, `columns after layout ${String(layouts)}`).toBeGreaterThanOrEqual(80);
      const frames = traffic.resizes().slice(sent);
      expect(frames.length, `resize frames of layout ${String(layouts)}`).toBeLessThanOrEqual(1);
    }
  }
  expect(layouts).toBe(50);

  for (const frame of traffic.resizes()) {
    expect(frame.cols).toBeGreaterThanOrEqual(80);
    expect(frame.rows).toBeGreaterThanOrEqual(5);
  }
  expect(await askPid(page)).toBe(marker);
  await expect(workspace(page).sidebar).toBeVisible();

  // hidden behind a new tab, the terminal closes its socket; shown again, it attaches to the same program
  await awaitLayout(page, await applyLayout(app, [{ ...HEALTH, into: 'terminal' }]));
  await expect.poll(() => traffic.open(), 'sockets of a hidden terminal').toBe(0);
  await page.getByRole('tab', { name: 'Terminal' }).click();
  await expectAttached(page, session, marker, 'the terminal tab');
  expect(traffic.open(), 'terminal sockets').toBe(1);
});
