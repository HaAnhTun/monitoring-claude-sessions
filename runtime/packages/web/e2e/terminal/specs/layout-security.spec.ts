// The browser probes of the layout security audit (CAW-130), in the built app in Chrome on a real instance with the fake claude
// behind a real pseudo console: every panel of the catalogue under the page policy, words of an agent drawn as characters, hidden
// characters from a file or from an answer, a hostile `?preview=` and every panel crashing at once. Each `AUD-nn` is a row of
// docs/design/layout-security-audit.md. All words are invented.
import { rmSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_LAYOUT,
  formatLayout,
  UNSAFE_TEXT,
  type LayoutDocument,
  type LayoutGetResponse,
  type LayoutOp,
} from '@mcs/shared/layout';
import type { Locator, Page } from '@playwright/test';

import { formatMessage } from '../../../src/i18n/format-message.ts';
import type { Locale } from '../../../src/i18n/types.ts';
import { messages } from '../../../src/layout-host/i18n.ts';
import { runAxe } from '../../support/axe.ts';
import {
  expectLive,
  focusTerminal,
  openLoginLink,
  openSession,
  pageOverflows,
  screenRows,
  signIn,
  terminalHost,
  typeLine,
  waitForRow,
  workspace,
} from '../dom.ts';
import { expect, test, type TerminalApp } from '../fixture.ts';
import { endAllSessions } from '../workspace-helpers.ts';
import {
  applyLayout,
  breakPanel,
  enableCustomization,
  panelChunks,
  proposeAsAgent,
  switchTo,
  switchToDocument,
  watchReports,
  watchTerminalTraffic,
} from './layout-helpers.ts';

test.use({ appPurpose: 'e2e-layout-security' });

// written as code points: the characters themselves would be invisible in this file
const OVERRIDE = String.fromCodePoint(0x202e);
const ISOLATE = String.fromCodePoint(0x2066);
const ZERO_WIDTH = String.fromCodePoint(0x200b);
const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);
const BELL = String.fromCodePoint(0x07);
const FILLER = String.fromCodePoint(0x3164);
/** A title of 80 characters at most that carries one of each kind of hidden character. */
const HIDDEN = `FIXTURE ${OVERRIDE}a${ISOLATE}b${ZERO_WIDTH}c${BYTE_ORDER_MARK}d${BELL}e${FILLER}f`;
/** Markup that would run or load something if any of it were read as HTML; short enough for a title. */
const MARKUP = '<img src=x onerror=alert(1)><script>alert(2)</script>';
const PANEL_CRASH = 'FIXTURE panel crash';

const say =
  (locale: Locale) =>
  (key: keyof (typeof messages)['en'], args?: Record<string, string | number>): string =>
    formatMessage(messages[locale][key], args, locale);

const panel = (page: Page, id: string): Locator => page.locator(`[data-instance="${id}"]`);

/** The folder of the store of an instance, where another program of the person writes. */
const storeOf = (app: TerminalApp): string => path.join(app.instance.paths.instanceDir, 'customize');

const apiOf = async (app: TerminalApp) => app.instance.api(await app.instance.cookie());

async function served(app: TerminalApp): Promise<LayoutGetResponse> {
  const reply = await (await apiOf(app)).get('/api/v3/layout');
  expect(reply.status, 'reading the layout').toBe(200);
  return reply.json as LayoutGetResponse;
}

async function proposalIds(app: TerminalApp): Promise<string[]> {
  const reply = await (await apiOf(app)).get('/api/v3/layout/proposals');
  return (reply.json as { proposals: { id: string }[] }).proposals.map((proposal) => proposal.id);
}

/** A data panel over the sessions, the smallest there is. */
const SESSIONS = {
  source: 'sessions',
  query: { limit: 5 },
  view: { kind: 'list', primary: { field: 'label', render: 'text' } },
} as const;

/** Every other panel type of the catalogue, as tabs under the terminal. */
const CATALOGUE: readonly LayoutOp[] = [
  { op: 'add', use: 'caw.health', id: 'health', beside: 'terminal', side: 'bottom' },
  { op: 'add', use: 'caw.errors', id: 'errors', into: 'health' },
  { op: 'add', use: 'caw.activity', id: 'activity', into: 'health' },
  { op: 'add', use: 'caw.monitor', id: 'monitor', into: 'health' },
  { op: 'add', use: 'caw.tasks', id: 'tasks', into: 'health' },
  { op: 'add', use: 'caw.tokens.usage', id: 'usage', into: 'health' },
  { op: 'add', use: 'caw.data', id: 'rows', into: 'health', config: SESSIONS },
];
/** The ids of {@link CATALOGUE} in the order of their tabs. */
const TAB_IDS = ['health', 'errors', 'activity', 'monitor', 'tasks', 'usage', 'rows'] as const;

/** The tab of the group under the terminal at `index` of {@link TAB_IDS}. */
const tabAt = (page: Page, index: number): Locator => page.getByRole('tab').nth(index);

/** Every text and name of the page that holds a character no person can see; line breaks and tabs are no such character. */
function hiddenCharacters(page: Page): Promise<string[]> {
  return page.evaluate<string[]>(`(() => {
    const unsafe = new RegExp(${JSON.stringify(UNSAFE_TEXT.source)}, 'u');
    const clean = (text) => text.replace(/[\\t\\n\\r]/g, '');
    const found = [];
    const note = (where, text) => {
      if (unsafe.test(clean(text))) found.push(where);
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      note('text of ' + node.parentElement.tagName.toLowerCase(), node.textContent ?? '');
    }
    for (const element of document.body.querySelectorAll('*')) {
      for (const name of ['aria-label', 'aria-description', 'title', 'alt', 'data-instance', 'value']) {
        const value = element.getAttribute(name);
        if (value !== null) note(name + ' of ' + element.tagName.toLowerCase(), value);
      }
    }
    note('the title of the document', document.title);
    return found;
  })()`);
}

/** Nothing the markup would have made: no element of its own, no handler, no script without a source, no script address. */
async function expectNoElementOfMarkup(page: Page, when: string): Promise<void> {
  await expect(
    page.locator('img[src="x"], [onerror], script:not([src]), a[href^="javascript:"], iframe'),
    when,
  ).toHaveCount(0);
}

let asked = 0;

/** Asks the fake claude for its process ids and answers the line it wrote after a line of this call alone. */
async function askPid(page: Page): Promise<string> {
  asked += 1;
  const mark = `mark-${String(asked)}`;
  await focusTerminal(page);
  await typeLine(page, mark);
  await waitForRow(page, `ECHO:${mark}`);
  await typeLine(page, '/pid');
  let answer = '';
  await expect
    .poll(async () => {
      const rows = await screenRows(page);
      const at = rows.lastIndexOf(`ECHO:${mark}`);
      answer = at < 0 ? '' : (rows.slice(at + 1).find((row) => row.startsWith('PID:')) ?? '');
      return answer;
    })
    .not.toBe('');
  return answer;
}

/** What a layout must not move: the processes of the instance, what the fake claude was started with, the sessions. */
async function processFacts(app: TerminalApp): Promise<{
  pids: number[];
  commands: unknown;
  sessions: string[];
}> {
  const reply = await (await apiOf(app)).get('/api/v3/terminal/state');
  const { sessions } = reply.json as { sessions: { name: string }[] };
  return {
    pids: (await app.instance.processes()).map((found) => found.pid).sort((a, b) => a - b),
    commands: app.instance.fakeLog().commands(),
    sessions: sessions.map((session) => session.name).sort(),
  };
}

test.beforeEach(async ({ app }) => {
  await endAllSessions(app);
  await enableCustomization(app);
  await switchTo(app, 'default');
  const api = await apiOf(app);
  expect((await api.post('/api/v3/layout/reset', { id: 'default' })).status, 'the built-in layout').toBe(200);
  // a proposal that a test left would stand in the bar of the next one
  for (const id of await proposalIds(app)) await api.post(`/api/v3/layout/proposals/${id}/reject`, {});
});

test('AUD-90 every panel of the catalogue loads under the page policy, without a violation or a request elsewhere', async ({
  app,
  watch,
}) => {
  await applyLayout(app, CATALOGUE);
  const page = await watch.page();
  const reports = watchReports(page);
  await signIn(page, await app.instance.accessUrl());

  for (const [index, id] of TAB_IDS.entries()) {
    await tabAt(page, index).click();
    await expect(panel(page, id)).toBeVisible();
    await expect
      .poll(
        () =>
          reports()
            .at(-1)
            ?.panels.find((entry) => entry.id === id)?.status,
        { message: `the panel ${id}` },
      )
      .toBe('mounted');
  }
  expect(watch.violations()).toEqual([]);

  const documents = watch.responses().filter((response) => response.origin === app.origin && response.pathname === '/');
  expect(documents.length).toBeGreaterThan(0);
  for (const { csp } of documents) {
    const rules = new Map(
      (csp ?? '')
        .split(';')
        .map((rule) => rule.trim().split(' '))
        .map(([name = '', ...values]) => [name, values.join(' ')]),
    );
    expect(rules.get('default-src')).toBe("'self'");
    expect(rules.get('script-src')).toBe("'self'");
    expect(rules.get('connect-src')).toBe(`'self' ${app.origin.replace(/^http/, 'ws')}`);
    expect(csp).not.toContain('unsafe');
  }
  watch.verify();

  // the control of the probe: the same listener does report a script the policy refuses; from here on it is not counted
  watch.foreign(app.origin);
  await page.evaluate(`(() => {
    const script = document.createElement('script');
    script.textContent = 'window.__fixture = 1';
    document.body.append(script);
  })()`);
  await expect
    .poll(() => watch.foreignConsole().filter((line) => line.startsWith('securitypolicyviolation: script-src')))
    .not.toEqual([]);
  expect(await page.evaluate('window.__fixture ?? null')).toBeNull();
});

const WORDS = [
  ['en', 'light', 'p-5ec00001'],
  ['vi', 'dark', 'p-5ec00002'],
] as const;

for (const [locale, theme, pid] of WORDS) {
  const t = say(locale);

  test(`AUD-91 markup in a title, a request and an assumption is drawn as characters (${locale}, ${theme})`, async ({
    app,
    watch,
  }) => {
    const title = { en: MARKUP, vi: MARKUP };
    const marked: LayoutDocument = { ...DEFAULT_LAYOUT, id: 'marked', title };
    await switchToDocument(app, marked);
    await applyLayout(app, [{ op: 'add', use: 'caw.health', id: 'health', title, beside: 'terminal', side: 'bottom' }]);
    await proposeAsAgent(app, pid, [{ op: 'add', use: 'caw.errors', id: 'errors', title, into: 'health' }], MARKUP, [
      MARKUP,
    ]);
    const page = await watch.page({ prefs: { locale, theme } });
    await signIn(page, await app.instance.accessUrl(), locale);
    const bar = page.getByRole('region', { name: t('proposal.region') });
    const scan = async (when: string): Promise<void> => {
      await expectNoElementOfMarkup(page, when);
      expect(await pageOverflows(page), when).toBe(false);
      expect(await runAxe(page, { locale, theme }), when).toEqual([]);
    };

    await test.step('the layout and the proposal bar', async () => {
      await expect(page.locator('.lhost-bar__title')).toHaveText(MARKUP);
      await expect(panel(page, 'health').getByRole('heading', { name: MARKUP })).toBeVisible();
      await expect(bar.locator('p.lhost-proposal__text')).toHaveText(MARKUP);
      await bar.getByRole('button', { name: t('proposal.assumptions', { count: 1 }) }).click();
      await expect(bar.getByRole('listitem').filter({ hasText: MARKUP })).toBeVisible();
      await scan('the proposal bar');
    });

    await test.step('the layout menu', async () => {
      await page.getByRole('button', { name: t('switcher.menu') }).click();
      await expect(page.getByRole('menuitemradio', { name: MARKUP })).toBeVisible();
      await scan('the layout menu');
      await page.keyboard.press('Escape');
    });

    await test.step('the preview', async () => {
      await bar.getByRole('button', { name: t('proposal.preview'), exact: true }).click();
      await expect(page.getByRole('region', { name: t('preview.region') })).toBeVisible();
      await expect(page.getByRole('tab', { name: MARKUP })).toHaveCount(2);
      await scan('a preview');
    });
    await switchTo(app, 'default');
  });

  test(`AUD-92 hidden characters in the files of the store reach no text or name of the page (${locale})`, async ({
    app,
    watch,
  }) => {
    const filePid = pid.replace('5ec', 'b1d');
    // a proposal file of an agent with hidden characters in the request: the server does not read it
    await proposeAsAgent(app, filePid, [{ op: 'move', panel: 'terminal', side: 'left' }], HIDDEN, [HIDDEN]);
    // the file of the applied layout with them in its title: it becomes a proposal from the disk that cannot be applied
    const file = path.join(storeOf(app), 'layouts', 'default.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, formatLayout({ ...DEFAULT_LAYOUT, title: { en: HIDDEN, vi: HIDDEN } }));
    try {
      await expect
        .poll(async () => (await served(app)).pending, { timeout: 30_000 })
        .toMatchObject({ source: 'disk', candidateHash: null });
      expect(await proposalIds(app)).not.toContain(filePid);

      const page = await watch.page({ prefs: { locale, theme: 'light' } });
      await signIn(page, await app.instance.accessUrl(), locale);
      const bar = page.getByRole('region', { name: t('proposal.region') });
      await expect(bar.getByText(t('proposal.from.disk'))).toBeVisible();
      await expect(bar.getByText('layout_schema').first()).toBeVisible();
      await expect(bar.getByRole('button', { name: t('proposal.apply'), exact: true })).toBeDisabled();
      expect(await hiddenCharacters(page)).toEqual([]);
      await expect(page.locator('body')).not.toContainText('FIXTURE abcdef');
      expect(await runAxe(page, { locale, theme: 'light' })).toEqual([]);

      // the control of the scan: a hidden character that is on the page is found
      await page.evaluate(`document.body.append(${JSON.stringify(OVERRIDE)})`);
      expect(await hiddenCharacters(page)).toEqual(['text of body']);
    } finally {
      rmSync(file, { force: true });
      rmSync(path.join(storeOf(app), 'proposals', `${filePid}.json`), { force: true });
    }
  });
}

test('AUD-93 an answer that carries hidden characters is not drawn', async ({ app, watch }) => {
  const page = await watch.page();
  let hostile = true;
  let answered = 0;
  await page.route('**/api/v3/layout', async (route) => {
    // without the condition of the last answer, so the body is there to be rewritten
    const headers = { ...route.request().headers() };
    delete headers['if-none-match'];
    const response = await route.fetch({ headers });
    const body = (await response.json()) as LayoutGetResponse;
    const title = hostile ? HIDDEN : 'FIXTURE safe title';
    // another content is another layout to the page
    const rewritten: LayoutGetResponse = {
      ...body,
      hash: `sha256:${(hostile ? 'a' : 'b').repeat(64)}`,
      document: { ...body.document, title: { en: title, vi: title } },
    };
    const served = { ...response.headers() };
    delete served['etag'];
    delete served['content-length'];
    await route.fulfill({ response, headers: served, json: rewritten });
    answered += 1;
  });
  await signIn(page, await app.instance.accessUrl());

  await test.step('the built-in layout stays, and nothing of the answer is on the page', async () => {
    await expect.poll(() => answered, { timeout: 30_000 }).toBeGreaterThan(1);
    await expect(panel(page, 'terminal')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('FIXTURE abcdef');
    expect(await hiddenCharacters(page)).toEqual([]);
  });

  await test.step('the same rewrite without them is drawn, so the page did read the answers', async () => {
    hostile = false;
    await expect(page.locator('.lhost-bar__title')).toHaveText('FIXTURE safe title', { timeout: 30_000 });
  });
});

/** Values of `?preview=` without the shape of an id: the page does not read them. */
const UNREAD = [
  '../../terminal/state',
  '..%2F..%2Fterminal%2Fstate',
  'p-5ec00009/apply',
  MARKUP,
  `${OVERRIDE}p-5ec00009`,
  `p-${'a'.repeat(300)}`,
];
/** Values of that shape that are no proposal id: the preview says it is not there, without a request. */
const NOT_AN_ID = ['__proto__', 'constructor', 'hasOwnProperty', 'p-5EC00009', 'terminal-state'];
/** An id that no proposal has. */
const ABSENT = 'p-deadbeef';
const PROPOSALS_PATH = '/api/v3/layout/proposals/';

test('AUD-94 a hostile preview parameter asks nothing, draws nothing and leaves the program', async ({
  app,
  watch,
}) => {
  test.setTimeout(420_000);
  const t = say('en');
  const session = (await app.instance.createSession(app.world.folders.alpha)).name;
  const page = await watch.page();
  await signIn(page, await app.instance.accessUrl());
  await openSession(page, app.origin, session);
  const pid = await askPid(page);
  const before = await processFacts(app);
  const sent = watch.requests().length;

  const banner = page.getByRole('region', { name: t('preview.region') });
  const goTo = (value: string) =>
    page.goto(`${app.origin}/?session=${encodeURIComponent(session)}&preview=${encodeURIComponent(value)}`);
  const nothingOfIt = async (): Promise<void> => {
    await expectNoElementOfMarkup(page, 'a preview that is not there');
    expect(await hiddenCharacters(page)).toEqual([]);
  };
  const open = async (value: string): Promise<void> => {
    await goTo(value);
    await expect(banner).toContainText(t('preview.unavailable'));
    await expect(banner.getByRole('button')).toHaveText([t('preview.exit')]);
    await nothingOfIt();
  };
  const proposalRequests = (): string[] =>
    watch
      .requests()
      .filter((request) => request.pathname.startsWith(PROPOSALS_PATH))
      .map((request) => `${request.method} ${request.pathname}`);

  for (const value of UNREAD) {
    await goTo(value);
    await expectLive(page, session);
    await expect(banner).toHaveCount(0);
    await nothingOfIt();
  }
  for (const value of NOT_AN_ID) await open(value);
  expect(proposalRequests(), 'requests made for a value that is no id').toEqual([]);

  watch.allowFailedLoad(`${PROPOSALS_PATH}${ABSENT}`, 404);
  await open(ABSENT);
  expect([...new Set(proposalRequests())]).toEqual([`GET ${PROPOSALS_PATH}${ABSENT}`]);
  const writes = watch
    .requests()
    .slice(sent)
    .filter(
      (request) =>
        request.method !== 'GET' && /^\/api\/v3\/(terminal|control|layout\/proposals)\//.test(request.pathname),
    );
  expect(writes).toEqual([]);

  await banner.getByRole('button', { name: t('preview.exit') }).click();
  await expectLive(page, session);
  expect(await processFacts(app)).toEqual(before);
  expect(await askPid(page), 'the program').toBe(pid);
});

/** The panel folders whose chunk can be made to crash: every one but the terminal. */
const BREAKABLE = ['projects', 'health', 'errors', 'activity', 'monitor', 'tasks', 'tokens-usage', 'data'] as const;

for (const locale of ['en', 'vi'] as const) {
  test(`AUD-95 every other panel crashing up to the breaker leaves the terminal and each process (${locale})`, async ({
    app,
    watch,
  }) => {
    test.setTimeout(420_000);
    const t = say(locale);
    expect([...BREAKABLE, 'terminal'].sort(), 'the panels of the build').toEqual(panelChunks());
    await applyLayout(app, CATALOGUE);
    const session = (await app.instance.createSession(app.world.folders.alpha)).name;
    const page = await watch.page({ prefs: { locale } });
    for (const folder of BREAKABLE) await breakPanel(page, folder, PANEL_CRASH);
    watch.allowConsoleError(new RegExp(PANEL_CRASH));
    const traffic = watchTerminalTraffic(page);
    const reports = watchReports(page);

    // the project list is broken too, so the sign-in cannot be waited for on it
    await openLoginLink(page, await app.instance.accessUrl());
    await expect(page.locator('.workspace-pane')).toHaveAttribute('data-pane', /^(?!loading$|locked$)/);
    await openSession(page, app.origin, session, locale);
    const projects = panel(page, 'projects');
    await expect(projects).toContainText(t('crash.title'));
    // while the list cannot be used, the host itself offers a new session (ADR 0126)
    const newSession = page.getByRole('button', { name: t('newSession'), exact: true });
    await expect(newSession).toBeVisible();
    const pid = await askPid(page);
    const before = await processFacts(app);
    const sockets = traffic.opened();
    const resizes = traffic.resizes().length;
    const sent = watch.requests().length;

    const trip = async (id: string): Promise<void> => {
      const box = panel(page, id);
      await expect(box, id).toContainText(t('crash.title'));
      const retry = box.getByRole('button', { name: t('crash.retry'), exact: true });
      while ((await retry.count()) > 0) await retry.click();
      await expect(box, id).toContainText(t('crash.off'));
    };
    await trip('projects');
    for (const [index, id] of TAB_IDS.entries()) {
      await tabAt(page, index).click();
      await trip(id);
    }

    await expect(newSession).toBeVisible();
    await expect(terminalHost(page)).toBeVisible();
    await expect(workspace(page, locale).region(session)).toBeVisible();
    // a report is debounced (ADR 0122), so the last one may be older than the page: wait for one that has seen the last panel
    // give up, and read the terminal in that same report
    const off = { status: 'suspended', error: { code: 'panel_crash_loop' } };
    await expect
      .poll(() => Object.fromEntries((reports().at(-1)?.panels ?? []).map((entry) => [entry.id, entry])))
      .toMatchObject({ projects: off, rows: off, terminal: { status: 'mounted', attached: 1 } });
    expect({ open: traffic.open(), opened: traffic.opened(), resizes: traffic.resizes().length }).toEqual({
      open: 1,
      opened: sockets,
      resizes,
    });
    expect(await processFacts(app)).toEqual(before);
    expect(await askPid(page), 'the program').toBe(pid);
    const writes = watch
      .requests()
      .slice(sent)
      .filter((request) => request.method !== 'GET' && /^\/api\/v3\/(terminal|control)\//.test(request.pathname));
    expect(writes).toEqual([]);
    expect(watch.violations()).toEqual([]);
  });
}
