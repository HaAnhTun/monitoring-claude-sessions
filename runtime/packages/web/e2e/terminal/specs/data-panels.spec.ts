// The data panels in the built app (CAW-141), on a real instance with the fake claude in Chrome: the first load under the page
// policy in English and Vietnamese with axe, at most two requests of the panels in flight however many there are, and the last
// good rows kept while a source fails. Each `AUD-nn` is a row of docs/design/data-panels-security-audit.md.
import type { LayoutOp, PanelInstance } from '@mcs/shared/layout';
import type { Page, Route } from '@playwright/test';

import { messages } from '../../../src/panels-registry/data/i18n.ts';
import { runAxe } from '../../support/axe.ts';
import { signIn, workspace, type Locale } from '../dom.ts';
import { expect, test } from '../fixture.ts';
import { applyLayout, enableCustomization } from './layout-helpers.ts';

test.use({ appPurpose: 'e2e-data-panels' });

type Config = NonNullable<PanelInstance['config']>;

const cell = (field: string, render: string, title: string) => ({ field, render, title });

/** Each panel asks with a limit of its own, so its requests are told from those of the page. */
const PANELS: Readonly<Record<string, Config>> = {
  rows: {
    source: 'sessions',
    query: { limit: 7 },
    refreshSeconds: 5,
    view: {
      kind: 'table',
      columns: [
        { ...cell('label', 'text', 'Session'), link: { session: 'id' } },
        cell('state.state', 'state', 'State'),
        cell('lastActivityAt', 'relative-time', 'Last activity'),
      ],
    },
  },
  agents: {
    source: 'agents',
    query: { limit: 8 },
    view: { kind: 'list', primary: { field: 'label', render: 'text' }, badge: { field: 'kind', render: 'badge' } },
  },
  recent: {
    source: 'events',
    query: { limit: 9 },
    view: { kind: 'list', primary: { field: 'summary', render: 'text' }, meta: { field: 'at', render: 'time' } },
  },
  tools: {
    source: 'tools',
    query: { limit: 11 },
    view: { kind: 'table', columns: [cell('toolName', 'text', 'Tool'), cell('calls', 'number', 'Calls')] },
  },
};

const SOURCES = { rows: 'sessions', agents: 'agents', recent: 'events', tools: 'tools' } as const;
const LIMITS = new Set(['7', '8', '9', '11']);
const IDS = Object.keys(SOURCES) as (keyof typeof SOURCES)[];

/**
 * Where each panel goes: the tables under the terminal, where they are wide enough to be tables, the lists under the project
 * list. A third column would not fit the reference width.
 */
const PLACES = { rows: 'terminal', agents: 'projects', recent: 'agents', tools: 'rows' } as const;
const ADD: readonly LayoutOp[] = IDS.map((id) => ({
  op: 'add',
  use: 'caw.data',
  id,
  beside: PLACES[id],
  side: id === 'tools' ? 'right' : 'bottom',
  config: PANELS[id],
}));
const REMOVE: readonly LayoutOp[] = IDS.map((panel) => ({ op: 'remove', panel }));

const isPanelRead = (url: URL): boolean => LIMITS.has(url.searchParams.get('limit') ?? '');
const panel = (page: Page, id: string) => page.locator(`[data-instance="${id}"]`);
/** The fixed first line of a data panel, from its own catalogue. */
const provenance = (source: string, locale: Locale): string => messages[locale].provenance.replace('{source}', source);

for (const locale of ['en', 'vi'] as const) {
  test(`AUD-70 the data panels draw on the first load under the page policy, with no axe violation (${locale})`, async ({
    app,
    watch,
  }) => {
    await enableCustomization(app);
    await applyLayout(app, ADD);
    const page = await watch.page({ prefs: { locale, theme: 'light' } });
    await signIn(page, await app.instance.accessUrl(), locale);
    await expect(panel(page, 'rows').getByRole('table')).toContainText(app.world.labels.resumable);
    await expect(panel(page, 'agents').getByRole('list')).toBeVisible();
    await expect(panel(page, 'recent').getByRole('list')).toBeVisible();
    await expect(panel(page, 'tools').locator('.dp')).toBeVisible();
    for (const [id, source] of Object.entries(SOURCES)) {
      await expect(panel(page, id).getByText(provenance(source, locale))).toBeVisible();
    }
    await expect(workspace(page, locale).sidebar).toBeVisible();
    expect(await runAxe(page, { locale, theme: 'light' })).toEqual([]);
    expect(watch.violations()).toEqual([]);
    await applyLayout(app, REMOVE);
  });
}

test('AUD-71 keeps two requests of the panels in flight, and the last good rows while a source fails', async ({
  app,
  watch,
}) => {
  await enableCustomization(app);
  await applyLayout(app, ADD);
  const page = await watch.page();

  const held: Route[] = [];
  let started = 0;
  let inFlight = 0;
  let peak = 0;
  let holding = true;
  let failing = false;
  const finish = async (route: Route): Promise<void> => {
    const failed = failing && new URL(route.request().url()).searchParams.get('limit') === '7';
    await (failed ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : route.continue());
    inFlight -= 1;
  };
  await page.route(isPanelRead, async (route) => {
    started += 1;
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    if (holding) held.push(route);
    else await finish(route);
  });
  await signIn(page, await app.instance.accessUrl());

  await test.step('four panels, two requests: the others wait for a free slot', async () => {
    await expect.poll(() => started).toBe(2);
    // a whole poll of the layout later, the other two panels have still asked for nothing
    await page.waitForResponse((response) => response.url().endsWith('/api/v3/layout'));
    expect(started).toBe(2);
    const first = held.shift();
    if (first !== undefined) await finish(first);
    await expect.poll(() => started).toBe(3);
    holding = false;
    await Promise.all(held.splice(0).map(finish));
    await expect(panel(page, 'rows').getByRole('table')).toContainText(app.world.labels.resumable);
    await expect.poll(() => started).toBeGreaterThanOrEqual(4);
    expect(peak).toBe(2);
  });

  await test.step('a source that starts to fail leaves its rows on the screen', async () => {
    watch.allowFailedLoad('/api/v3/sessions', 500);
    failing = true;
    const frame = panel(page, 'rows').locator('.lhost-frame');
    await expect(frame).toHaveAttribute('data-status', 'error', { timeout: 60_000 });
    await expect(panel(page, 'rows').getByRole('table')).toContainText(app.world.labels.resumable);
    await expect(panel(page, 'tools').locator('.lhost-frame')).toHaveAttribute('data-status', 'ok');
    failing = false;
    await panel(page, 'rows').getByRole('button', { name: 'Retry now' }).click();
    await expect(frame).toHaveAttribute('data-status', 'ok');
  });
  await applyLayout(app, REMOVE);
});
