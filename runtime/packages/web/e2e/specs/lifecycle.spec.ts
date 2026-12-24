// CAW-170 (V4 WP-71): the lifecycle of 04 11.4 in a real browser against real instances started through the CLI, on the demo data
// of the testkit. One serial story: start, the Overview, a real hook delivery, the session, both searches, the tokens, a stop and
// a start under an open page, a second instance next to the first, a broken hook spool, then a tour of the remaining pages. The
// step names carry the numbers of 04 11.4. Hook payloads go through the real handler only (`runHookHandler`); the malformed spool
// lines are appended as raw text. No settings file is written. Every text a user reads comes from the catalogue (`visibleText`),
// every expected figure from the demo builder or from the answer of the server, and there is no sleep.
import { appendFileSync, chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Locator, type Page } from '@playwright/test';
import { routes, type ActivityEvent } from '@mcs/shared';
import { SPOOL_SEGMENT_RE, spoolSegmentName } from '@mcs/shared/protocol';
import { TranscriptBuilder, hookPayload, type DemoLetter } from '@mcs/testkit';

import { startE2eInstance, type E2eInstance } from '../support/instance.ts';
import { exactNumber, visibleText, wholeText } from '../support/text.ts';

/** Time budgets are multiplied by this on a slow machine (05 4.6). */
const PERF = Math.max(1, Number(process.env['MCS_PERF_FACTOR'] ?? '1') || 1);

/** A page or a transcript import on a loaded machine; used where the design names no budget. */
const PAGE_MS = 30_000 * PERF;

/** How long a broken spool may take to show as degraded ingestion (04 11.4 step 14). */
const DEGRADED_MS = 10_000 * PERF;

/**
 * How long until the rejected lines are all counted: the server counts them with its queries over the last hour, which it
 * repeats at most every 30 s (`SLOW_QUERY_CACHE_MS` of `health/ingest-health.ts`).
 */
const COUNTED_MS = 50_000 * PERF;

const HOOK_COMMAND = 'FIXTURE build step A';
const HOOK_TOOL_USE = 'toolu_FIXTURE_e2e_4';
const STOPPED_COMMAND = 'FIXTURE written while stopped';
const OTHER_COMMAND = 'FIXTURE build step B of the second instance';
const OTHER_TOOL_USE = 'toolu_FIXTURE_e2e_12';
const SEARCH_TEXT = 'FIXTURE checkout';
const SEARCH_WORD = 'checkout';

const LETTERS: readonly DemoLetter[] = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

let first: E2eInstance | undefined;
let second: E2eInstance | undefined;

test.afterAll(async () => {
  // the second instance shares the state folder of the first, so it stops first
  const failures: unknown[] = [];
  for (const instance of [second, first]) {
    try {
      await instance?.stop();
    } catch (error) {
      failures.push(error);
    }
  }
  second = undefined;
  first = undefined;
  expect(failures, 'every instance stopped, its port closed and its temp tree removed').toEqual([]);
});

interface ConsoleRules {
  /** The instance is being stopped: requests of the page fail at the network level. */
  outage: boolean;
  /** A session id the page was told to open although the instance does not have it. */
  foreignId: string | null;
}

function watchConsole(page: Page, name: string, rules: ConsoleRules, problems: string[]): void {
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    const { url } = message.location();
    if (rules.outage && text.includes('net::ERR_')) return;
    if (rules.foreignId !== null && url.includes(rules.foreignId) && text.includes('404')) return;
    problems.push(`${name} console.error: ${text} @ ${url}`);
  });
  page.on('pageerror', (error) => {
    problems.push(`${name} uncaught: ${error.message}`);
  });
}

function liveControl(page: Page): Locator {
  return page.getByRole('banner').locator('[data-connection]');
}

async function openPage(page: Page, instance: E2eInstance, path: string, heading: string): Promise<void> {
  await page.goto(`${instance.baseUrl}${path}`);
  await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible({ timeout: PAGE_MS });
}

async function eventsOf(instance: E2eInstance, toolUseId: string): Promise<ActivityEvent[]> {
  const body = routes.listEvents.response.parse(await instance.getJson(`${routes.listEvents.path}?limit=200`));
  return body.items.filter((event) => event.toolUseId === toolUseId && event.type === 'tool.call');
}

async function sessionOf(instance: E2eInstance, id: string) {
  return routes.getSession.response.parse(await instance.getJson(`/api/v3/sessions/${id}`));
}

/** The rows of the activity feed that show this text. */
function activityRows(page: Page, text: string): Locator {
  return page.locator('li[id^="ev-"]').filter({ hasText: text });
}

/** One more open tool call at the end of a transcript, as Claude Code would append it; returns the token usage it adds. */
function appendToolCall(
  instance: E2eInstance,
  letter: DemoLetter,
  call: { seed: string; toolUseId: string; command: string },
): { input: number; output: number; cacheCreation: number; cacheRead: number } {
  const session = instance.demo.sessions[letter];
  // a seed of its own: the record ids must not repeat those the file already has
  const builder = new TranscriptBuilder({
    sessionId: session.sessionId,
    cwd: instance.repo,
    startMs: Date.now(),
    uuidSeed: call.seed,
  });
  builder.toolUse('Bash', { command: call.command }, { id: call.toolUseId, messageId: `msg_${call.seed}` });
  builder.appendTo(session.transcriptPath, 0);
  return builder.usageTotals();
}

/** The `dd` of the `dt` with this label, inside `scope`. */
function factValue(scope: Locator, label: string): Locator {
  return scope
    .getByRole('term')
    .filter({ hasText: wholeText(label) })
    .locator('xpath=following-sibling::dd[1]');
}

/** The newest spool segment of a workspace. */
function newestSegment(spool: string): string {
  const name = readdirSync(spool)
    .filter((entry) => SPOOL_SEGMENT_RE.test(entry))
    .sort()
    .at(-1);
  if (name === undefined) throw new Error('the spool of the instance has no segment');
  return join(spool, name);
}

/** The row of a transcript that holds the focus. */
function focusedRow(page: Page): Locator {
  return page.locator('li[data-row-key]:focus');
}

test.describe.serial('the lifecycle of the monitor in a browser', () => {
  test('two instances, from the start to a broken hook spool', async ({ context, page }) => {
    test.setTimeout(600_000 * PERF);
    const rules: ConsoleRules = { outage: false, foreignId: null };
    const problems: string[] = [];
    watchConsole(page, 'first', rules, problems);

    const a = await test.step('1: build the demo, init the task and enable hooks', async () => {
      first = await startE2eInstance({ slug: 'e2e-a', hooks: true });
      const file: unknown = JSON.parse(readFileSync(join(first.workspace, 'instance.json'), 'utf8'));
      expect(file).toMatchObject({
        instanceId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        hooks: { enabled: true },
      });
      return first;
    });
    const { sessions, expected } = a.demo;
    const instanceInfo = routes.instance.response.parse(await a.getJson(routes.instance.path));

    await test.step('2: the instance runs, answers health and has its route', async () => {
      const state: unknown = JSON.parse(readFileSync(join(a.workspace, 'state.json'), 'utf8'));
      expect(state).toMatchObject({ port: a.port });
      await a.getJson(routes.health.path);
      const route: unknown = JSON.parse(
        readFileSync(join(a.mcsHome, 'routes', `${instanceInfo.instanceId}.json`), 'utf8'),
      );
      expect(route).toMatchObject({ stoppedAt: null });
      await a.settle(LETTERS.map((letter) => sessions[letter].sessionId));
    });

    await test.step('3: the start page is the Overview, live, with the figures of the demo', async () => {
      await page.goto(`${a.baseUrl}/`);
      await expect(page).toHaveURL(`${a.baseUrl}/overview`);
      await expect(
        page.getByRole('heading', { level: 1, name: visibleText('route.overview.title'), exact: true }),
      ).toBeVisible({ timeout: PAGE_MS });
      const live = liveControl(page);
      await expect(live).toHaveAttribute('data-connection', 'live', { timeout: 5_000 * PERF });
      await expect(page.locator('[data-connection]')).toHaveCount(1);
      await expect(async () => {
        const health = routes.health.response.parse(await a.getJson(routes.health.path));
        await expect(live).toHaveAttribute('data-ingestion', health.ingestion.status, { timeout: 1_000 });
      }).toPass({ timeout: PAGE_MS });

      const overview = routes.overview.response.parse(await a.getJson(routes.overview.path));
      await expect(page.locator('[data-metric]'), 'no tile the server did not return').toHaveCount(
        overview.metrics.length,
      );
      for (const metric of overview.metrics) {
        await expect(page.locator(`[data-metric="${metric.key}"]`), `one tile for ${metric.key}`).toHaveCount(1);
      }
      for (const metric of overview.metrics.filter((item) => item.value === null)) {
        await expect(page.locator(`[data-metric="${metric.key}"]`), `${metric.key} has no value`).toContainText(
          visibleText('common.notAvailable'),
        );
      }

      const letters = LETTERS.map((letter) => expected[letter]);
      const sum = (field: 'input' | 'output' | 'cacheCreation' | 'cacheRead'): number =>
        letters.reduce((total, item) => total + item.usage[field], 0);
      const tokens = {
        'tokens.input': sum('input'),
        'tokens.output': sum('output'),
        'tokens.cache_creation': sum('cacheCreation'),
        'tokens.cache_read': sum('cacheRead'),
        'tokens.input_new': sum('input') + sum('cacheCreation'),
      };
      for (const [key, value] of Object.entries(tokens)) {
        await expect(
          page.locator(`[data-metric="${key}"]`).getByTitle(exactNumber(value), { exact: true }),
          `${key} of the demo`,
        ).toHaveCount(1);
      }

      const count = (holds: (item: (typeof letters)[number]) => boolean): number => letters.filter(holds).length;
      const strip = page.getByRole('list', { name: visibleText('attention.label') });
      const attention = [
        ['attention.working', count((item) => item.active)],
        ['attention.errors', count((item) => item.errors > 0)],
        ['attention.needs', count((item) => item.lifecycle === 'waiting_input')],
        ['attention.ready', 0],
      ] as const;
      for (const [key, value] of attention) {
        const label = visibleText(key);
        await expect(strip.getByRole('link', { name: new RegExp(`^${String(value)}\\s*${label}$`) })).toBeVisible();
      }
    });

    let cToolCalls = 0;
    const appended = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 };
    const add = (usage: typeof appended): void => {
      appended.input += usage.input;
      appended.output += usage.output;
      appended.cacheCreation += usage.cacheCreation;
      appended.cacheRead += usage.cacheRead;
    };

    await test.step('4: a real hook delivery, then the transcript record of the same call', async () => {
      await openPage(page, a, '/activity', visibleText('route.activity.title'));
      await expect(liveControl(page)).toHaveAttribute('data-connection', 'live', { timeout: PAGE_MS });
      await expect(page.locator('li[id^="ev-"]').first()).toBeVisible({ timeout: PAGE_MS });
      await page.evaluate("globalThis.__mcsMarker = 'same-document'");

      const c = sessions.C;
      const result = await a.deliver(
        hookPayload(
          'PreToolUse',
          { sessionId: c.sessionId, cwd: a.repo, transcriptPath: c.transcriptPath },
          { tool_name: 'Bash', tool_use_id: HOOK_TOOL_USE, tool_input: { command: HOOK_COMMAND } },
        ),
      );
      expect({ code: result.code, stdout: result.stdout, stderr: result.stderr }).toEqual({
        code: 0,
        stdout: '',
        stderr: '',
      });
      add(appendToolCall(a, 'C', { seed: 'e2e_4', toolUseId: HOOK_TOOL_USE, command: HOOK_COMMAND }));
    });

    let eventId = 0;
    await test.step('5: the call shows on the Activity page once, with both sources, without a reload', async () => {
      await expect(activityRows(page, HOOK_COMMAND)).toHaveCount(1, { timeout: 3_000 * PERF });
      await expect
        .poll(async () => (await eventsOf(a, HOOK_TOOL_USE)).map((event) => event.sources), { timeout: PAGE_MS })
        .toEqual([['hook', 'transcript']]);
      const [event] = await eventsOf(a, HOOK_TOOL_USE);
      eventId = event?.id ?? 0;
      // The row that appeared is that merged event. It appeared from the hook alone, and the feed only appends: its source tags
      // are read after a reload (step 10).
      const row = page.locator(`#ev-${String(eventId)}`);
      await expect(row.getByText(visibleText('activity.source.hook'), { exact: true })).toBeVisible();
      await expect(activityRows(page, HOOK_COMMAND)).toHaveCount(1);
      expect(await page.evaluate('globalThis.__mcsMarker')).toBe('same-document');
    });

    await test.step('6: the session shows its state, the evidence behind it and the pending tool', async () => {
      await page
        .locator(`#ev-${String(eventId)}`)
        .getByRole('link')
        .click();
      const detail = await sessionOf(a, sessions.C.sessionId);
      cToolCalls = detail.toolCallCount;
      await expect(page.getByRole('heading', { level: 1, name: detail.label, exact: true })).toBeVisible({
        timeout: PAGE_MS,
      });
      const header = page
        .getByRole('main')
        .locator('header')
        .filter({ has: page.getByRole('heading', { level: 1 }) });
      const badge = header.locator('[data-state]').first();
      await expect(badge).toHaveAttribute('data-state', /^(waiting_tool|working)$/);
      const state = (await badge.getAttribute('data-state')) === 'working' ? 'working' : 'waiting_tool';
      await expect(header).toContainText(visibleText(`state.${state}.label`));

      await header.getByRole('button', { name: visibleText('detail.evidence'), exact: true }).click();
      const evidence = page.getByRole('dialog', { name: visibleText('detail.evidence.panel') });
      await expect(evidence.getByRole('listitem')).toHaveCount(detail.state.evidence.length);
      expect(detail.state.evidence.length, 'the server gave evidence for the state').toBeGreaterThan(0);
      await page.keyboard.press('Escape');

      const pending = page.locator('li[data-row-key]').filter({ hasText: HOOK_COMMAND });
      await expect(pending).toHaveCount(1, { timeout: PAGE_MS });
      await expect(pending.locator('summary')).toContainText(visibleText('transcript.tool.status.active'));
    });

    await test.step('7: the search of the session and the search of the instance find the phrase', async () => {
      const b = sessions.B.sessionId;
      const detail = await sessionOf(a, b);
      await openPage(page, a, `/sessions/${b}`, detail.label);
      await expect(page.locator('li[data-row-key]').first()).toBeVisible({ timeout: PAGE_MS });
      const box = page.getByRole('searchbox', { name: visibleText('transcript.toolbar.search') });
      await box.fill(SEARCH_TEXT);
      const [reply] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === routes.searchTranscript.path),
        box.press('Enter'),
      ]);
      const inSession = routes.searchTranscript.response.parse(await reply.json());
      expect(inSession.matches.length, 'session B holds the phrase').toBeGreaterThan(0);
      const results = page.getByRole('region', { name: visibleText('transcript.search.region') });
      await expect(results).toContainText(inSession.coverage.note);
      await expect(results.getByText(visibleText('transcript.search.incomplete'))).toHaveCount(
        inSession.complete ? 0 : 1,
      );
      const index = inSession.matches[0]?.i ?? -1;
      const jumps = results.getByRole('button', {
        name: visibleText('transcript.search.jumpTo', { index: String(index) }),
        exact: true,
      });
      await jumps.first().click();
      await expect(focusedRow(page)).toContainText(SEARCH_WORD);

      await openPage(page, a, '/search', visibleText('route.search.title'));
      await page.getByRole('searchbox', { name: visibleText('search.form.query') }).fill(SEARCH_TEXT);
      const [answer] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === routes.searchTranscripts.path),
        page.getByRole('button', { name: visibleText('search.form.submit'), exact: true }).click(),
      ]);
      const inInstance = routes.searchTranscripts.response.parse(await answer.json());
      expect([...new Set(inInstance.matches.map((match) => match.sessionId))]).toEqual([b]);
      const found = page.getByRole('region', { name: visibleText('search.results.label') });
      await expect(found.getByRole('link', { name: detail.label, exact: true })).toBeVisible();
      const coverage = page.getByRole('region', { name: visibleText('search.coverage.title') });
      await expect(coverage).toContainText(inInstance.coverage.note);
      await expect(coverage.getByText(visibleText('search.coverage.incomplete'))).toHaveCount(
        inInstance.coverage.complete ? 0 : 1,
      );
      await found.getByRole('listitem').first().getByRole('link').click();
      await expect(page).toHaveURL(new RegExp(`/sessions/${b}`));
      await expect(focusedRow(page)).toContainText(SEARCH_WORD, { timeout: PAGE_MS });
    });

    await test.step('8: the Tokens tab equals the usage of the demo, subagents counted once', async () => {
      for (const letter of ['A', 'F'] as const) {
        const id = sessions[letter].sessionId;
        const detail = await sessionOf(a, id);
        await openPage(page, a, `/sessions/${id}?tab=tokens`, detail.label);
        const region = page.getByRole('region', { name: visibleText('tabs.tokens.region') });
        const total = region.getByRole('row').filter({ hasText: visibleText('tabs.tokens.total') });
        await expect(total).toHaveCount(1, { timeout: PAGE_MS });
        const headers = (await region.getByRole('columnheader').allInnerTexts()).map((text) => text.trim());
        const { usage } = expected[letter];
        const columns = [
          ['tokens.output', usage.output],
          ['tokens.input', usage.input],
          ['tokens.cacheWrite', usage.cacheCreation],
          ['tokens.cacheRead', usage.cacheRead],
        ] as const;
        for (const [key, value] of columns) {
          const column = headers.findIndex((text) => text.startsWith(visibleText(key)));
          expect(column, `the table has the column of ${key}`).toBeGreaterThanOrEqual(0);
          await expect(
            total.locator('th, td').nth(column).getByTitle(exactNumber(value), { exact: true }),
            `${key} of session ${letter}`,
          ).toHaveCount(1);
        }
      }
    });

    const epochOf = async (): Promise<string> =>
      routes.health.response.parse(await a.getJson(routes.health.path)).epoch;

    await test.step('9: a stop loses the connection and keeps the data; a start resyncs', async () => {
      await openPage(page, a, '/activity', visibleText('route.activity.title'));
      const live = liveControl(page);
      await expect(live).toHaveAttribute('data-connection', 'live', { timeout: PAGE_MS });
      await expect(activityRows(page, HOOK_COMMAND)).toHaveCount(1, { timeout: PAGE_MS });
      await page.evaluate("globalThis.__mcsMarker = 'same-document'");
      const epochBefore = await epochOf();

      rules.outage = true;
      await a.halt();
      await expect(live).toHaveAttribute('data-connection', 'offline', {
        timeout: (instanceInfo.staleAfterMs + 2_000) * PERF,
      });
      await expect(live).toContainText(visibleText('live.bar.lost'));
      await expect(page.locator('[data-stale="true"]').first()).toBeVisible({ timeout: PAGE_MS });
      await expect(activityRows(page, HOOK_COMMAND)).toHaveCount(1);

      add(appendToolCall(a, 'C', { seed: 'e2e_9', toolUseId: 'toolu_FIXTURE_e2e_9', command: STOPPED_COMMAND }));
      await a.start();
      await expect(live).toHaveAttribute('data-connection', 'live', { timeout: 2 * PAGE_MS });
      expect(await epochOf(), 'a new start is a new epoch').not.toBe(epochBefore);
      // the second evaluation of the new process: without it the health stays what it was at the start, whatever happens
      await expect
        .poll(
          async () => {
            const report = routes.healthIngest.response.parse(await a.getJson(routes.healthIngest.path));
            return report.evaluatedAt - report.runtime.startedAt;
          },
          { message: 'the ingestion health is evaluated again after the start', timeout: 20_000 * PERF },
        )
        .toBeGreaterThan(4_000);
      await expect(activityRows(page, STOPPED_COMMAND)).toHaveCount(1, { timeout: PAGE_MS });
      await expect(page.locator('[data-stale="true"]')).toHaveCount(0, { timeout: PAGE_MS });
      await live.getByRole('button').click();
      await expect(
        page.getByText(visibleText('live.stream.reset', { reason: 'epoch_changed' }), { exact: true }),
        'the stream told the page to reload its data because the epoch changed',
      ).toBeVisible();
      await page.keyboard.press('Escape');
      expect(await page.evaluate('globalThis.__mcsMarker')).toBe('same-document');
      rules.outage = false;
    });

    await test.step('10: a reload keeps the event and the state', async () => {
      await page.reload();
      await expect(activityRows(page, HOOK_COMMAND)).toHaveCount(1, { timeout: PAGE_MS });
      const row = page.locator(`#ev-${String(eventId)}`);
      for (const source of ['activity.source.hook', 'activity.source.transcript'] as const) {
        await expect(row.getByText(visibleText(source), { exact: true })).toBeVisible();
      }
      expect(await eventsOf(a, HOOK_TOOL_USE)).toHaveLength(1);
      const detail = await sessionOf(a, sessions.C.sessionId);
      // the call written while the instance was stopped, and nothing else
      expect(detail.toolCallCount).toBe(cToolCalls + 1);
      expect(['waiting_tool', 'working']).toContain(detail.state.state);
    });

    const otherPage = await context.newPage();
    watchConsole(otherPage, 'second', rules, problems);

    const b = await test.step('11: a second instance lists only its own sessions', async () => {
      second = await startE2eInstance({ slug: 'e2e-b', hooks: true, mcsHome: a.mcsHome });
      const own = LETTERS.map((letter) => second?.demo.sessions[letter].sessionId ?? '');
      await second.settle(own);
      const list = routes.listSessions.response.parse(await second.getJson(`${routes.listSessions.path}?limit=100`));
      expect(list.items.map((item) => item.id).sort()).toEqual(own.sort());

      await openPage(otherPage, second, '/sessions', visibleText('route.sessions.title'));
      const table = otherPage.getByRole('table', { name: visibleText('sessions.table.caption') });
      await expect(table.locator('tbody').getByRole('row')).toHaveCount(own.length, { timeout: PAGE_MS });
      for (const letter of LETTERS) {
        await expect(otherPage.locator(`a[href^="/sessions/${sessions[letter].sessionId}"]`)).toHaveCount(0);
      }

      rules.foreignId = sessions.C.sessionId;
      await otherPage.goto(`${second.baseUrl}/sessions/${sessions.C.sessionId}`);
      await expect(otherPage.getByText(visibleText('error.sessionNotFound'))).toBeVisible({ timeout: PAGE_MS });
      return second;
    });

    await test.step('12: a hook for the second instance does not reach the first', async () => {
      const c = b.demo.sessions.C;
      const result = await b.deliver(
        hookPayload(
          'PreToolUse',
          { sessionId: c.sessionId, cwd: b.repo, transcriptPath: c.transcriptPath },
          { tool_name: 'Bash', tool_use_id: OTHER_TOOL_USE, tool_input: { command: OTHER_COMMAND } },
        ),
      );
      expect(result.code).toBe(0);
      // the positive control: once the second instance has it, the handler has routed it
      await expect.poll(async () => (await eventsOf(b, OTHER_TOOL_USE)).length, { timeout: PAGE_MS }).toBe(1);
      expect(await eventsOf(a, OTHER_TOOL_USE)).toEqual([]);
      const spool = join(a.workspace, 'data', 'spool');
      for (const name of readdirSync(spool)) {
        expect(readFileSync(join(spool, name), 'utf8'), `spool file ${name}`).not.toContain(c.sessionId);
      }
      await expect(activityRows(page, OTHER_COMMAND)).toHaveCount(0);

      const otherInfo = routes.instance.response.parse(await b.getJson(routes.instance.path));
      expect(otherInfo.instanceId).not.toBe(instanceInfo.instanceId);
      for (const [shown, instance, id] of [
        [page, a, instanceInfo.instanceId],
        [otherPage, b, otherInfo.instanceId],
      ] as const) {
        await openPage(shown, instance, '/settings?section=about', visibleText('route.settings.title'));
        await expect(factValue(shown.getByRole('main'), visibleText('settings.about.instanceId'))).toHaveText(id, {
          timeout: PAGE_MS,
        });
      }
    });

    await test.step('13: broken spool lines and a segment the handler cannot write', async () => {
      await openPage(page, a, '/overview', visibleText('route.overview.title'));
      await expect(liveControl(page)).toHaveAttribute('data-connection', 'live', { timeout: PAGE_MS });
      const spool = join(a.workspace, 'data', 'spool');
      appendFileSync(newestSegment(spool), `${'FIXTURE not json\n'.repeat(3)}${'{"v":1}\n'.repeat(2)}`);

      // this hour and the next, so that a change of the hour cannot let the write succeed
      const segments = [Date.now(), Date.now() + 3_600_000].map((at) => join(spool, spoolSegmentName(at)));
      for (const segment of segments) if (!existsSync(segment)) writeFileSync(segment, '');
      try {
        for (const segment of segments) chmodSync(segment, 0o444);
        const c = sessions.C;
        const result = await a.deliver(
          hookPayload(
            'Notification',
            { sessionId: c.sessionId, cwd: a.repo, transcriptPath: c.transcriptPath },
            { message: 'FIXTURE ping', notification_type: 'idle_prompt' },
          ),
        );
        expect(result.code, 'the handler never fails the provider').toBe(0);
      } finally {
        for (const segment of segments) chmodSync(segment, 0o644);
      }
      const log = readFileSync(join(a.mcsHome, 'logs', 'hook-handler.jsonl'), 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line): unknown => JSON.parse(line));
      expect(log).toContainEqual(
        expect.objectContaining({ code: 'SPOOL_WRITE_FAILED', instanceId: instanceInfo.instanceId }),
      );
    });

    await test.step('14: ingestion is degraded while the connection stays live', async () => {
      const live = liveControl(page);
      await expect(live).toHaveAttribute('data-ingestion', 'degraded', { timeout: DEGRADED_MS });
      await expect
        .poll(async () => routes.health.response.parse(await a.getJson(routes.health.path)).ingestion.reasons, {
          timeout: DEGRADED_MS,
        })
        .toContain('HOOKS_FAILING');
      await expect(live).toHaveAttribute('data-connection', 'live');

      await openPage(page, a, '/settings?section=health', visibleText('route.settings.title'));
      await expect(page.getByText(visibleText('settings.health.reason.HOOKS_FAILING'))).toBeVisible({
        timeout: DEGRADED_MS,
      });
      const hooks = page
        .getByRole('heading', { level: 4, name: visibleText('settings.health.hooks'), exact: true })
        .locator('xpath=..');
      await expect
        .poll(async () => Number(await factValue(hooks, visibleText('settings.health.errorsHour')).innerText()), {
          message: 'the five rejected lines and the failed write are counted',
          timeout: COUNTED_MS,
        })
        .toBeGreaterThanOrEqual(5);
      await expect(liveControl(page)).toHaveAttribute('data-connection', 'live');
    });

    await test.step('15: the other pages show the same data and log no error', async () => {
      await openPage(page, a, '/analytics', visibleText('route.analytics.title'));
      const totals = page.getByRole('list', { name: visibleText('analytics.totals.label') });
      const sum = (field: 'input' | 'output' | 'cacheCreation' | 'cacheRead'): number =>
        LETTERS.reduce((all, letter) => all + expected[letter].usage[field], appended[field]);
      const figures = {
        output: sum('output'),
        inputNew: sum('input') + sum('cacheCreation'),
        cacheRead: sum('cacheRead'),
      };
      for (const [tile, value] of Object.entries(figures)) {
        await expect(
          totals.locator(`[data-tile="${tile}"]`).getByTitle(exactNumber(value), { exact: true }),
          `analytics figure ${tile}`,
        ).toHaveCount(1, { timeout: PAGE_MS });
      }

      // Only the page itself: no production code calls `deriveWorkItems`, so the board stays empty whatever is declared (the
      // declared items of this step of the ticket wait for that fix).
      await openPage(page, a, '/tasks', visibleText('route.tasks.title'));

      await openPage(page, a, '/settings?section=config', visibleText('route.settings.title'));
      await expect(factValue(page.getByRole('main'), visibleText('settings.config.port'))).toHaveText(String(a.port), {
        timeout: PAGE_MS,
      });
      const row = page
        .getByRole('table', { name: visibleText('settings.config.caption') })
        .getByRole('row')
        .filter({ has: page.getByText('port', { exact: true }) });
      await expect(row).toContainText(String(a.port));
      await expect(row.locator('[data-source]')).toHaveCount(1);

      await openPage(page, a, '/sessions', visibleText('route.sessions.title'));
      await expect(
        page
          .getByRole('table', { name: visibleText('sessions.table.caption') })
          .locator('tbody')
          .getByRole('row'),
      ).toHaveCount(LETTERS.length, { timeout: PAGE_MS });

      await openPage(page, a, '/no-such-page', visibleText('notFound.title'));
      expect(problems).toEqual([]);
    });
  });
});
