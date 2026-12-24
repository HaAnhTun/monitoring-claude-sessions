// Layout spike S-L1, the parts that need no running terminal: items 1 (the policy), 4 (keyboard), 6 (gzip), 8 (the 304 poll,
// against a stub), 9 (the weight of the layout routes) and the mixed px and percent child. NOT a product test and in no
// Playwright or vitest project: it measures and writes down, it does not judge (docs/design/layout-spike-results.md holds the
// verdict, which the owner writes). It asserts only that its own measurement is sound.
//
// Run by hand on Windows, after `npm run build`, with the library installed in a scratch folder (page/harness.ts):
//   LAYOUT_SPIKE_DIR=<folder> npx playwright test -c packages/web/e2e/spikes --workers=1 --output=<folder>/playwright
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Browser, Page } from '@playwright/test';

import { allocatePort } from '@mcs/testkit';

import { signIn } from '../terminal/dom.ts';
import { expect, test, type TerminalApp } from '../terminal/fixture.ts';
import {
  buildApp,
  buildPage,
  COLLECT_VIOLATIONS,
  JITLESS_BEFORE_MODULES,
  realPolicy,
  record,
  scratch,
  serve,
  SPIKE_PREFIX,
  type AppBuild,
} from './page/harness.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME = path.resolve(HERE, '..', '..', '..', '..');
const POLLS = 2000;

test.use({ appPurpose: 'spike-layout-lib', channel: 'chrome' });
test.setTimeout(900_000);

const violationsOf = (page: Page): Promise<string[]> => page.evaluate<string[]>('window.__violations.slice()');

/** A fresh browser context on the library page, served on the origin of the instance under its real policy. */
async function libraryPage(
  browser: Browser,
  app: TerminalApp,
  dist: string,
  viewport = { width: 1440, height: 900 },
): Promise<Page> {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.addInitScript(COLLECT_VIOLATIONS);
  await serve(page, app.origin, dist, SPIKE_PREFIX, await realPolicy(app.origin));
  await page.goto(`${app.origin}${SPIKE_PREFIX}index.html`);
  await expect(page.locator('[data-spike="a"]')).toBeVisible();
  return page;
}

test('item 1: the library under the real policy, with and without jitless', async ({ app, browser }) => {
  const where = scratch();
  const result: Record<string, unknown> = { library: where.library.version };
  for (const jitless of [false, true]) {
    const name = jitless ? 'library-jitless' : 'library-plain';
    const dist = await buildPage(where, { name, entry: 'library-page.tsx.txt', jitless });
    const page = await libraryPage(browser, app, dist);
    const firstLoad = await violationsOf(page);

    // a pointer drag is what makes the library add its cursor style sheet
    const separator = page.locator('[id="s1"]');
    const box = await separator.boundingBox();
    if (box === null) throw new Error('the separator has no box');
    const before = await page.locator('[data-spike="a"]').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 8 });
    const during = await page.evaluate<{ adopted: number; cursor: string }>(
      `({ adopted: document.adoptedStyleSheets.length, cursor: getComputedStyle(document.querySelector('[data-spike="c"]')).cursor })`,
    );
    await page.mouse.up();
    const after = await page.locator('[data-spike="a"]').boundingBox();
    await separator.press('ArrowLeft');
    const afterUse = await violationsOf(page);

    await page.locator('#eval-control').click();
    await page.locator('#style-control').click();
    await expect
      .poll(async () => (await violationsOf(page)).length, { message: 'the controls are heard' })
      .toBeGreaterThan(afterUse.length);
    const controls = (await violationsOf(page)).slice(afterUse.length);

    result[name] = {
      firstLoad,
      afterDragAndKey: afterUse,
      draggedPx: Math.round((after?.width ?? 0) - (before?.width ?? 0)),
      duringDrag: during,
      controlsHeard: controls,
    };
    await page.context().close();
  }
  record(where, 'item1-library', result);
});

test('item 1: the first load of the app in its real import order, with and without jitless', async ({
  app,
  browser,
}) => {
  const where = scratch();
  const result: Record<string, unknown> = {};
  for (const way of ['asToday', 'jitlessFirstImport', 'jitlessBeforeModules'] as const) {
    const jitless = way === 'jitlessFirstImport';
    const built = await buildApp(where, { name: jitless ? 'jitless' : 'baseline', jitless });
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.addInitScript(COLLECT_VIOLATIONS);
    if (way === 'jitlessBeforeModules') await page.addInitScript(JITLESS_BEFORE_MODULES);
    await serve(page, app.origin, built.dist, '/', await realPolicy(app.origin));
    await signIn(page, await app.instance.accessUrl());
    result[way] = { violations: await violationsOf(page) };
    await context.close();
  }
  record(where, 'item1-app', result);
});

interface KeyStep {
  readonly key: string;
  readonly focus: string;
  readonly s1: string | null;
  readonly s2: string | null;
}

test('item 4: the separators from the keyboard', async ({ app, browser }) => {
  const where = scratch();
  const dist = await buildPage(where, { name: 'library-keys', entry: 'library-page.tsx.txt', jitless: true });
  const page = await libraryPage(browser, app, dist);
  const state = (key: string): Promise<KeyStep> =>
    page.evaluate<KeyStep>(`({
      key: ${JSON.stringify(key)},
      focus: document.activeElement.id,
      s1: document.getElementById('s1').getAttribute('aria-valuenow'),
      s2: document.getElementById('s2').getAttribute('aria-valuenow'),
    })`);
  const steps: KeyStep[] = [];
  const press = async (key: string): Promise<void> => {
    await page.keyboard.press(key);
    steps.push(await state(key));
  };

  await page.locator('#style-control').focus();
  await press('Tab');
  const visible = await page.evaluate<{ focusVisible: boolean; outline: string; role: string; label: string }>(`({
    focusVisible: document.activeElement.matches(':focus-visible'),
    outline: getComputedStyle(document.activeElement).outlineStyle,
    role: document.activeElement.getAttribute('role'),
    label: document.activeElement.getAttribute('aria-label'),
  })`);
  for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'End', 'Home', 'F6']) await press(key);
  // the separator of the nested vertical group is the next stop of Tab
  for (const key of ['Tab', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'End', 'Home', 'F6']) await press(key);
  // two separators in one group: F6 and Shift+F6 move between them
  await page.locator('[id="t1"]').focus();
  for (const key of ['F6', 'F6', 'Shift+F6']) await press(key);
  record(where, 'item4-keyboard', { firstTab: visible, steps, violations: await violationsOf(page) });
  await page.context().close();
});

const MIXED = `[...document.querySelectorAll('[data-mixed]')].map((holder) => {
  const id = holder.getAttribute('data-mixed');
  const group = document.getElementById(id);
  const widths = [...holder.querySelectorAll('[data-spike]')].map(
    (box) => Math.round(document.getElementById(box.getAttribute('data-spike')).getBoundingClientRect().width * 10) / 10,
  );
  return {
    id,
    group: Math.round(group.getBoundingClientRect().width * 10) / 10,
    widths,
    overflow: group.scrollWidth > group.clientWidth + 1,
  };
})`;

test('mixed px and percent children at 1440, at 900, and from 1440 to 900', async ({ app, browser }) => {
  const where = scratch();
  const dist = await buildPage(where, { name: 'library-mixed', entry: 'library-page.tsx.txt', jitless: true });
  const wide = await libraryPage(browser, app, dist);
  const at1440 = await wide.evaluate<unknown>(MIXED);
  await wide.setViewportSize({ width: 900, height: 900 });
  // the library follows the size of the group through a ResizeObserver: wait until the group of 900 is laid out
  await expect
    .poll(() => wide.evaluate<number>(`document.getElementById('one').getBoundingClientRect().width`))
    .toBeLessThan(901);
  await wide.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
  const resizedTo900 = await wide.evaluate<unknown>(MIXED);
  await wide.context().close();
  const narrow = await libraryPage(browser, app, dist, { width: 900, height: 900 });
  const at900 = await narrow.evaluate<unknown>(MIXED);
  await narrow.context().close();
  record(where, 'mixed', { at1440, resizedTo900, at900 });
});

const sizes = (built: AppBuild): Record<string, number> =>
  Object.fromEntries(built.rows.map((row) => [row.name, row.size]));

const overLimit = (built: AppBuild): string[] => built.rows.filter((row) => !row.ok).map((row) => row.name);

test('item 6: the budget table with a lazy layout chunk', async ({ app, browser }) => {
  const where = scratch();
  const baseline = await buildApp(where, { name: 'baseline' });
  const withChunk = await buildApp(where, { name: 'layout-chunk', layoutChunk: true });
  const real = JSON.parse(readFileSync(path.join(RUNTIME, 'packages/web/dist/build-report.json'), 'utf8')) as {
    rows: { name: string; size: number }[];
  };

  // the lazy chunk loads under the real policy
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addInitScript(COLLECT_VIOLATIONS);
  await serve(page, app.origin, withChunk.dist, '/', await realPolicy(app.origin));
  await signIn(page, await app.instance.accessUrl());
  const before = await violationsOf(page);
  const exported = await page.evaluate<string[]>('globalThis.__spikeLayout().then((loaded) => Object.keys(loaded))');
  const added = (await violationsOf(page)).slice(before.length);
  await context.close();

  record(where, 'item6-budget', {
    realBuild: Object.fromEntries(real.rows.map((row) => [row.name, row.size])),
    baseline: sizes(baseline),
    withLayoutChunk: sizes(withChunk),
    limits: Object.fromEntries(withChunk.rows.map((row) => [row.name, row.limit])),
    rowsOverTheirLimit: overLimit(withChunk),
    problems: withChunk.problems,
    lazyExports: exported,
    violationsOfTheLazyLoad: added,
  });
});

test('item 9: the weight of the layout routes in the initial chunk', async () => {
  const where = scratch();
  const baseline = sizes(await buildApp(where, { name: 'baseline' }));
  const full = sizes(await buildApp(where, { name: 'routes-full', routes: 'full' }));
  const wire = sizes(await buildApp(where, { name: 'routes-wire', routes: 'wire' }));
  const delta = (of: Record<string, number>): Record<string, number> =>
    Object.fromEntries(Object.entries(of).map(([name, size]) => [name, size - (baseline[name] ?? 0)]));
  record(where, 'item9-routes', { baseline, full: delta(full), wire: delta(wire) });
});

test('item 8: a 304 poll against the stub handler', async () => {
  const where = scratch();
  const folder = path.join(where.dir, 'stub');
  mkdirSync(folder, { recursive: true });
  const script = path.join(folder, 'etag-stub.mjs');
  copyFileSync(path.join(HERE, 'page', 'etag-stub.mjs.txt'), script);
  const port = await allocatePort();
  const child = spawn(process.execPath, [script, path.join(RUNTIME, 'package.json'), String(port)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      child.stdout.on('data', (chunk: Buffer) => {
        if (chunk.toString('utf8').includes('STUB READY')) resolve();
      });
      child.on('exit', () => {
        reject(new Error('the stub ended before it was ready'));
      });
    });
    const base = `http://127.0.0.1:${String(port)}`;
    const cpu = async (): Promise<number> => {
      const used = (await (await fetch(`${base}/cpu`)).json()) as { user: number; system: number };
      return used.user + used.system;
    };
    const first = await fetch(`${base}/api/v3/layout`);
    const bodyBytes = (await first.arrayBuffer()).byteLength;
    const etag = first.headers.get('etag') ?? '';
    const poll = async (headers: Record<string, string>): Promise<Record<string, unknown>> => {
      const times: number[] = [];
      const statuses = new Set<number>();
      const cpuBefore = await cpu();
      for (let index = 0; index < POLLS; index += 1) {
        const started = performance.now();
        const response = await fetch(`${base}/api/v3/layout`, { headers });
        await response.arrayBuffer();
        times.push(performance.now() - started);
        statuses.add(response.status);
      }
      const cpuMicros = (await cpu()) - cpuBefore;
      times.sort((a, b) => a - b);
      return {
        statuses: [...statuses],
        medianMs: Number((times[Math.floor(POLLS / 2)] ?? 0).toFixed(3)),
        p95Ms: Number((times[Math.floor(POLLS * 0.95)] ?? 0).toFixed(3)),
        serverCpuMicrosPerRequest: Math.round(cpuMicros / POLLS),
      };
    };
    // one unmeasured round warms both paths
    await poll({ 'if-none-match': etag });
    record(where, 'item8-etag', {
      stub: true,
      polls: POLLS,
      bodyBytes,
      notModified: await poll({ 'if-none-match': etag }),
      full: await poll({}),
    });
  } finally {
    child.kill();
  }
});
