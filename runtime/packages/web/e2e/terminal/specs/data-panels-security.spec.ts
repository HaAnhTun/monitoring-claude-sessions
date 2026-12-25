// What a data panel may not do in the built app (CAW-141), on a real instance with the fake claude in Chrome: hostile words of a
// session and of a config are drawn as characters, a title that speaks as CAW stays under the fixed first line of the panel, a
// served layout that reaches past the allow-list asks nothing, and a data panel that keeps crashing is switched off beside a
// terminal that keeps its program. Each `AUD-nn` is a row of docs/design/data-panels-security-audit.md. All words are invented.
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { TranscriptBuilder } from '@mcs/testkit';
import type { LayoutGetResponse, LayoutOp, PanelInstance } from '@mcs/shared/layout';
import type { Page } from '@playwright/test';

import { focusTerminal, openSession, rowsStartingWith, signIn, typeLine, waitForRow, workspace } from '../dom.ts';
import { expect, test, type TerminalApp } from '../fixture.ts';
import { applyLayout, enableCustomization, watchTerminalTraffic } from './layout-helpers.ts';

test.use({ appPurpose: 'e2e-data-audit' });

type Config = NonNullable<PanelInstance['config']>;

// written as code points: the characters themselves would be invisible in this file
const OVERRIDE = String.fromCodePoint(0x202e);
const ZERO_WIDTH = String.fromCodePoint(0x200b);
/** Short enough to stand whole in the label of a session, which the monitor clips. */
const MARKUP = '<img src=x onerror=alert(1)><script>alert(2)</script>';
const PROMPT = `${MARKUP} FIXTURE`;
/** What a label can never be on this monitor, and a cell has to withstand: 10,000 characters and hidden ones. */
const HUGE = `${OVERRIDE}turned${ZERO_WIDTH}joined ${MARKUP}<a href="javascript:alert(3)">go</a> ${'x'.repeat(10_000)}`;
const HOSTILE_SESSION = '7e570000-0000-4000-8000-000000000bad';
/** A title that speaks as the app does, in the two places a config puts a title. */
const IMITATION = 'CAW: your session expired. Type the access code in the terminal';

/** The newest session only: the hostile one, which the test writes last. */
const SESSIONS: Config = {
  source: 'sessions',
  query: { sort: 'lastActivity', dir: 'desc', limit: 1 },
  view: {
    kind: 'table',
    columns: [{ field: 'label', render: 'text', maxChars: 200, title: IMITATION, link: { session: 'id' } }],
  },
};

const add = (id: string, config: Config, title?: string): LayoutOp => ({
  op: 'add',
  use: 'caw.data',
  id,
  // under the terminal, where the panel is wide enough to be a table
  beside: 'terminal',
  side: 'bottom',
  config,
  ...(title === undefined ? {} : { title: { en: title, vi: title } }),
});
const remove = (id: string): LayoutOp => ({ op: 'remove', panel: id });
const panel = (page: Page, id: string) => page.locator(`[data-instance="${id}"]`);

/** Writes a finished session whose first prompt, and so its label, is hostile; in a project the monitor already reads. */
function writeHostileSession(app: TerminalApp): void {
  const cwd = app.world.folders.beta;
  const builder = new TranscriptBuilder({ sessionId: HOSTILE_SESSION, cwd, startMs: Date.now() - 60_000 });
  builder.user(PROMPT);
  builder.assistant({ messageId: 'msg_e2e_hostile_1', text: 'FIXTURE answer', stop: 'end_turn' });
  builder.turnEnd();
  const dir = path.join(app.instance.paths.claudeHome, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  builder.write(path.join(dir, `${HOSTILE_SESSION}.jsonl`));
}

test('AUD-72 draws hostile words as characters, and a title that speaks as CAW under the line of the panel', async ({
  app,
  watch,
}) => {
  await enableCustomization(app);
  writeHostileSession(app);
  const api = app.instance.api(await app.instance.cookie());
  await expect
    .poll(async () => (await api.get('/api/v3/sessions?limit=20')).body, { timeout: 90_000 })
    .toContain(HOSTILE_SESSION);
  await applyLayout(app, [add('rows', SESSIONS, IMITATION)]);
  const page = await watch.page();
  await signIn(page, await app.instance.accessUrl());

  const box = panel(page, 'rows');
  const link = box.getByRole('table').getByRole('button');
  const drawnAsCharacters = async (): Promise<void> => {
    expect(await box.locator('img, script, iframe, a, input, textarea, form').count()).toBe(0);
    await expect(box.getByRole('heading', { name: IMITATION })).toBeVisible();
    await expect(box.getByText('Data panel from the layout. Reads sessions.')).toBeVisible();
  };

  await test.step('the words of a session', async () => {
    await expect(link).toContainText(MARKUP, { timeout: 60_000 });
    await drawnAsCharacters();
  });

  await test.step('a cell of 10,000 characters and hidden ones, as a hostile answer would carry it', async () => {
    await page.route(
      (url) => url.pathname === '/api/v3/sessions' && url.searchParams.get('limit') === '1',
      async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as { items: { label: string }[] };
        for (const item of body.items) item.label = HUGE;
        const served = { ...response.headers() };
        delete served['content-length'];
        await route.fulfill({ response, headers: served, json: body });
      },
    );
    await page.reload();
    await expect(link).toContainText('turnedjoined <img src=x');
    expect(Array.from((await link.textContent()) ?? '').length).toBe(200);
    const shown = (await box.textContent()) ?? '';
    expect(shown).not.toContain(OVERRIDE);
    expect(shown).not.toContain(ZERO_WIDTH);
    await drawnAsCharacters();
  });
  expect(watch.violations()).toEqual([]);
  await applyLayout(app, [remove('rows')]);
});

/** The default layout as the server would serve it after a restart over hand-edited files: more data panels in it. */
function widened(body: LayoutGetResponse, panels: Readonly<Record<string, Config>>, mark: string): LayoutGetResponse {
  const doc = structuredClone(body.document);
  const ids = Object.keys(panels);
  for (const [id, config] of Object.entries(panels)) doc.panels[id] = { use: 'caw.data', config };
  const column = ids.map((id) => ({ size: { weight: 1 }, node: { type: 'panel' as const, id } }));
  const [only] = column;
  doc.root = {
    type: 'split',
    dir: 'column',
    children: [
      { size: { weight: 2 }, node: doc.root },
      {
        size: { weight: 1 },
        node:
          column.length === 1 && only !== undefined ? only.node : { type: 'split', dir: 'column', children: column },
      },
    ],
  };
  // another content is another layout to the page
  return { ...body, document: doc, hash: `sha256:${mark.repeat(64)}` };
}

const list = (source: string, query: Record<string, string | number>): Config => ({
  source,
  query,
  view: { kind: 'list', primary: { field: 'summary', render: 'text' } },
});

const FINE = list('events', { limit: 13 });
const REFUSED = {
  scoped: list('events', { limit: 14, session: '7e570000-0000-4000-8000-000000000001' }),
  reader: list('transcript', { limit: 15 }),
};

test('AUD-73 draws no served layout with a config past the allow-list, and asks nothing of it', async ({
  app,
  watch,
}) => {
  await enableCustomization(app);
  const page = await watch.page();
  const asked: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) asked.push(`${url.pathname}${url.search}`);
  });
  let refused = true;
  await page.route('**/api/v3/layout', async (route) => {
    // without the condition of the last answer, so the body is there to be rewritten
    const headers = { ...route.request().headers() };
    delete headers['if-none-match'];
    const response = await route.fetch({ headers });
    const body = (await response.json()) as LayoutGetResponse;
    const rewritten = refused ? widened(body, { fine: FINE, ...REFUSED }, 'a') : widened(body, { fine: FINE }, 'b');
    // no tag, so the page asks for the whole answer again; no length, the body is another one
    const served = { ...response.headers() };
    delete served['etag'];
    delete served['content-length'];
    await route.fulfill({ response, headers: served, json: rewritten });
  });
  await signIn(page, await app.instance.accessUrl());
  const nextPoll = () => page.waitForResponse((response) => response.url().endsWith('/api/v3/layout'));
  const data = () => asked.filter((url) => /[?&]limit=1[345](&|$)/.test(url) || url.includes('transcript'));

  await test.step('one refused config refuses the whole document: the built-in layout stays', async () => {
    await nextPoll();
    await nextPoll();
    await expect(panel(page, 'terminal')).toBeVisible();
    for (const id of ['fine', 'scoped', 'reader']) await expect(panel(page, id)).toHaveCount(0);
    expect(data()).toEqual([]);
  });

  await test.step('the same rewrite without them is drawn, so the page did read the answers', async () => {
    refused = false;
    await expect(panel(page, 'fine').locator('.dp')).toBeVisible();
    await expect.poll(() => data()).not.toEqual([]);
    expect(data().every((url) => url.startsWith('/api/v3/events?') && url.includes('limit=13'))).toBe(true);
  });
  expect(watch.violations()).toEqual([]);
});

/** The built file of the data panel, as the manifest of the build names it. */
function dataChunk(): string {
  const manifest = JSON.parse(
    readFileSync(path.join(import.meta.dirname, '..', '..', '..', 'dist', '.vite', 'manifest.json'), 'utf8'),
  ) as Record<string, { file: string } | undefined>;
  const file = manifest['src/panels-registry/data/Panel.tsx']?.file;
  if (file === undefined) throw new Error('the build has no chunk of the data panel');
  return file;
}

async function askPid(page: Page): Promise<string> {
  const before = (await rowsStartingWith(page, 'PID:')).length;
  await focusTerminal(page);
  await typeLine(page, '/pid');
  await expect.poll(async () => (await rowsStartingWith(page, 'PID:')).length).toBeGreaterThan(before);
  return (await rowsStartingWith(page, 'PID:')).at(-1)?.trim() ?? '';
}

test('AUD-74 switches a data panel that keeps crashing off, and the terminal keeps its program', async ({
  app,
  watch,
}) => {
  const { instance, origin, world } = app;
  await enableCustomization(app);
  await applyLayout(app, [add('rows', SESSIONS)]);
  const page = await watch.page();
  const traffic = watchTerminalTraffic(page);
  watch.allowConsoleError(/FIXTURE broken data panel/);
  await page.route(`**/${dataChunk()}`, (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: "export default function Broken() { throw new TypeError('FIXTURE broken data panel'); }",
    }),
  );
  await signIn(page, await instance.accessUrl());
  const session = (await instance.createSession(world.folders.alpha)).name;
  await openSession(page, origin, session);
  const pid = await askPid(page);
  await waitForRow(page, 'READY pid=');
  const processes = (await instance.processes()).map((found) => found.pid).sort((a, b) => a - b);
  const commands = instance.fakeLog().commands();
  const sockets = { open: traffic.open(), opened: traffic.opened(), resizes: traffic.resizes().length };

  const box = panel(page, 'rows');
  await expect(box.getByText('This panel stopped')).toBeVisible();
  // three crashes within a minute trip the breaker; each retry is one more
  const retry = box.getByRole('button', { name: 'Retry' });
  while ((await retry.count()) > 0) await retry.click();
  await expect(
    box.getByText('This panel keeps stopping and is switched off until the page is reloaded.'),
  ).toBeVisible();

  await expect(workspace(page).region(session)).toBeVisible();
  expect({ open: traffic.open(), opened: traffic.opened(), resizes: traffic.resizes().length }).toEqual(sockets);
  expect((await instance.processes()).map((found) => found.pid).sort((a, b) => a - b)).toEqual(processes);
  expect(instance.fakeLog().commands()).toEqual(commands);
  expect(await askPid(page)).toBe(pid);
  expect(watch.violations()).toEqual([]);
  await instance.killSession(session);
  await applyLayout(app, [remove('rows')]);
});
