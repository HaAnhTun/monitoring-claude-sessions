// CAW-171 (V4 WP-126), 04 11.4: the behaviour rows that outlived the comparison with the old UI, on the demo data in a real
// browser: an old hash link, the preferences across a reload, the one-time import of the old preference key, the keyboard
// shortcuts, a partial transcript and its older entries, the subagents of a workflow and the notice of a list that changed.
import { appendFileSync } from 'node:fs';
import { basename } from 'node:path';

import { expect, test, type Page } from '@playwright/test';
import { routes } from '@mcs/shared';
import { buildClaudeHome, TranscriptBuilder } from '@mcs/testkit';

import { startE2eInstance, type E2eInstance } from '../support/instance.ts';
import { visibleText, wholeText } from '../support/text.ts';

const PERF = Math.max(1, Number(process.env['MCS_PERF_FACTOR'] ?? '1') || 1);
const PAGE_MS = 30_000 * PERF;

const PREFS_KEY = 'mcs.ui.v3';
const LEGACY_KEY = 'ccm.prefs.v1';

let instance: E2eInstance | undefined;

test.beforeAll(async () => {
  instance = await startE2eInstance({ slug: 'e2e-behaviour' });
  await instance.settle(Object.values(instance.demo.sessions).map((session) => session.sessionId));
});

test.afterAll(async () => {
  await instance?.stop();
  instance = undefined;
});

function running(): E2eInstance {
  if (instance === undefined) throw new Error('the instance of the behaviour spec did not start');
  return instance;
}

async function sessionOf(id: string) {
  return routes.getSession.response.parse(await running().getJson(`/api/v3/sessions/${id}`));
}

async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${running().baseUrl}${path}`);
}

/** The `h1` of the page is this text: the page is drawn. */
async function expectPage(page: Page, heading: string): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible({ timeout: PAGE_MS });
}

async function openTranscript(page: Page, sessionId: string): Promise<void> {
  await open(page, `/sessions/${sessionId}?tab=transcript`);
  await expect(page.locator('li[data-row-key]').first()).toBeVisible({ timeout: PAGE_MS });
}

/** The stored text of a key of this origin. */
async function stored(page: Page, key: string): Promise<string | null> {
  return page.evaluate<string | null, string>((name) => {
    const storage = Reflect.get(globalThis, 'localStorage') as { getItem(key: string): string | null };
    return storage.getItem(name);
  }, key);
}

async function store(page: Page, key: string, value: unknown): Promise<void> {
  await page.evaluate(
    ([name, text]) => {
      const storage = Reflect.get(globalThis, 'localStorage') as { setItem(key: string, value: string): void };
      storage.setItem(name ?? '', text ?? '');
    },
    [key, JSON.stringify(value)],
  );
}

function parsed(text: string | null): unknown {
  return text === null ? null : JSON.parse(text);
}

test('an old hash link opens the session page', async ({ page }) => {
  const { demo } = running();
  const a = demo.sessions.A.sessionId;
  // The redirect goes to `?tab=transcript`, and the page at once writes the canonical address, which leaves defaults out
  // (04-ui.md 3.2). The address that stays is the one to expect; the chosen view is read from the tab bar.
  const transcriptTab = page
    .getByRole('navigation', { name: visibleText('detail.tabs.label') })
    .getByRole('link', { name: visibleText('detail.tab.transcript'), exact: true });
  await open(page, `/#sid=${a}&agent=`);
  await expect(page).toHaveURL(`${running().baseUrl}/sessions/${a}`, { timeout: PAGE_MS });
  await expectPage(page, (await sessionOf(a)).label);
  await expect(transcriptTab).toHaveAttribute('aria-current', 'page');

  const f = demo.sessions.F.sessionId;
  const agent = demo.sessions.F.agents[0]?.agentId ?? '';
  expect(agent, 'the fixture session F has a subagent').not.toBe('');
  await open(page, `/#sid=${f}&agent=${agent}`);
  await expect(page).toHaveURL(`${running().baseUrl}/sessions/${f}?agent=${agent}`, { timeout: PAGE_MS });
  // the page of an agent names the session and then the agent
  await expect(page.getByRole('heading', { level: 1 })).toContainText((await sessionOf(f)).label, { timeout: PAGE_MS });
  await expect(transcriptTab).toHaveAttribute('aria-current', 'page');
});

test('theme, density, columns and language are still chosen after a reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, '/sessions');
  await expectPage(page, visibleText('route.sessions.title'));
  const table = page.getByRole('table', { name: visibleText('sessions.table.caption') });
  await expect(table).toBeVisible({ timeout: PAGE_MS });
  const headersBefore = await table.getByRole('columnheader').count();
  await page.getByRole('button', { name: wholeText(visibleText('sessions.columns.button')) }).click();
  const chooser = page.getByRole('dialog', { name: visibleText('sessions.columns.panel') });
  const off = chooser.getByRole('checkbox', { checked: false }).first();
  const column = (await off.locator('xpath=..').innerText()).trim();
  const added = chooser.getByRole('checkbox', { name: column, exact: true });
  await added.check();
  await page.keyboard.press('Escape');
  await expect(table.getByRole('columnheader')).toHaveCount(headersBefore + 1);

  await open(page, '/settings?section=preferences');
  await expectPage(page, visibleText('route.settings.title'));
  const main = page.getByRole('main');
  await main.getByRole('radio', { name: visibleText('menu.theme.dark'), exact: true }).check();
  await main.getByRole('radio', { name: visibleText('menu.density.compact'), exact: true }).check();
  await main.locator('input[type="radio"][value="vi"]').check();
  await expectPage(page, visibleText('route.settings.title', undefined, 'vi'));

  const html = page.locator('html');
  const expectChosen = async (): Promise<void> => {
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await expect(html).toHaveAttribute('data-density', 'compact');
    await expect(html).toHaveAttribute('lang', 'vi');
  };
  await page.reload();
  await expectPage(page, visibleText('route.settings.title', undefined, 'vi'));
  await expectChosen();
  await expect(
    main.getByRole('radio', { name: visibleText('menu.theme.dark', undefined, 'vi'), exact: true }),
  ).toBeChecked();
  await expect(
    main.getByRole('radio', { name: visibleText('menu.density.compact', undefined, 'vi'), exact: true }),
  ).toBeChecked();
  await expect(main.locator('input[type="radio"][value="vi"]')).toBeChecked();

  await open(page, '/sessions');
  await expectPage(page, visibleText('route.sessions.title', undefined, 'vi'));
  await expectChosen();
  const reloaded = page.getByRole('table', { name: visibleText('sessions.table.caption', undefined, 'vi') });
  await expect(reloaded.getByRole('columnheader')).toHaveCount(headersBefore + 1, { timeout: PAGE_MS });
});

test('the old preference key is imported once and never written', async ({ page }) => {
  // a file of the origin that runs no script of the app: the old key is there before the app looks for it
  await open(page, '/theme-init.js');
  const legacy = {
    theme: 'dark',
    density: 'compact',
    newestFirst: false,
    kinds: { say: false, think: true },
    collapsed: { 'FIXTURE-group': true },
    sel: { sid: 'FIXTURE', agent: '' },
    filter: 'FIXTURE',
    showAll: true,
  };
  await store(page, LEGACY_KEY, legacy);
  const before = await stored(page, LEGACY_KEY);
  expect(await stored(page, PREFS_KEY)).toBeNull();

  const html = page.locator('html');
  await open(page, '/settings?section=preferences');
  await expectPage(page, visibleText('route.settings.title'));
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(html).toHaveAttribute('data-density', 'compact');
  const main = page.getByRole('main');
  await expect(main.getByRole('checkbox', { name: visibleText('transcript.toolbar.kind.say') })).not.toBeChecked();
  await expect(main.getByRole('checkbox', { name: visibleText('transcript.toolbar.kind.think') })).toBeChecked();
  const imported = parsed(await stored(page, PREFS_KEY));
  expect(imported).toMatchObject({
    theme: legacy.theme,
    density: legacy.density,
    newestFirst: legacy.newestFirst,
    kinds: legacy.kinds,
    collapsed: legacy.collapsed,
  });
  for (const gone of ['sel', 'filter', 'showAll']) expect(imported).not.toHaveProperty(gone);
  expect(await stored(page, LEGACY_KEY)).toBe(before);

  await main.getByRole('radio', { name: visibleText('menu.theme.light'), exact: true }).check();
  await expect(html).toHaveAttribute('data-theme', 'light');
  expect(await stored(page, LEGACY_KEY), 'a choice does not write the old key').toBe(before);

  // the old page chooses again: the new key exists, so nothing is taken over a second time
  await store(page, LEGACY_KEY, { theme: 'dark', density: 'comfortable' });
  const changed = await stored(page, LEGACY_KEY);
  await page.reload();
  await expectPage(page, visibleText('route.settings.title'));
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(html).toHaveAttribute('data-density', 'compact');
  expect(await stored(page, LEGACY_KEY)).toBe(changed);
});

test('the shortcuts work, and are ignored in a field and in a dialog', async ({ page }) => {
  const b = running().demo.sessions.B.sessionId;
  await openTranscript(page, b);
  const follow = page.getByRole('switch', { name: visibleText('transcript.toolbar.follow') });
  const box = page.getByRole('searchbox', { name: visibleText('transcript.toolbar.search') });
  const dialog = page.getByRole('dialog', { name: visibleText('shortcuts.title') });
  const focused = page.locator('li[data-row-key]:focus');
  const errorAt = (position: number) =>
    page.getByText(visibleText('transcript.notice.errorPosition', { position, total: 2 }), { exact: true }).first();

  await test.step('f turns follow off and on', async () => {
    await expect(follow).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('f');
    await expect(follow).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('f');
    await expect(follow).toHaveAttribute('aria-checked', 'true');
  });

  await test.step('/ goes to the search box, where the keys are only text', async () => {
    await page.keyboard.press('/');
    await expect(box).toBeFocused();
    await expect(box).toHaveValue('');
    await page.keyboard.type('f][?/');
    await expect(box).toHaveValue('f][?/');
    await expect(box).toBeFocused();
    await expect(follow).toHaveAttribute('aria-checked', 'true');
    await expect(dialog).toBeHidden();
    await box.fill('');
    await box.blur();
  });

  await test.step('? opens the list of shortcuts, where the keys do nothing', async () => {
    await page.keyboard.press('?');
    await expect(dialog).toBeVisible();
    for (const key of ['f', ']', '/']) await page.keyboard.press(key);
    await expect(follow).toHaveAttribute('aria-checked', 'true');
    await expect(box).not.toBeFocused();
    await expect(focused).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  await test.step('] and [ step through the two errors of the failed session', async () => {
    expect((await sessionOf(b)).errorCount).toBe(2);
    await page.keyboard.press(']');
    await expect(errorAt(1)).toBeVisible();
    await expect(focused).toHaveClass(/tr--error/);
    const first = await focused.getAttribute('data-row-key');
    await page.keyboard.press(']');
    await expect(errorAt(2)).toBeVisible();
    await expect(focused).toHaveClass(/tr--error/);
    await expect(focused).not.toHaveAttribute('data-row-key', first ?? '');
    await page.keyboard.press('[');
    await expect(errorAt(1)).toBeVisible();
    await expect(focused).toHaveAttribute('data-row-key', first ?? '');
  });

  await test.step('/ goes to the search field of the session list', async () => {
    await open(page, '/sessions');
    await expectPage(page, visibleText('route.sessions.title'));
    const search = page.getByRole('textbox', { name: visibleText('sessions.filter.search'), exact: true });
    await expect(search).toBeVisible({ timeout: PAGE_MS });
    await page.keyboard.press('/');
    await expect(search).toBeFocused();
  });
});

test('a transcript with a half-written line says so, and older entries load on demand', async ({ page }) => {
  const e = running().demo.sessions.E;
  await openTranscript(page, e.sessionId);
  const rows = page.locator('li[data-row-key]');
  const banner = page.locator('.tv-banner--partial');
  await expect(banner).toHaveCount(0);

  await test.step('Load older adds the entries before the first one', async () => {
    const loaded = await rows.count();
    const last = await rows.last().getAttribute('data-row-key');
    await page
      .locator('.tv-older')
      .getByRole('button', { name: visibleText('transcript.loadOlder') })
      .click();
    await expect.poll(() => rows.count(), { timeout: PAGE_MS }).toBeGreaterThan(loaded);
    // newest first: the oldest entry is at the end, and it is an older one now
    await expect(rows.last()).not.toHaveAttribute('data-row-key', last ?? '');
  });

  await test.step('the banner is there while a line is half written', async () => {
    const builder = new TranscriptBuilder({
      sessionId: e.sessionId,
      cwd: running().repo,
      startMs: Date.now(),
      uuidSeed: 'behaviour-partial',
    });
    builder.assistant({ messageId: 'msg_behaviour_partial', text: 'FIXTURE the finished line', stop: 'end_turn' });
    const line = builder.lines()[0] ?? '';
    appendFileSync(e.transcriptPath, line.slice(0, 80));
    await page.reload();
    await expect(banner).toBeVisible({ timeout: PAGE_MS });
    appendFileSync(e.transcriptPath, `${line.slice(80)}\n`);
    await expect(rows.filter({ hasText: 'FIXTURE the finished line' })).toHaveCount(1, { timeout: PAGE_MS });
    await expect(banner).toHaveCount(0, { timeout: PAGE_MS });
  });
});

test('the subagents of a workflow are one group', async ({ page }) => {
  const f = running().demo.sessions.F;
  await open(page, `/sessions/${f.sessionId}?tab=agents`);
  await expectPage(page, (await sessionOf(f.sessionId)).label);
  const agents = routes.sessionAgents.response.parse(await running().getJson(`/api/v3/sessions/${f.sessionId}/agents`));
  const workflows = new Set(agents.items.flatMap((agent) => (agent.workflow === null ? [] : [agent.workflow.runId])));
  expect(workflows.size, 'the demo has one workflow').toBe(1);
  const name = agents.items.find((agent) => agent.workflow !== null)?.workflow?.name ?? '';
  expect(name).not.toBe('');

  const group = page.locator('section.agent-group').filter({ hasText: name });
  await expect(group).toHaveCount(1, { timeout: PAGE_MS });
  await expect(page.locator('section.agent-group')).toHaveCount(1);
  await expect(group.getByRole('button').first()).toContainText(`(${String(f.agents.length)}`);
  await expect(group.locator('tbody').getByRole('row')).toHaveCount(f.agents.length);
});

test('the notice of a changed list stays in view while the list is scrolled', async ({ page }) => {
  const { demo, repo } = running();
  await page.setViewportSize({ width: 1280, height: 420 });
  await open(page, '/sessions');
  await expectPage(page, visibleText('route.sessions.title'));
  const rows = page
    .getByRole('table', { name: visibleText('sessions.table.caption') })
    .locator('tbody')
    .getByRole('row');
  await expect(rows).toHaveCount(Object.keys(demo.sessions).length, { timeout: PAGE_MS });
  await expect(page.locator('[data-connection]')).toHaveAttribute('data-connection', 'live', { timeout: PAGE_MS });

  /** Scrolls whatever scrolls the page to this share of its height, and answers how far it went. */
  const scrollTo = (share: number): Promise<number> =>
    page.evaluate<number>(`(() => {
      const main = document.querySelector('main');
      const box = main.scrollHeight > main.clientHeight ? main : document.scrollingElement;
      box.scrollTop = (box.scrollHeight - box.clientHeight) * ${String(share)};
      return box.scrollTop;
    })()`);
  expect(await scrollTo(0.5), 'the list is longer than the window').toBeGreaterThan(8);

  const notice = page.getByRole('status', { name: visibleText('sessions.changed.label') });
  await expect(notice).toHaveCount(0);
  buildClaudeHome(demo.claudeHome, {
    nowMs: Date.now(),
    sessions: [
      {
        id: '7b7b7b7b-0000-4000-8000-000000000001',
        project: basename(demo.projectDir),
        cwd: repo,
        startMs: Date.now() - 5_000,
        mtimeAgeMs: 0,
        build: (b) => {
          // a prompt the demo rule matches: an unmatched session is not listed by default
          b.user('FIXTURE Run STEP=Z: a session that arrives late');
          b.assistant({ messageId: 'msg_behaviour_late', text: 'FIXTURE Here.', stop: 'end_turn' });
        },
      },
    ],
  });
  await expect(notice).toBeVisible({ timeout: PAGE_MS });
  await expect(rows, 'the list did not move under the reader').toHaveCount(Object.keys(demo.sessions).length);
  for (const share of [0.3, 0.7, 1]) {
    await scrollTo(share);
    await expect(notice).toBeInViewport({ ratio: 1 });
  }
  await notice.getByRole('button', { name: visibleText('sessions.changed.refresh') }).click();
  await expect(rows).toHaveCount(Object.keys(demo.sessions).length + 1, { timeout: PAGE_MS });
  await expect(notice).toHaveCount(0);
});
