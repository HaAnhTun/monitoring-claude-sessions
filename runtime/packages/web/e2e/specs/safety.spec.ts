// CAW-171 (V4 WP-126), UI-I1 and UI-I2, ADR 0034: hostile strings in transcript text, tool input, a tool error, a session label
// made by a rule and a work-item title stay text. No dialog, no navigation, no element or link that the string names, no
// violation of the policy, a right-to-left override that cannot reorder the text around it, and a word of 10,000 characters
// that does not widen the page. No production code derives work items yet, so the work-item title comes from an answer the
// browser gets in place of the one of the server; everything else is read by the real server from real files.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { routes } from '@mcs/shared';
import type { SessionSpec } from '@mcs/testkit';

import { makeWorkItem, makeWorkItemBoard } from '../../src/test/fixtures/index.ts';
import { guardContext, type PageGuard } from '../support/guard.ts';
import { startE2eInstance, type E2eInstance } from '../support/instance.ts';
import { visibleText, wholeText } from '../support/text.ts';

const PERF = Math.max(1, Number(process.env['MCS_PERF_FACTOR'] ?? '1') || 1);
const PAGE_MS = 30_000 * PERF;

const HOSTILE_ID = '8a8a8a8a-0000-4000-8000-000000000001';
const RLO = String.fromCodePoint(0x202e);
const SCRIPT = '<script>alert(1)</script>';
const PAYLOADS = [
  SCRIPT,
  '<img src=x onerror=alert(2)>',
  '<svg onload=alert(3)>',
  '"><iframe src=javascript:alert(4)></iframe>',
  '[click me](javascript:alert(5))',
  '&lt;b&gt; &amp;',
  `${RLO}reversed`,
].join(' ');
const LONG_WORD = 'x'.repeat(10_000);
const RULE_MARKER = 'HOSTILE-RULE';
const WORK_TITLE = `FIXTURE work item ${PAYLOADS} ${LONG_WORD}`;

function hostileSession(at: { repo: string; project: string; nowMs: number }): SessionSpec[] {
  return [
    {
      id: HOSTILE_ID,
      project: at.project,
      cwd: at.repo,
      // inside the window of the monitor and past the waiting states: the turn has ended
      startMs: at.nowMs - 60_000,
      mtimeAgeMs: 50_000,
      build: (b) => {
        b.user(`FIXTURE ${RULE_MARKER} ${PAYLOADS} ${LONG_WORD}`);
        b.assistant({ messageId: 'msg_safety_1', text: `FIXTURE say ${PAYLOADS} ${LONG_WORD}`, stop: null });
        const call = b.toolUse(
          'Bash',
          { command: `echo ${PAYLOADS} ${LONG_WORD}` },
          { messageId: 'msg_safety_1', id: 'toolu_FIXTURE_safety_1' },
        );
        b.toolResult(call, { content: `FIXTURE error ${PAYLOADS} ${LONG_WORD}`, isError: true });
        b.assistant({ messageId: 'msg_safety_2', text: `FIXTURE done ${PAYLOADS} ${LONG_WORD}`, stop: 'end_turn' });
      },
    },
  ];
}

let instance: E2eInstance | undefined;

test.beforeAll(async () => {
  instance = await startE2eInstance({
    slug: 'e2e-safety',
    letters: ['H'],
    sessions: hostileSession,
    seed: (config) => ({
      ...config,
      session_rules: [{ match: `${RULE_MARKER} (.+)`, label: '{1}' }],
    }),
  });
  await instance.settle([instance.demo.sessions.H.sessionId, HOSTILE_ID]);
});

test.afterAll(async () => {
  await instance?.stop();
  instance = undefined;
});

function running(): E2eInstance {
  if (instance === undefined) throw new Error('the instance of the safety spec did not start');
  return instance;
}

/**
 * The page side of the checks, as text (this project is checked without the types of a browser): what an injected string would
 * have created, how far the page is wider than its window, and every override that is not closed in before other text.
 */
const INSPECT = `(() => {
  const found = [];
  for (const element of document.querySelectorAll('*')) {
    const tag = element.tagName.toLowerCase();
    if (tag === 'iframe' || tag === 'img' || tag === 'object' || tag === 'embed') found.push('element ' + tag);
    if (tag === 'script' && element.getAttribute('src') === null) found.push('inline script');
    for (const attribute of element.attributes) {
      if (/^on/i.test(attribute.name)) found.push('handler ' + attribute.name + ' on ' + tag);
      if (/^\\s*javascript:/i.test(attribute.value)) found.push('javascript: URL in ' + attribute.name + ' of ' + tag);
    }
  }
  const wide = [];
  for (const [name, element] of [['document', document.documentElement], ['main', document.querySelector('main')]]) {
    if (element !== null && element.scrollWidth > element.clientWidth) {
      wide.push(name + ' ' + element.scrollWidth + ' > ' + element.clientWidth);
    }
  }
  // An override ends at the end of its paragraph or isolate: a block box, or an element with unicode-bidi isolate. Inside an
  // inline box without isolation it goes on into the text that follows, which must then not exist.
  const loose = [];
  let overrides = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!node.textContent.includes('\\u202e') || node.parentElement.getClientRects().length === 0) continue;
    overrides += 1;
    let box = node.parentElement;
    while (box.parentElement !== null) {
      const style = getComputedStyle(box);
      if (style.display !== 'inline' && style.display !== 'contents') break;
      if (/isolate|plaintext/.test(style.unicodeBidi)) break;
      box = box.parentElement;
    }
    const after = document.createRange();
    after.setStartAfter(node);
    after.setEndAfter(box.lastChild);
    if (after.toString().trim() !== '') loose.push(box.tagName.toLowerCase() + '.' + box.className);
  }
  return { found, wide, loose, overrides };
})()`;

interface Inspection {
  found: string[];
  wide: string[];
  loose: string[];
  overrides: number;
}

async function expectHarmless(page: Page, guard: PageGuard, where: string): Promise<void> {
  const result = await page.evaluate<Inspection>(INSPECT);
  expect(result.found, `${where}: nothing the strings name exists`).toEqual([]);
  expect(result.wide, `${where}: the long word does not widen the page`).toEqual([]);
  expect(result.loose, `${where}: a right-to-left override stays inside its own box`).toEqual([]);
  expect(
    result.overrides,
    `${where}: the override is on the page, so the check above had something to check`,
  ).toBeGreaterThan(0);
  expect(guard.problems, `${where}: no dialog, popup, error or violation`).toEqual([]);
}

async function guarded(context: BrowserContext, page: Page): Promise<PageGuard> {
  const guard = await guardContext(context);
  await page.setViewportSize({ width: 1280, height: 900 });
  return guard;
}

/** Opens the path and expects to stay on it: a string that navigated would have left it. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${running().baseUrl}${path}`);
}

function expectStayed(page: Page, path: string): void {
  expect(new URL(page.url()).pathname, 'no navigation').toBe(new URL(path, running().baseUrl).pathname);
}

/** Opens every closed tool row and every clamped text of the transcript. */
async function expandTranscript(page: Page): Promise<void> {
  for (const summary of await page.locator('li[data-row-key] summary[aria-expanded="false"]').all()) {
    await summary.click();
  }
  const more = page.getByRole('button', { name: visibleText('common.showMore'), exact: true });
  while ((await more.count()) > 0) await more.first().click();
}

// The fixture page exists before the guard: without this probe every "no dialog, popup, error" check below could be empty.
test('the guard watches a page that existed before it: a dialog, a popup and errors are recorded', async ({
  context,
  page,
}) => {
  const guard = await guarded(context, page);
  await page.evaluate(`(() => {
    alert('FIXTURE probe');
    console.error('FIXTURE probe');
    setTimeout(() => {
      throw new Error('FIXTURE probe');
    }, 0);
    window.open('about:blank');
  })()`);
  await expect
    .poll(() => [...guard.problems].sort())
    .toEqual([
      'console.error: FIXTURE probe',
      'dialog: a alert dialog opened',
      'popup: a window opened',
      'uncaught: FIXTURE probe',
    ]);
});

test('the transcript of the demo session with hostile strings shows them as text', async ({ context, page }) => {
  const guard = await guarded(context, page);
  const id = running().demo.sessions.H.sessionId;
  const path = `/sessions/${id}?tab=transcript`;
  await open(page, path);
  await expect(page.locator('li[data-row-key]').first()).toBeVisible({ timeout: PAGE_MS });
  await expandTranscript(page);
  const main = page.getByRole('main');
  await expect(main).toContainText(SCRIPT);
  await expect(main).toContainText('[click me](javascript:alert(1))');
  await expect(main).toContainText('<img src=x onerror=alert(1)>');
  await expectHarmless(page, guard, 'demo H transcript');
  expectStayed(page, path);
});

test('a label made by a rule, a tool input and a tool error stay text on every page that shows them', async ({
  context,
  page,
}) => {
  test.setTimeout(240_000 * PERF);
  const guard = await guarded(context, page);
  const detail = routes.getSession.response.parse(await running().getJson(`/api/v3/sessions/${HOSTILE_ID}`));
  expect(detail.label, 'the rule made the label from the hostile prompt').toMatch(/^<script>alert\(1\)<\/script> /);
  expect(detail.label).toContain(RLO);

  const main = page.getByRole('main');
  const session = `/sessions/${HOSTILE_ID}`;

  await test.step('transcript, with every row open', async () => {
    await open(page, `${session}?tab=transcript`);
    await expect(page.locator('li[data-row-key]').first()).toBeVisible({ timeout: PAGE_MS });
    await expandTranscript(page);
    await expect(main.locator('.tu-input')).toContainText(SCRIPT);
    await expect(main.locator('.tu-output')).toContainText(SCRIPT);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(SCRIPT);
    await expectHarmless(page, guard, 'transcript');
    expectStayed(page, session);
  });

  for (const tab of ['errors', 'events', 'agents'] as const) {
    await test.step(`the ${tab} tab`, async () => {
      await open(page, `${session}?tab=${tab}`);
      await expect(main.locator('nav a[aria-current="page"]')).toBeVisible({ timeout: PAGE_MS });
      await expect(main).toContainText(SCRIPT, { timeout: PAGE_MS });
      await expectHarmless(page, guard, `${tab} tab`);
      expectStayed(page, session);
    });
  }

  for (const [path, title] of [
    ['/sessions', 'route.sessions.title'],
    ['/overview', 'route.overview.title'],
    ['/activity', 'route.activity.title'],
  ] as const) {
    await test.step(path, async () => {
      await open(page, path);
      await expect(page.getByRole('heading', { level: 1, name: visibleText(title), exact: true })).toBeVisible({
        timeout: PAGE_MS,
      });
      await expect(main).toContainText(SCRIPT, { timeout: PAGE_MS });
      await expectHarmless(page, guard, path);
      expectStayed(page, path);
    });
  }

  await test.step('the search of all sessions, with its snippets', async () => {
    await open(page, '/search');
    await page.getByRole('searchbox', { name: visibleText('search.form.query') }).fill(RULE_MARKER);
    await page.getByRole('button', { name: visibleText('search.form.submit'), exact: true }).click();
    const found = page.getByRole('region', { name: visibleText('search.results.label') });
    await expect(found).toContainText(SCRIPT, { timeout: PAGE_MS });
    await expectHarmless(page, guard, 'search');
    expectStayed(page, '/search');
  });
});

test('the title of a work item stays text', async ({ context, page }) => {
  const guard = await guarded(context, page);
  const board = makeWorkItemBoard({
    items: [makeWorkItem({ title: WORK_TITLE, sessionIds: [HOSTILE_ID] })],
  });
  await context.route(
    (url) => url.pathname === routes.workItemBoard.path,
    (route) => route.fulfill({ json: routes.workItemBoard.response.parse(board) }),
  );
  await open(page, '/tasks');
  await expect(page.getByRole('heading', { level: 1, name: wholeText(visibleText('route.tasks.title')) })).toBeVisible({
    timeout: PAGE_MS,
  });
  await expect(page.getByRole('main')).toContainText(SCRIPT, { timeout: PAGE_MS });
  await expectHarmless(page, guard, '/tasks');
  expectStayed(page, '/tasks');
});
