// AUD-50 to AUD-55 (CAW-132): what a session goes through while its layout changes, in the built app in Chrome, on a real
// instance with the fake claude behind a real pseudo console. After a move, a tab switch, a resize, hide and show, a layout
// switch, a reload, a closed and reopened browser tab, leaving the Workspace page and coming back, the narrow window and the
// apply and undo of a proposal, the same program answers, each page holds one socket per visible terminal, the terminal keeps
// 80 columns, at most one resize is sent and it is the size the terminal ends with, and the render report of the page is `ok`.
// A panel that crashes, up to the breaker, leaves the terminal mounted. The engine and server layers are proved without a
// browser (docs/design/layout-lifecycle-audit.md). StrictMode mounts twice only in a development build, which these tests do
// not run; the component tests of the host hold that case.
import { BUILTIN_PANELS, DEFAULT_LAYOUT, localize, type LayoutDocument, type LayoutOp } from '@mcs/shared/layout';
import type { Page } from '@playwright/test';

import { formatMessage } from '../../../src/i18n/format-message.ts';
import { enMessages } from '../../../src/i18n/messages/en.ts';
import type { Locale } from '../../../src/i18n/types.ts';
import { messages } from '../../../src/layout-host/i18n.ts';
import {
  expectLive,
  fittedSize,
  focusTerminal,
  openSession,
  pageOverflows,
  screenRows,
  signIn,
  terminalHost,
  terminalSize,
  typeLine,
  waitForRow,
  workspace,
} from '../dom.ts';
import { expect, test, type TerminalApp, type Watch } from '../fixture.ts';
import { endAllSessions } from '../workspace-helpers.ts';
import {
  appliedLayout,
  applyLayout,
  breakPanel,
  drawnPanels,
  enableCustomization,
  firstColumnPx,
  proposeAsAgent,
  reportVerdict,
  switchTo,
  switchToDocument,
  watchReports,
  watchTerminalTraffic,
  type TerminalTraffic,
} from './layout-helpers.ts';

test.use({ appPurpose: 'e2e-layout-lifecycle' });

const WIDE = { width: 1440, height: 900 };
const SMALLER = { width: 1280, height: 800 };
/** One pixel below the narrow query of the host. */
const NARROW = { width: 899, height: 900 };

const HEALTH = { op: 'add', use: 'caw.health', id: 'health' } as const;
const DROP: LayoutOp = { op: 'remove', panel: 'health' };
const MOVE_LEFT: LayoutOp = { op: 'move', panel: 'terminal', side: 'left' };
const MOVE_RIGHT: LayoutOp = { op: 'move', panel: 'terminal', side: 'right' };

/** The terminal on the left of the list, as another layout of the person. */
const MIRRORED: LayoutDocument = {
  ...DEFAULT_LAYOUT,
  id: 'mirrored',
  title: { en: 'Terminal first' },
  root: {
    type: 'split',
    dir: 'row',
    children: [
      { size: { weight: 1 }, node: { type: 'panel', id: 'terminal' } },
      { size: { px: 320 }, min: { px: 240 }, node: { type: 'panel', id: 'projects' } },
    ],
  },
};

function panelName(id: string, locale: Locale = 'en'): string {
  const definition = BUILTIN_PANELS.find((panel) => panel.id === id);
  if (definition === undefined) throw new Error(`no built-in panel ${id}`);
  return localize(definition.name, locale);
}

/** A page that shows the session, with what it sends. */
interface View {
  readonly app: TerminalApp;
  readonly page: Page;
  readonly session: string;
  readonly locale: Locale;
  readonly traffic: TerminalTraffic;
  readonly reports: ReturnType<typeof watchReports>;
  /** The line the program answered to `/pid` first. */
  pid: string;
  /** The pages that hold a socket of the session, this one included. */
  viewers: number;
}

let asked = 0;

/** Asks the fake claude for its process ids and answers the line it wrote after a line of this test alone. */
async function askPid(page: Page): Promise<string> {
  asked += 1;
  const mark = `mark-${String(asked)}`;
  await focusTerminal(page);
  await typeLine(page, mark);
  await waitForRow(page, `ECHO:${mark}`);
  await typeLine(page, '/pid');
  let answer = '';
  await expect
    .poll(
      async () => {
        const rows = await screenRows(page);
        const at = rows.lastIndexOf(`ECHO:${mark}`);
        answer = at < 0 ? '' : (rows.slice(at + 1).find((row) => row.startsWith('PID:')) ?? '');
        return answer;
      },
      { message: 'the answer of /pid' },
    )
    .not.toBe('');
  return answer;
}

/** What the server says of the terminal of the session: its size and how many sockets watch it. */
async function serverSession(app: TerminalApp, name: string): Promise<{ cols: number; rows: number; viewers: number }> {
  const reply = await app.instance.api(await app.instance.cookie()).get('/api/v3/terminal/state');
  const { sessions } = reply.json as { sessions: { name: string; cols: number; rows: number; viewers: number }[] };
  const found = sessions.find((session) => session.name === name);
  if (found === undefined) throw new Error('the server does not list the session');
  return { cols: found.cols, rows: found.rows, viewers: found.viewers };
}

const viewersOf = async (view: View): Promise<number> => (await serverSession(view.app, view.session)).viewers;

/** A new page on the session, in a new browser profile. */
async function openView(
  app: TerminalApp,
  watch: Watch,
  session: string,
  { locale = 'en', viewers = 1 }: { locale?: Locale; viewers?: number } = {},
): Promise<View> {
  const page = await watch.page({ prefs: { locale } });
  const traffic = watchTerminalTraffic(page);
  const reports = watchReports(page);
  await signIn(page, await app.instance.accessUrl(), locale);
  await openSession(page, app.origin, session, locale);
  return { app, page, session, locale, traffic, reports, pid: '', viewers };
}

/** The last report of the page says that its terminal is mounted on one socket, and the server judges the report `ok`. */
async function expectReportOk({ app, reports }: View, when: string): Promise<void> {
  await expect
    .poll(
      () =>
        reports()
          .at(-1)
          ?.panels.find((panel) => panel.use === 'caw.terminal'),
      {
        message: `the terminal in the report, ${when}`,
      },
    )
    .toMatchObject({ status: 'mounted', attached: 1 });
  await expect
    .poll(() => reportVerdict(app, reports().at(-1)?.clientId ?? ''), {
      message: `the verdict on the render report, ${when}`,
    })
    .toBe('ok');
}

/**
 * The terminal of the page after a gesture that began when `sent` resize frames had been sent: connected, at least 80 columns,
 * one socket, at most one frame and that of the size it has (on the server too), the same program, and the report `ok`.
 */
async function expectSettled(view: View, sent: number, when: string): Promise<void> {
  const { app, page, session, locale, traffic, viewers } = view;
  await expectLive(page, session, locale);
  const size = await fittedSize(page);
  expect(size.cols, `columns, ${when}`).toBeGreaterThanOrEqual(80);
  await expect
    .poll(() => serverSession(app, session), { message: `the terminal on the server, ${when}` })
    .toEqual({ cols: size.cols, rows: size.rows, viewers });
  expect(traffic.open(), `terminal sockets, ${when}`).toBe(1);
  const frames = traffic.resizes().slice(sent);
  expect(frames.length, `resize frames, ${when}`).toBeLessThanOrEqual(1);
  for (const frame of frames) expect(frame, `the resize frame, ${when}`).toEqual(size);
  await expectReportOk(view, when);
  expect(await askPid(page), `the program, ${when}`).toBe(view.pid);
}

/** A gesture and the terminal after it. */
async function step(view: View, when: string, gesture: () => Promise<unknown>): Promise<void> {
  const sent = view.traffic.resizes().length;
  await gesture();
  await expectSettled(view, sent, when);
}

/** Has the page draw the applied layout now: it asks as on a return to the tab, and reports what it drew. */
async function drawApplied({ app, page, reports }: View): Promise<void> {
  const { hash } = await appliedLayout(app);
  await expect
    .poll(async () => {
      await page.evaluate('window.dispatchEvent(new Event("visibilitychange"))');
      return reports().at(-1)?.layoutHash;
    })
    .toBe(hash);
}

async function change(view: View, ops: readonly LayoutOp[]): Promise<void> {
  await applyLayout(view.app, ops);
  await drawApplied(view);
}

/** No socket of the page and none on the server: the terminal is not on screen. */
async function expectDetached(view: View, when: string): Promise<void> {
  await expect.poll(() => view.traffic.open(), { message: `sockets of the page, ${when}` }).toBe(0);
  await expect.poll(() => viewersOf(view), { message: `viewers on the server, ${when}` }).toBe(view.viewers - 1);
}

async function start(app: TerminalApp, watch: Watch, locale: Locale = 'en'): Promise<View> {
  const session = (await app.instance.createSession(app.world.folders.alpha)).name;
  const view = await openView(app, watch, session, { locale });
  view.pid = await askPid(view.page);
  await expectSettled(view, view.traffic.resizes().length, 'the first load');
  return view;
}

test.beforeEach(async ({ app }) => {
  await endAllSessions(app);
  await enableCustomization(app);
  await switchTo(app, 'default');
  const api = app.instance.api(await app.instance.cookie());
  expect((await api.post('/api/v3/layout/reset', { id: 'default' })).status, 'the built-in layout').toBe(200);
});

test('AUD-50 a move, a tab switch, a resize, hide and show and a layout switch keep the program and one socket', async ({
  app,
  watch,
}) => {
  test.setTimeout(420_000);
  const view = await start(app, watch);
  const { page } = view;

  // the sizes first: a move gives both columns a weight, and half of a 1280 px window is narrower than 80 columns
  await step(view, 'a smaller window', () => page.setViewportSize(SMALLER));
  await step(view, 'the window back', () => page.setViewportSize(WIDE));
  const column = await firstColumnPx(app);
  await step(view, 'a separator moved', async () => {
    await page.locator('.lhost-separator').focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => firstColumnPx(app)).toBeGreaterThan(column);
    await drawApplied(view);
  });
  await step(view, 'moved to the left', () => change(view, [MOVE_LEFT]));
  await step(view, 'moved back', () => change(view, [MOVE_RIGHT]));

  // a panel added into the tab of the terminal hides it, and its tab brings it back
  await change(view, [{ ...HEALTH, into: 'terminal' }]);
  await expectDetached(view, 'behind a new tab');
  await step(view, 'its tab', () => page.getByRole('tab', { name: panelName('terminal') }).click());
  await page.getByRole('tab', { name: panelName('health') }).click();
  await expectDetached(view, 'another tab');
  await step(view, 'its tab again', () => page.getByRole('tab', { name: panelName('terminal') }).click());
  await step(view, 'the tab group gone', () => change(view, [DROP]));

  await change(view, [{ op: 'hide', panel: 'terminal' }]);
  await expect(terminalHost(page)).toHaveCount(0);
  await expectDetached(view, 'hidden');
  await step(view, 'shown again', () =>
    change(view, [{ op: 'show', panel: 'terminal', beside: 'projects', side: 'right' }]),
  );

  await step(view, 'another layout', async () => {
    await switchToDocument(app, MIRRORED);
    await drawApplied(view);
    await expect.poll(() => drawnPanels(page)).toEqual(['terminal', 'projects']);
  });
  await step(view, 'the built-in layout again', async () => {
    await switchTo(app, 'default');
    await drawApplied(view);
    await expect.poll(() => drawnPanels(page)).toEqual(['projects', 'terminal']);
  });
});

test('AUD-51 a reload, a closed and reopened browser tab and leaving the Workspace page keep the program', async ({
  app,
  watch,
}) => {
  test.setTimeout(300_000);
  const view = await start(app, watch);
  const { page, session } = view;

  // the sockets of a document that is left close without an event: each new document is watched on its own
  const reloaded: View = { ...view, traffic: watchTerminalTraffic(page), reports: watchReports(page) };
  await step(reloaded, 'reloaded', () => page.reload());

  const next = await watch.sibling(page);
  await page.close();
  await expect.poll(() => viewersOf(view), { message: 'viewers after the tab closed' }).toBe(0);
  const reopened: View = { ...view, page: next, traffic: watchTerminalTraffic(next), reports: watchReports(next) };
  await step(reopened, 'the tab reopened', () => openSession(next, app.origin, session));

  const nav = next.getByRole('navigation', { name: formatMessage(enMessages['nav.label'], undefined, 'en') });
  await nav.locator('a[href="/overview"]').click();
  await expect(terminalHost(next)).toHaveCount(0);
  await expectDetached(reopened, 'on the Overview page');
  await step(reopened, 'back on the Workspace page', () => nav.locator('a[href="/"]').click());
});

test('AUD-52 a panel that crashes, up to the breaker, leaves the terminal mounted', async ({ app, watch }) => {
  await applyLayout(app, [{ ...HEALTH, beside: 'terminal', side: 'bottom' }]);
  const session = (await app.instance.createSession(app.world.folders.alpha)).name;
  const page = await watch.page();
  const message = 'FIXTURE panel crash';
  await breakPanel(page, 'health', message);
  watch.allowConsoleError(new RegExp(message));
  const traffic = watchTerminalTraffic(page);
  const reports = watchReports(page);
  await signIn(page, await app.instance.accessUrl());
  await openSession(page, app.origin, session);
  const view: View = { app, page, session, locale: 'en', traffic, reports, pid: '', viewers: 1 };
  view.pid = await askPid(page);
  const sockets = traffic.opened();
  const frames = traffic.resizes().length;

  const health = page.locator('[data-instance="health"]');
  const retry = health.getByRole('button', { name: messages.en['crash.retry'], exact: true });
  const reported = () =>
    reports()
      .at(-1)
      ?.panels.find((panel) => panel.id === 'health');
  const untouched = async (when: string): Promise<void> => {
    await expectLive(page, session);
    expect(traffic.open(), `terminal sockets, ${when}`).toBe(1);
    expect(traffic.opened(), `terminal sockets opened, ${when}`).toBe(sockets);
    expect(traffic.resizes().length, `resize frames, ${when}`).toBe(frames);
    expect(await askPid(page), `the program, ${when}`).toBe(view.pid);
    await expect
      .poll(() =>
        reports()
          .at(-1)
          ?.panels.find((panel) => panel.id === 'terminal'),
      )
      .toMatchObject({ status: 'mounted', attached: 1 });
  };

  await expect(health).toContainText(messages.en['crash.title']);
  await expect.poll(reported).toMatchObject({ status: 'error', error: { code: 'panel_crashed', count: 1 } });
  await expect.poll(() => reportVerdict(app, reports().at(-1)?.clientId ?? '')).toBe('degraded');
  await untouched('after a crash');

  await retry.click();
  await expect.poll(reported).toMatchObject({ error: { code: 'panel_crashed', count: 2 } });
  await retry.click();
  await expect(health).toContainText(messages.en['crash.off']);
  await expect(retry).toHaveCount(0);
  await expect.poll(reported).toMatchObject({ status: 'suspended', error: { code: 'panel_crash_loop', count: 3 } });
  await untouched('with the breaker off');

  await step(view, 'the broken panel removed', () => change(view, [DROP]));
});

test('AUD-53 a window of 899 px is one tab group and keeps the program, and so does the way back', async ({
  app,
  watch,
}) => {
  test.setTimeout(300_000);
  await applyLayout(app, [{ ...HEALTH, beside: 'terminal', side: 'bottom' }]);
  const view = await start(app, watch);
  const { page } = view;
  const separators = page.locator('.lhost-separator');
  await expect(separators).toHaveCount(2);

  await step(view, 'narrow', () => page.setViewportSize(NARROW));
  await expect(separators).toHaveCount(0);
  await expect(page.getByRole('tab')).toHaveText([panelName('terminal'), panelName('health')]);
  expect(await pageOverflows(page)).toBe(false);

  await page.getByRole('tab', { name: panelName('health') }).click();
  await expectDetached(view, 'another tab of the narrow window');
  await step(view, 'the terminal tab of the narrow window', () =>
    page.getByRole('tab', { name: panelName('terminal') }).click(),
  );

  await step(view, 'wide again', () => page.setViewportSize(WIDE));
  await expect(separators).toHaveCount(2);
});

for (const [locale, pid] of [
  ['en', 'p-a0d00001'],
  ['vi', 'p-a0d00002'],
] as const) {
  test(`AUD-54 a proposal previewed, applied and undone keeps the program (${locale})`, async ({ app, watch }) => {
    test.setTimeout(300_000);
    const say = (key: keyof (typeof messages)['en']): string => formatMessage(messages[locale][key], undefined, locale);
    const view = await start(app, watch, locale);
    const { page, traffic } = view;
    const bar = page.getByRole('region', { name: say('proposal.region') });
    const banner = page.getByRole('region', { name: say('preview.region') });
    const notice = page.getByRole('status', { name: say('undo.region') });

    await proposeAsAgent(app, pid, [MOVE_LEFT], 'FIXTURE put the terminal on the left');
    await expect(bar).toBeVisible();
    await expectSettled(view, traffic.resizes().length, 'with the proposal bar');

    const sent = traffic.resizes().length;
    await bar.getByRole('button', { name: say('proposal.preview'), exact: true }).click();
    await expect(banner).toContainText(say('preview.body'));
    await expectDetached(view, 'in a preview');
    expect(traffic.resizes().length, 'resize frames of a preview').toBe(sent);
    await step(view, 'the preview left', () =>
      banner.getByRole('button', { name: say('preview.exit'), exact: true }).click(),
    );

    await step(view, 'applied', async () => {
      await bar.getByRole('button', { name: say('proposal.apply'), exact: true }).click();
      await expect.poll(() => drawnPanels(page)).toEqual(['terminal', 'projects']);
      await expect(notice).toBeVisible();
    });
    await step(view, 'undone', async () => {
      await notice.getByRole('button', { name: say('undo.button'), exact: true }).click();
      await expect.poll(() => drawnPanels(page)).toEqual(['projects', 'terminal']);
      await expect(notice).toBeHidden();
    });
  });
}

test('AUD-55 a second browser follows each layout with one socket of its own', async ({ app, watch }) => {
  test.setTimeout(300_000);
  const view = await start(app, watch);
  const other = await openView(app, watch, view.session, { viewers: 2 });
  other.pid = view.pid;
  view.viewers = 2;

  const both = async (when: string, gesture: () => Promise<unknown>): Promise<void> => {
    const sent = view.traffic.resizes().length;
    const otherSent = other.traffic.resizes().length;
    await gesture();
    await drawApplied(view);
    await drawApplied(other);
    await expectSettled(view, sent, `${when}, the first browser`);
    await expectSettled(other, otherSent, `${when}, the second browser`);
    expect(await terminalSize(other.page)).toEqual(await terminalSize(view.page));
  };

  await both('moved', () => applyLayout(app, [MOVE_LEFT]));
  expect(await drawnPanels(other.page)).toEqual(['terminal', 'projects']);
  await both('moved back', () => applyLayout(app, [MOVE_RIGHT]));
  await both('another layout', () => switchToDocument(app, MIRRORED));
  await expect.poll(() => drawnPanels(other.page)).toEqual(['terminal', 'projects']);
  await expect(workspace(other.page).region(view.session)).toBeVisible();
});
