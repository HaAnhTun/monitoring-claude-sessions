// CAW-171 (V4 WP-126), UI-I3, ADR 0039 (amended by 0063): every request of every page stays on the origin of the app, in both
// languages and both themes. It runs against one real user instance (`caw start`) on the demo data, because only there does `/`
// show the Workspace with its streams; the pages are those of `PAGE_MATRIX` and the tabs and sections of the browser contract.
// The headers of the page carry the policy, the built page has no inline script, an injected one does not run, and the guard
// itself is shown to see a foreign image. The login URL holds a single-use code: it is never printed.
import { randomUUID } from 'node:crypto';

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { routes } from '@mcs/shared';
import { buildDemo, createUserSandbox, httpRequest, waitFor, type DemoResult, type UserInstance } from '@mcs/testkit';

import { CONTRACT_PAGES, MATRIX_SESSION_ID, PAGE_MATRIX, type PageCase } from '../../src/test/page-matrix.ts';
import { guardContext, type PageGuard } from '../support/guard.ts';
import { E2E_PORT_RANGE } from '../support/instance.ts';
import { visibleText } from '../support/text.ts';

const PERF = Math.max(1, Number(process.env['MCS_PERF_FACTOR'] ?? '1') || 1);
const PAGE_MS = 30_000 * PERF;

const LOCALES = ['en', 'vi'] as const;
const THEMES = ['light', 'dark'] as const;
type Locale = (typeof LOCALES)[number];
type Theme = (typeof THEMES)[number];

/** What the built page may load beside its own documents (UI-I3): the files of the build and the API. */
const ALLOWED_PATH = /^\/(assets\/|api\/v3\/|theme-init\.js$|favicon(-attention)?\.svg$)/;
/** The chunk of the Vietnamese catalogue of the build. */
const VI_CHUNK = /^\/assets\/vi-[\w-]+\.js$/;

let app: UserInstance | undefined;
let demo: DemoResult | undefined;
let destroy: (() => Promise<void>) | undefined;

test.beforeAll(async () => {
  const sandbox = await createUserSandbox({ purpose: 'e2e-origin', portRange: E2E_PORT_RANGE });
  destroy = () => sandbox.destroy();
  demo = await buildDemo({ root: sandbox.root, nowMs: Date.now() });
  app = await sandbox.start();
  const api = app.api();
  const ids = Object.values(demo.sessions).map((session) => session.sessionId);
  await waitFor(
    async () => {
      for (const id of ids) {
        const reply = await api.get(`/api/v3/sessions/${id}`);
        if (reply.status !== 200) return false;
        const detail = routes.getSession.response.parse(reply.json);
        if (!detail.files.every((file) => file.state === 'active' && file.behindBytes === 0)) return false;
      }
      return true;
    },
    { what: 'the demo sessions imported', timeoutMs: 90_000, intervalMs: 250 },
  );
});

test.afterAll(async () => {
  try {
    await app?.stop({ force: true });
  } finally {
    await destroy?.();
    app = undefined;
    demo = undefined;
  }
});

function running(): { app: UserInstance; demo: DemoResult } {
  if (app === undefined || demo === undefined) throw new Error('the instance of the same-origin spec did not start');
  return { app, demo };
}

/** A fresh profile with the language and the theme chosen, guarded from its first request on. */
async function profile(
  browser: Browser,
  locale: Locale,
  theme: Theme,
): Promise<{ context: BrowserContext; guard: PageGuard; page: Page }> {
  const context = await browser.newContext({ locale: locale === 'vi' ? 'vi-VN' : 'en-US' });
  const guard = await guardContext(context);
  const prefs = JSON.stringify(JSON.stringify({ locale, theme }));
  // the blank page a tab starts with has no storage to write to
  await context.addInitScript(`if (location.protocol === 'http:' && globalThis.localStorage.getItem('mcs.ui.v3') === null) {
    globalThis.localStorage.setItem('mcs.ui.v3', ${prefs});
  }`);
  return { context, guard, page: await context.newPage() };
}

/** Exchanges a single-use code of the app for the session cookie of the context. A failure never repeats the URL. */
async function signIn(page: Page): Promise<void> {
  const url = await running().app.accessUrl();
  const reply = page.waitForResponse((response) => new URL(response.url()).pathname === routes.authExchange.path, {
    timeout: PAGE_MS,
  });
  try {
    await page.goto(url);
  } catch {
    throw new Error('the login page did not load');
  }
  expect((await reply).status(), 'the code is exchanged').toBe(200);
}

/** The `h1` of a page of the matrix: the catalogue name, or for the session page the label the server gives it. */
async function headingOf(entry: PageCase, locale: Locale): Promise<string> {
  if (entry.id !== 'sessionDetail') return entry.heading(locale);
  const reply = await running().app.api().get(`/api/v3/sessions/${running().demo.sessions.F.sessionId}`);
  return routes.getSession.response.parse(reply.json).label;
}

for (const locale of LOCALES) {
  for (const theme of THEMES) {
    test(`every page in ${locale}, ${theme} theme: only the origin of the app is asked`, async ({ browser }) => {
      test.setTimeout(240_000 * PERF);
      const { app: instance, demo: data } = running();
      const { context, guard, page } = await profile(browser, locale, theme);
      try {
        await signIn(page);
        const visited = new Set<string>();
        for (const spec of CONTRACT_PAGES) {
          await test.step(spec.id, async () => {
            const entry = PAGE_MATRIX.find((item) => item.id === spec.route);
            if (entry === undefined) throw new Error(`${spec.id} has no page in the matrix`);
            // the session with subagents, so that the agents tab has a tree to draw
            const path = entry.path.replace(MATRIX_SESSION_ID, data.sessions.F.sessionId);
            await page.goto(`${instance.baseUrl}${path}${spec.query === undefined ? '' : `?${spec.query}`}`);
            const name = await headingOf(entry, locale);
            const h1 =
              // without terminals (not Windows) the Workspace says why it has none, under another heading
              entry.id === 'workspace' && process.platform !== 'win32'
                ? page.getByRole('heading', { level: 1 }).first()
                : page.getByRole('heading', { level: 1, name, exact: true });
            await expect(h1).toBeVisible({ timeout: PAGE_MS });
            await expect(page.locator(spec.content).first()).toBeVisible({ timeout: PAGE_MS });
            await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
            await expect(page.locator('html')).toHaveAttribute('lang', locale);
            visited.add(spec.route);
          });
        }
        expect([...visited].sort(), 'every page of the matrix was opened').toEqual(
          PAGE_MATRIX.map((entry) => entry.id).sort(),
        );

        const foreign = guard.requests.filter((request) => request.origin !== instance.baseUrl);
        expect(
          foreign.filter((request) => !(request.origin === null && request.kind === 'image')),
          'no request leaves the origin',
        ).toEqual([]);
        const loads = guard.requests.filter((request) => request.origin !== null && request.kind !== 'document');
        expect(
          loads.filter((request) => !ALLOWED_PATH.test(request.pathname)),
          'only the assets, the pre-paint script and the API are loaded',
        ).toEqual([]);
        // the recording saw what it has to see: the scripts of the build and a stream of the API
        expect(loads.some((request) => request.kind === 'script')).toBe(true);
        expect(loads.some((request) => request.kind === 'eventsource')).toBe(true);
        const chunks = loads.filter((request) => VI_CHUNK.test(request.pathname));
        if (locale === 'vi') expect(chunks.length, 'the catalogue comes from the origin').toBeGreaterThan(0);
        else expect(chunks, 'English loads no other catalogue').toEqual([]);
        expect(guard.problems, 'no dialog, popup, error or violation').toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
}

/** The directives of a policy, by name. */
function directives(policy: string): Map<string, string> {
  return new Map(
    policy
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .map((part) => {
        const [name = '', ...values] = part.split(' ');
        return [name, values.join(' ')];
      }),
  );
}

test('the page carries the policy of the build and no inline script', async () => {
  const { app: instance } = running();
  const nonces = new Set<string>();
  for (const path of ['/', `/sessions/${randomUUID()}`]) {
    const reply = await httpRequest(instance.port, path, { headers: { Accept: 'text/html' } });
    expect(reply.status).toBe(200);
    const policy = directives(reply.headers['content-security-policy'] ?? '');
    const styles = policy.get('style-src-elem') ?? '';
    const nonce = /^'self' 'nonce-([A-Za-z0-9+/]{22}==)'$/.exec(styles)?.[1] ?? '';
    expect(nonce, `a nonce in style-src-elem of ${path}`).not.toBe('');
    nonces.add(nonce);
    expect(Object.fromEntries(policy)).toEqual({
      'default-src': "'self'",
      'script-src': "'self'",
      'style-src': "'self'",
      'style-src-elem': styles,
      'img-src': "'self' data:",
      'connect-src': `'self' ws://127.0.0.1:${String(instance.port)}`,
      'font-src': "'self'",
      'object-src': "'none'",
      'base-uri': "'none'",
      'frame-ancestors': "'none'",
      'form-action': "'none'",
    });

    const scripts = [...reply.body.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scripts.length, 'the page loads its scripts').toBeGreaterThan(0);
    for (const [, attributes = '', content = ''] of scripts) {
      expect(content.trim(), 'no inline script').toBe('');
      expect(attributes).toMatch(/\ssrc="\/[^/"]/);
    }
    expect(reply.body, 'no inline handler').not.toMatch(/<[a-z][^>]*\son[a-z]+=/i);
    expect(reply.body, 'no absolute URL').not.toMatch(/\b(?:src|href)="(?:https?:)?\/\//i);
  }
  expect(nonces.size, 'a new nonce for every answer').toBe(2);
});

test('an injected script does not run and an injected foreign image is refused and seen', async ({ browser }) => {
  const { app: instance } = running();
  const { context, guard, page } = await profile(browser, 'en', 'light');
  try {
    await page.goto(`${instance.baseUrl}/overview`);
    await expect(
      page.getByRole('heading', { level: 1, name: visibleText('route.overview.title'), exact: true }),
    ).toBeVisible({ timeout: PAGE_MS });
    expect(guard.problems).toEqual([]);

    await page.evaluate(`(() => {
      const script = document.createElement('script');
      script.textContent = 'globalThis.__mcsInline = true';
      document.body.append(script);
      const button = document.createElement('button');
      button.setAttribute('onclick', 'globalThis.__mcsHandler = true');
      document.body.append(button);
      button.click();
      const image = document.createElement('img');
      image.src = 'http://example.invalid/fixture.png';
      document.body.append(image);
    })()`);
    await expect
      .poll(() => guard.violations.map((violation) => violation.directive).sort())
      .toEqual(expect.arrayContaining(['img-src', 'script-src-attr', 'script-src-elem']));
    expect(await page.evaluate('[globalThis.__mcsInline, globalThis.__mcsHandler]')).toEqual([undefined, undefined]);
    expect(guard.problems.join('\n'), 'the guard of the walk would have failed').toContain(
      'img-src blocked http://example.invalid/fixture.png',
    );
  } finally {
    await context.close();
  }
});
