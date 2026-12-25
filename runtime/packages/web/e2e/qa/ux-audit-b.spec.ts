// The UX and accessibility audit of the second release (CAW-105; report: `docs/ux-accessibility-audit.md`): the surfaces of
// restore (the banner, the rows that are not running) and of agent control (the chip of the header, the drawer with its grant
// table and activity table, the dialog that creates a grant and the step with the secret, the strip over a terminal, the tag and
// the note of a row). TC-AUDUX-20 holds every surface at 360 to 1920 px, in both themes and both languages: no sideways scroll of
// the page or of the surface, the contrast, text size and font gates, zero violations of axe. The others walk them with the
// keyboard. One picture per surface and column is written to `MCS_SHOTS_DIR`, outside the repository, with the measured values in
// `audit-b-<column>.json`. Run it inside the machine lock (see `contract.ts`). Every value is invented.
import { writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';

import { CONTROL_LIMITS, routes, type ControlView, type TerminalRestorableResponse } from '@mcs/shared';
import type { Browser, Locator, Page } from '@playwright/test';

import { FIXTURE_BEARER, iso, makeControlled, makeControlView, makeGrant } from '../../src/test/fixtures/index.ts';
import { msg } from '../../src/test/msg.ts';
import { runAxe } from '../support/axe.ts';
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
  type ContractPage,
} from './contract.ts';
import { FIXTURE_TERMINALS, fixtureId, type FixtureApi } from './fixture-api.ts';
import type { Locale, Theme, Viewport } from './global-setup.ts';
import { measure, scrubPaths } from './measure.ts';
import type { QaInstance } from './qa-instance.ts';

/** The window sizes of the audit. 360 px is emulated by the browser context: a real headless window has no width below 500 px. */
const AUDIT_VIEWPORTS: readonly Viewport[] = [
  { width: 360, height: 740 },
  { width: 600, height: 900 },
  { width: 900, height: 700 },
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
];

const DESKTOP: Viewport = { width: 1440, height: 900 };
const NARROW: Viewport = { width: 600, height: 900 };
/** Below this width the project list of the Workspace is an overlay that a button opens. */
const LIST_OVERLAY_BELOW_PX = 1024;
const APPEAR = { state: 'visible', timeout: 20_000 } as const;

/** The longest label a grant can have, without a place to break it. */
const LONG_LABEL = 'nightly-regression-chain-of-billing-0001';
/** A note of the longest length, in Vietnamese with its stacked marks (from the catalogue): it is cut and pushes nothing. */
const LONG_NOTE = Array.from(msg('control.switch.hint', undefined, 'vi'))
  .slice(0, CONTROL_LIMITS.noteMaxChars)
  .join('')
  .trim();

// ---- what the fake server holds --------------------------------------------------------------------------------------------------

/** What a person changes in a run; the handlers answer from it. */
interface World {
  control: ControlView;
  restorable: TerminalRestorableResponse;
}

function controlView(): ControlView {
  const first = makeGrant(1, { label: LONG_LABEL, verbs: ['observe', 'spawn', 'prompt', 'interrupt', 'kill', 'note'] });
  const second = makeGrant(2, { label: 'release-check', lastUsedAt: null });
  return makeControlView({
    mode: 'on',
    grants: [first, second],
    controlled: [
      makeControlled({ name: FIXTURE_TERMINALS.session, grantId: first.id, role: 'child', lastPromptAt: iso(-20) }),
      makeControlled({ name: FIXTURE_TERMINALS.waiting, grantId: second.id, role: 'named' }),
    ],
    notes: [{ name: FIXTURE_TERMINALS.session, text: LONG_NOTE, expiresAt: iso(1800) }],
    accessCodes: { lastAt: iso(-90), count: 1 },
  });
}

function restorableList(api: FixtureApi): TerminalRestorableResponse {
  const folder = api.terminal?.folders.find((row) => row.name === 'billing-service');
  const path = folder?.path ?? null;
  if (folder === undefined || path === null) throw new Error('the fixture has no billing-service folder');
  type Entry = TerminalRestorableResponse['entries'][number];
  const entry = (n: number, over: Partial<Entry>): Entry => ({
    id: `r_${String(n).padStart(12, '0')}`,
    sessionId: fixtureId(n + 1),
    name: folder.name,
    path,
    folderKey: folder.key,
    startedAt: iso(-7200),
    lastSeenAt: iso(-3600),
    origin: 'previous',
    status: 'restorable',
    blocked: null,
    forkAllowed: true,
    ...over,
  });
  return {
    available: true,
    policy: 'ask',
    lastRun: { id: '0123456789ab', endedAt: iso(-3600), reason: 'unclean', forced: false, terminals: 5 },
    entries: [
      entry(1, {}),
      entry(2, { status: 'checking', forkAllowed: false }),
      entry(3, { status: 'blocked', blocked: 'live_elsewhere' }),
      entry(4, { status: 'blocked', blocked: 'folder_missing', forkAllowed: false, origin: 'ended' }),
      entry(5, { name: 'a-folder-with-a-rather-long-name-that-has-no-row-in-the-list', folderKey: null }),
    ],
    spacingMs: 0,
    maxSessions: 16,
    generatedAt: iso(0),
  };
}

/** Puts the control view and the restore list behind the routes; a write of the page changes what the next read answers. */
function arrange(api: FixtureApi): World {
  const world: World = { control: controlView(), restorable: restorableList(api) };
  const without = (id: string): void => {
    world.restorable = { ...world.restorable, entries: world.restorable.entries.filter((row) => row.id !== id) };
  };
  const change = (over: Partial<ControlView>): ControlView => {
    world.control = { ...world.control, ...over };
    return world.control;
  };
  const resume = api.fake.handlers.terminalResume;
  if (resume === undefined) throw new Error('the fixture API has no resume route');
  Object.assign(api.fake.handlers, {
    // as the server does: an entry that a terminal runs again is no longer offered
    terminalResume: (query, request) => {
      const { sessionId } = routes.terminalResume.body.parse(request.body);
      for (const row of world.restorable.entries) if (row.sessionId === sessionId) without(row.id);
      return resume(query, request);
    },
    controlState: () => world.control,
    controlSetMode: (_query, request) => change({ mode: routes.controlSetMode.body.parse(request.body).mode }),
    controlPause: () => change({ mode: 'paused', pausedReason: 'human', grants: [], controlled: [] }),
    controlResume: () => change({ mode: 'on', pausedReason: null }),
    controlRevokeGrant: (_query, request) => {
      const id = request.params['id'] ?? '';
      change({ grants: world.control.grants.filter((grant) => grant.id !== id) });
      return { id };
    },
    controlTakeOver: (_query, request) => {
      const name = request.params['name'] ?? '';
      change({ takenOver: [name], controlled: world.control.controlled.filter((row) => row.name !== name) });
      return { name, grants: 1 };
    },
    controlAudit: () => ({
      lines: [1, 2, 3].map((seq) => ({
        v: 1,
        seq,
        t: iso(-60 * (4 - seq)),
        grant: makeGrant(1).id,
        label: LONG_LABEL,
        subject: null,
        verb: 'prompt',
        session: FIXTURE_TERMINALS.session,
        outcome: seq === 2 ? 'spawn_launch_unsafe' : 'ok',
        bytes: 120,
        fp: '0123456789ab',
        count: 1,
        prev: null,
      })),
      total: 3,
    }),
    controlCreateGrant: () => ({ grant: makeGrant(3, { label: 'audit-grant' }), bearer: FIXTURE_BEARER }),
    terminalRestorable: () => world.restorable,
    terminalRestorableForget: (_query, request) => {
      const { ids } = routes.terminalRestorableForget.body.parse(request.body);
      for (const id of ids) without(id);
      return { forgotten: ids.length };
    },
  } satisfies FixtureApi['fake']['handlers']);
  return world;
}

// ---- opening the surfaces --------------------------------------------------------------------------------------------------------

const workspace = (): ContractPage => viewPage('workspace');

/** The Workspace with the terminal of the delegated session open. */
function terminalPage(): ContractPage {
  const base = workspace();
  return {
    ...base,
    id: 'stage-b-terminal',
    kind: 'view',
    view: {
      id: 'stage-b-terminal',
      path: '/',
      mode: 'fixture',
      terminal: 'ok',
      query: `session=${FIXTURE_TERMINALS.session}`,
      wait: '.workspace-pane[data-pane="terminal"] [data-terminal][data-cols][data-rows]',
    },
  };
}

interface Opened {
  readonly page: Page;
  readonly world: World;
  readonly locale: Locale;
}

/** A page over the arranged server, drawn with the chip of agent control. */
async function open(
  browser: Browser,
  qa: QaInstance,
  spec: ContractPage,
  options: { viewport: Viewport; theme: Theme; locale: Locale; forcedColors?: boolean },
  run: (opened: Opened) => Promise<void>,
): Promise<void> {
  const context = await openContext(browser, options);
  try {
    const { page, fixture } = await openPage(context, qa, spec, options.locale);
    if (fixture === null) throw new Error('the audit needs the fake server');
    const world = arrange(fixture);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('button.control-chip[data-mode="on"]').waitFor(APPEAR);
    await run({ page, world, locale: options.locale });
  } finally {
    await context.close();
  }
}

/** The project list with the restore banner, the ghost rows and the tagged and noted session. */
async function showList({ page }: Opened): Promise<void> {
  if ((page.viewportSize()?.width ?? 0) < LIST_OVERLAY_BELOW_PX) {
    await page
      .locator('.workspace-pane [aria-controls="project-list"], .workspace-pane .state__actions .btn-quiet')
      .first()
      .click();
    await page.locator('.workspace-sidebar[data-open="true"]').waitFor(APPEAR);
  }
  await page.locator('section.workspace-restore').waitFor(APPEAR);
  await page.locator('li.workspace-ghost').first().waitFor(APPEAR);
  await page.locator('.workspace-session [data-note]').first().waitFor(APPEAR);
}

async function showStrip({ page }: Opened): Promise<void> {
  await page.locator('section.workspace-control').waitFor(APPEAR);
}

const drawerOf = (page: Page): Locator => page.locator('.control-drawer > dialog');

async function showDrawer({ page, locale }: Opened): Promise<void> {
  await page.locator('button.control-chip').click();
  const drawer = drawerOf(page);
  await drawer.waitFor(APPEAR);
  await drawer.getByRole('button', { name: msg('control.activity', undefined, locale), exact: true }).click();
  await drawer.getByText('spawn_launch_unsafe').first().waitFor(APPEAR);
}

async function showPaused({ page, locale }: Opened): Promise<void> {
  await page.locator('button.control-chip').click();
  const drawer = drawerOf(page);
  await drawer.getByRole('button', { name: msg('control.pause', undefined, locale), exact: true }).click();
  await drawer.locator('.control-paused').waitFor(APPEAR);
}

const createDialog = (page: Page): Locator => page.locator('dialog[open]:has(fieldset.control-choices)');

async function showCreate({ page, locale }: Opened): Promise<void> {
  await page.locator('button.control-chip').click();
  await drawerOf(page)
    .getByRole('button', { name: msg('control.create', undefined, locale), exact: true })
    .click();
  await createDialog(page).locator('fieldset.control-choices input').first().waitFor(APPEAR);
}

async function showSecret(opened: Opened): Promise<void> {
  const { page, locale } = opened;
  await showCreate(opened);
  const dialog = createDialog(page);
  await dialog.getByRole('textbox', { name: msg('control.create.label', undefined, locale) }).fill('audit-grant');
  await dialog.getByRole('button', { name: msg('control.create.confirm', undefined, locale), exact: true }).click();
  await page.locator('.control-secret').waitFor(APPEAR);
}

interface Surface {
  readonly id: string;
  readonly spec: () => ContractPage;
  readonly root: string;
  readonly show: (opened: Opened) => Promise<void>;
}

const SURFACES: readonly Surface[] = [
  { id: 'restore-and-rows', spec: workspace, root: '.workspace-sidebar', show: showList },
  { id: 'control-strip', spec: terminalPage, root: 'section.workspace-control', show: showStrip },
  { id: 'control-drawer', spec: workspace, root: '.control-drawer > dialog', show: showDrawer },
  { id: 'control-paused', spec: workspace, root: '.control-drawer > dialog', show: showPaused },
  { id: 'control-create', spec: workspace, root: 'dialog[open]:has(fieldset.control-choices)', show: showCreate },
  { id: 'control-secret', spec: workspace, root: 'dialog[open]:has(.control-secret)', show: showSecret },
];

/** Elements of a surface that stick out of it or out of the window, and boxes inside it that scroll sideways. */
function sidewaysScript(root: string): string {
  return `(() => {
    const root = document.querySelector(${JSON.stringify(root)});
    if (!root) return ['the surface is not drawn'];
    const frame = root.getBoundingClientRect();
    const named = (el) => el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(' ').join('.') : '');
    const found = [];
    if (frame.right > innerWidth + 1 || frame.left < -1) found.push(named(root) + ' is wider than the window');
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (el.closest('.sr-only') || el.closest('.xterm') || el instanceof SVGElement) continue;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const style = getComputedStyle(el);
      if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1) {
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

/** The chip of the header stands whole inside the window. */
const CHIP_OUTSIDE = `(() => {
  const box = document.querySelector('button.control-chip').getBoundingClientRect();
  return box.right > innerWidth + 1 || box.left < -1;
})()`;

// ---- TC-AUDUX-20: the matrix ------------------------------------------------------------------------------------------------------

for (const viewport of AUDIT_VIEWPORTS) {
  for (const theme of CONTRACT_THEMES) {
    for (const locale of CONTRACT_LOCALES) {
      const column = `${String(viewport.width)}x${String(viewport.height)} ${theme} ${locale}`;
      test(`TC-AUDUX-20 ${column}: no sideways scroll, contrast, text size and axe on every surface`, async ({
        browser,
        qa,
      }) => {
        test.setTimeout(columnTimeoutMs(SURFACES.length * 2));
        const dir = shotsDir();
        const records: object[] = [];
        const problems: string[] = [];
        for (const surface of SURFACES) {
          await open(browser, qa, surface.spec(), { viewport, theme, locale }, async (opened) => {
            const { page } = opened;
            await surface.show(opened);
            await scrubPaths(page, [qa.root, qa.root.split(sep).join('/')]);
            await page.evaluate(TWO_FRAMES);
            const facts = await measure(page);
            const sideways = await page.evaluate<string[]>(sidewaysScript(surface.root));
            const chipOutside = await page.evaluate<boolean>(CHIP_OUTSIDE);
            const file = `audit_b__${surface.id}__${column.replaceAll(' ', '__')}.png`;
            await page.screenshot({ path: join(dir, file), animations: 'disabled', caret: 'hide' });
            const axe = await runAxe(page, { locale, theme });
            records.push({ surface: surface.id, file, facts, sideways, chipOutside, axe });
            const say = (text: string): void => {
              problems.push(`${surface.id}: ${text}`);
            };
            if (facts.pageOverflowX !== 0) say(`the page scrolls sideways by ${String(facts.pageOverflowX)} px`);
            if (facts.lowContrastTexts !== 0) {
              say(`low contrast: ${String(facts.worstContrast)} at ${String(facts.worstContrastNode)}`);
            }
            if (facts.tinyText !== 0) say(`${String(facts.tinyText)} text(s) below 11 px`);
            if (facts.nonMonoText !== 0) say(`${String(facts.nonMonoText)} text(s) outside the monospace stack`);
            if (chipOutside) say('the chip of the header is outside the window');
            for (const found of sideways) say(found);
            for (const violation of axe) say(`axe ${JSON.stringify(violation)}`);
          });
        }
        writeFileSync(join(dir, `audit-b-${column.replaceAll(' ', '-')}.json`), JSON.stringify(records, null, 1));
        expect(problems).toEqual([]);
      });
    }
  }
}

// ---- the keyboard -------------------------------------------------------------------------------------------------------------------

/** What has the focus: `body` when it was lost to the document. */
const focused = (page: Page): Promise<string> =>
  page.evaluate<string>(`(() => {
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) return 'body';
    const words = (active.getAttribute('aria-label') || active.textContent || '').trim().slice(0, 60);
    return active.tagName.toLowerCase() + ' ' + words;
  })()`);

/** The focus is somewhere inside `scope`, on a thing a person can see. */
async function focusStaysIn(page: Page, scope: string, after: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate<boolean>(
          `!!document.activeElement && document.activeElement !== document.body && !!document.activeElement.closest(${JSON.stringify(scope)})`,
        ),
      { message: `the focus after ${after} stays in ${scope}` },
    )
    .toBe(true);
}

const desktop = { viewport: DESKTOP, theme: 'dark', locale: 'en' } as const;

/** Focuses a button and presses it with the keyboard. */
async function press(button: Locator): Promise<void> {
  await button.focus();
  await button.press('Enter');
}

test('TC-AUDUX-21 the chip opens the drawer, Tab stays inside it, and Escape gives the focus back to the chip', async ({
  browser,
  qa,
}) => {
  await open(browser, qa, workspace(), desktop, async ({ page }) => {
    const chip = page.locator('button.control-chip');
    await press(chip);
    await drawerOf(page).waitFor(APPEAR);
    for (let step = 0; step < 14; step += 1) {
      await page.keyboard.press('Tab');
      // past its last control a modal dialog hands Tab to the browser (the page then says `body`), never to the page behind
      const behind = await page.evaluate<boolean>(
        "document.activeElement !== document.body && !document.activeElement.closest('.control-drawer')",
      );
      expect(behind, `Tab ${String(step + 1)} left the drawer`).toBe(false);
    }
    await page.keyboard.press('Escape');
    await expect(drawerOf(page)).toHaveCount(0);
    await expect(chip).toBeFocused();
  });
});

test('TC-AUDUX-22 Revoke, Pause, Resume and the switch keep the focus in the drawer', async ({ browser, qa }) => {
  await open(browser, qa, workspace(), desktop, async ({ page }) => {
    await page.locator('button.control-chip').click();
    const drawer = drawerOf(page);
    await press(drawer.getByRole('button', { name: msg('control.grants.revoke.name', { label: LONG_LABEL }) }));
    await expect(drawer.getByText(LONG_LABEL)).toHaveCount(0);
    await focusStaysIn(page, '.control-drawer', 'Revoke');
    await press(drawer.getByRole('button', { name: msg('control.grants.revoke.name', { label: 'release-check' }) }));
    await drawer.getByText(msg('control.grants.empty')).waitFor(APPEAR);
    await focusStaysIn(page, '.control-drawer', 'the last Revoke');
    await press(drawer.getByRole('button', { name: msg('control.pause'), exact: true }));
    await drawer.locator('.control-paused').waitFor(APPEAR);
    await focusStaysIn(page, '.control-drawer', 'Pause');
    await press(drawer.getByRole('button', { name: msg('control.resume'), exact: true }));
    await expect(drawer.locator('.control-paused')).toHaveCount(0);
    await focusStaysIn(page, '.control-drawer', 'Resume');
    const allow = drawer.getByRole('checkbox', { name: msg('control.switch') });
    await allow.focus();
    await allow.press('Space');
    await expect(allow).not.toBeChecked();
    await focusStaysIn(page, '.control-drawer', 'the switch');
    const words = await focused(page);
    expect(words).not.toBe('body');
  });
});

test('TC-AUDUX-23 the grant dialog starts on the name, keeps the focus at the secret and gives it back', async ({
  browser,
  qa,
}) => {
  await open(browser, qa, workspace(), desktop, async (opened) => {
    const { page } = opened;
    await page.locator('button.control-chip').click();
    const create = drawerOf(page).getByRole('button', { name: msg('control.create'), exact: true });
    await press(create);
    const dialog = createDialog(page);
    const name = dialog.getByRole('textbox', { name: msg('control.create.label') });
    await expect(name).toBeFocused();
    await page.keyboard.type('audit-grant');
    await press(dialog.getByRole('button', { name: msg('control.create.confirm'), exact: true }));
    await page.locator('.control-secret').waitFor(APPEAR);
    await focusStaysIn(page, 'dialog[open]:has(.control-secret)', 'Create');
    await page.keyboard.press('Escape');
    await expect(page.locator('.control-secret')).toHaveCount(0);
    // one Escape closes one dialog: the drawer stays, and the focus is on what opened the dialog
    await expect(drawerOf(page)).toHaveCount(1);
    await expect(create).toBeFocused();
  });
});

test('TC-AUDUX-24 Pause and Take over on the strip do not drop the focus to the document', async ({ browser, qa }) => {
  await open(browser, qa, terminalPage(), desktop, async ({ page }) => {
    const strip = page.locator('section.workspace-control');
    await press(strip.getByRole('button', { name: msg('control.pause'), exact: true }));
    await expect(page.locator('button.control-chip')).toHaveAttribute('data-mode', 'paused');
    await expect.poll(() => focused(page)).not.toBe('body');
  });
  await open(browser, qa, terminalPage(), desktop, async ({ page }) => {
    const strip = page.locator('section.workspace-control');
    const takeOver = msg('control.strip.takeOver.name', { name: FIXTURE_TERMINALS.session });
    await press(strip.getByRole('button', { name: takeOver }));
    await strip.getByText(msg('control.strip.takenOver')).waitFor(APPEAR);
    await expect.poll(() => focused(page)).not.toBe('body');
  });
});

for (const viewport of [DESKTOP, NARROW]) {
  test(`TC-AUDUX-25 ${String(viewport.width)} px: Forget keeps the focus in the project list`, async ({
    browser,
    qa,
  }) => {
    await open(browser, qa, workspace(), { viewport, theme: 'dark', locale: 'en' }, async (opened) => {
      const { page } = opened;
      await showList(opened);
      const forget = page.locator('li.workspace-ghost button[data-nav-id^="forget:"]');
      const before = await forget.count();
      await press(forget.first());
      await expect(forget).toHaveCount(before - 1);
      await focusStaysIn(page, '.workspace-sidebar', 'Forget');
    });
  });
}

test('TC-AUDUX-28 Restore, Restore all and Dismiss never drop the focus to the document', async ({ browser, qa }) => {
  const restoreAll = msg('workspace.restore.all');
  const banner = 'section.workspace-restore';
  await open(browser, qa, workspace(), desktop, async (opened) => {
    const { page } = opened;
    await showList(opened);
    await press(page.locator(banner).getByRole('button', { name: msg('workspace.restore.dismiss'), exact: true }));
    await expect(page.locator(banner)).toHaveCount(0);
    await expect.poll(() => focused(page)).not.toBe('body');
  });
  await open(browser, qa, workspace(), desktop, async (opened) => {
    const { page } = opened;
    await showList(opened);
    const restore = page.locator('li.workspace-ghost button[data-nav-id^="restore:"]:not([aria-disabled])');
    await press(restore.first());
    await page.locator('.workspace-pane[data-pane="terminal"]').waitFor(APPEAR);
    await expect.poll(() => focused(page)).not.toBe('body');
  });
  await open(browser, qa, workspace(), desktop, async (opened) => {
    const { page } = opened;
    await showList(opened);
    await press(page.locator(banner).getByRole('button', { name: restoreAll, exact: true }));
    // the two restorable sessions start; the three that cannot stay offered
    await expect(page.locator('li.workspace-ghost')).toHaveCount(3);
    await expect.poll(() => focused(page)).not.toBe('body');
  });
});

test('TC-AUDUX-26 the tag and the note of a row are in the name of its link', async ({ browser, qa }) => {
  await open(browser, qa, workspace(), desktop, async (opened) => {
    const { page } = opened;
    await showList(opened);
    const row = page.locator(`.workspace-session__link[data-nav-id="session:${FIXTURE_TERMINALS.session}"]`);
    await expect(row).toHaveAccessibleName(new RegExp(msg('control.row.delegated')));
    await expect(row).toHaveAccessibleName(new RegExp(msg('control.row.note')));
    await expect(row).toContainText(LONG_NOTE);
  });
});

test('TC-AUDUX-27 forced colours: every control of the surfaces draws an outline when it is focused', async ({
  browser,
  qa,
}) => {
  const options = { viewport: DESKTOP, theme: 'light', locale: 'en', forcedColors: true } as const;
  const problems: string[] = [];
  for (const surface of SURFACES) {
    await open(browser, qa, surface.spec(), options, async (opened) => {
      const { page } = opened;
      await surface.show(opened);
      const controls = page.locator(`${surface.root} :is(button, input, select, a[href]):visible:not(:disabled)`);
      for (let index = 0; index < (await controls.count()); index += 1) {
        const control = controls.nth(index);
        await control.focus();
        const outline = String(await control.evaluate('(element) => getComputedStyle(element).outlineStyle'));
        if (outline === 'none') problems.push(`${surface.id}: control ${String(index)} draws no focus outline`);
      }
    });
  }
  expect(problems).toEqual([]);
});
