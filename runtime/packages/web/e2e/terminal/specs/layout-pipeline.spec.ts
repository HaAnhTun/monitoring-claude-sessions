// LH-24 (ADR 0127): a proposed change in a real browser on a real instance, in English and in Vietnamese. The proposal of an
// agent appears, the preview shows frames and opens no socket, Apply changes the arrangement and Undo gives the document back
// byte for byte. A foreign edit of `active.json` is a proposal of source disk, and the old arrangement stays.
import type { LayoutOp } from '@mcs/shared/layout';
import type { Page } from '@playwright/test';

import { formatMessage } from '../../../src/i18n/format-message.ts';
import type { Locale } from '../../../src/i18n/types.ts';
import { messages } from '../../../src/layout-host/i18n.ts';
import { openSession, signIn } from '../dom.ts';
import { expect, test } from '../fixture.ts';
import {
  applyLayout,
  drawnPanels,
  editActivePointer,
  enableCustomization,
  proposeAsAgent,
  watchTerminalTraffic,
  workingCopy,
} from './layout-helpers.ts';

test.use({ appPurpose: 'e2e-layout-pipeline' });

const MOVE: LayoutOp = { op: 'move', panel: 'terminal', side: 'left' };
const REQUEST = 'FIXTURE <b>put the terminal on the left</b>';

function ui(page: Page, locale: Locale) {
  const say = (key: keyof (typeof messages)['en'], args?: Record<string, string | number>): string =>
    formatMessage(messages[locale][key], args, locale);
  const bar = page.getByRole('region', { name: say('proposal.region') });
  const banner = page.getByRole('region', { name: say('preview.region') });
  const notice = page.getByRole('status', { name: say('undo.region') });
  return { say, bar, banner, notice };
}

for (const [locale, id] of [
  ['en', 'p-e2e00001'],
  ['vi', 'p-e2e00002'],
] as const) {
  test(`LH-24 an agent proposal is previewed, applied and undone (${locale})`, async ({ app, watch }) => {
    await enableCustomization(app);
    // a gesture first, so the applied layout has a working copy that Undo has to give back
    await applyLayout(app, [{ op: 'resize', panel: 'projects', size: { px: locale === 'en' ? 340 : 360 } }]);
    const before = workingCopy(app, 'default');
    const session = await app.instance.createSession(app.world.folders.alpha);

    const page = await watch.page({ prefs: { locale } });
    const traffic = watchTerminalTraffic(page);
    const { say, bar, banner, notice } = ui(page, locale);
    await signIn(page, await app.instance.accessUrl(), locale);
    await openSession(page, app.origin, session.name, locale);

    await proposeAsAgent(app, id, [MOVE], REQUEST);
    await expect(bar).toContainText(REQUEST);
    await expect(bar).toContainText(say('proposal.from.agent'));
    expect(await drawnPanels(page)).toEqual(['projects', 'terminal']);

    // the writes of the person: the render report the page sends by itself (ADR 0122) changes nothing
    const posts = () =>
      watch.requests().filter((request) => request.method === 'POST' && request.pathname !== '/api/v3/layout/report')
        .length;
    const written = posts();
    await bar.getByRole('button', { name: say('proposal.preview'), exact: true }).click();
    await expect(banner).toContainText(say('preview.body'));
    await expect(page.getByText(say('inert.body')).first()).toBeVisible();
    await expect.poll(() => drawnPanels(page)).toEqual(['terminal', 'projects']);
    await expect.poll(() => traffic.open()).toBe(0);
    expect(posts()).toBe(written);
    await banner.getByRole('button', { name: say('preview.exit'), exact: true }).click();
    await expect.poll(() => traffic.open()).toBe(1);
    expect(await drawnPanels(page)).toEqual(['projects', 'terminal']);
    expect(posts()).toBe(written);

    await bar.getByRole('button', { name: say('proposal.apply'), exact: true }).click();
    await expect.poll(() => drawnPanels(page)).toEqual(['terminal', 'projects']);
    await expect(bar).toBeHidden();
    expect(workingCopy(app, 'default')).not.toBe(before);

    await notice.getByRole('button', { name: say('undo.button'), exact: true }).click();
    await expect.poll(() => drawnPanels(page)).toEqual(['projects', 'terminal']);
    await expect(notice).toBeHidden();
    expect(workingCopy(app, 'default')).toBe(before);

    await app.instance.killSession(session.name);
  });
}

test('LH-24 a foreign edit of active.json is a disk proposal and the old layout stays', async ({ app, watch }) => {
  await enableCustomization(app);
  const page = await watch.page();
  const { say, bar } = ui(page, 'en');
  await signIn(page, await app.instance.accessUrl());
  await expect(page.locator('[data-instance="terminal"]')).toBeVisible();
  const drawn = await drawnPanels(page);

  await editActivePointer(app, [MOVE]);
  await expect(bar).toContainText(say('proposal.from.disk'));
  expect(await drawnPanels(page)).toEqual(drawn);
  await bar.getByRole('button', { name: say('proposal.reject'), exact: true }).click();
  await expect(bar).toBeHidden();
  expect(await drawnPanels(page)).toEqual(drawn);
});
