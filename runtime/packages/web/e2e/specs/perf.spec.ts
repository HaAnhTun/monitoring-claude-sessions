// CAW-170 (V4 WP-71): the render cost of a long transcript (04 open item O-2). One session with 2,000 transcript rows, built with
// the testkit and served by a real instance. The page loads a tail of the transcript and the rest with "Load older", so the spec
// measures both: the open (from the response of the navigation to the newest rows painted) and the growth of the window to
// 2,000 rows (from each transcript response to its rows painted), each with the longest task of the page. The budget of O-2 is
// 300 ms, multiplied by `MCS_PERF_FACTOR` (default 1). The figures go to `test-results/perf.json` and to the console. A miss is
// a change request to the web area, never a larger budget.
import { mkdirSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, totalmem } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';
import type { SessionSpec, TranscriptBuilder } from '@mcs/testkit';

import { startE2eInstance, type E2eInstance } from '../support/instance.ts';
import { visibleText } from '../support/text.ts';

const PERF = Math.max(1, Number(process.env['MCS_PERF_FACTOR'] ?? '1') || 1);
const BUDGET_MS = 300 * PERF;

const SESSION_ID = '7e7e7e7e-0000-4000-8000-000000000001';
const PAIRS = 1_000;
const ROWS = 2 * PAIRS;
/** The entries of one transcript request of the page. */
const PAGE_ROWS = 250;

/** Each prompt and each answer is one row. */
function longSession(b: TranscriptBuilder): void {
  for (let n = 0; n < PAIRS; n += 1) {
    b.user(`FIXTURE perf prompt ${String(n)}: check module ${String(n)} and report`);
    b.assistant({ messageId: `msg_fixture_perf_${String(n)}`, text: `FIXTURE perf answer ${String(n)}: **checked**.` });
  }
}

function sessionSpec(at: { repo: string; project: string; nowMs: number }): SessionSpec[] {
  return [
    {
      id: SESSION_ID,
      project: at.project,
      cwd: at.repo,
      build: longSession,
      mtimeAgeMs: 60_000,
      startMs: at.nowMs - 60_000 - ROWS * 1000,
    },
  ];
}

/**
 * Runs in the page before its scripts (a string: this project has no DOM types). It records the longest task, and `watch(n)`
 * resolves with the time of the paint that first shows at least `n` rows.
 */
const PROBE = `(() => {
  const probe = { longest: 0, painted: 0 };
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) probe.longest = Math.max(probe.longest, entry.duration);
  }).observe({ type: 'longtask', buffered: true });
  probe.watch = (rows) => {
    probe.painted = 0;
    const seen = () => {
      if (document.querySelectorAll('li[data-row-key]').length < rows) return false;
      observer.disconnect();
      requestAnimationFrame(() => setTimeout(() => { probe.painted = performance.now(); }, 0));
      return true;
    };
    const observer = new MutationObserver(seen);
    if (!seen()) observer.observe(document, { childList: true, subtree: true });
  };
  window.__mcsPerf = probe;
  probe.watch(${String(PAGE_ROWS)});
})()`;

let instance: E2eInstance | undefined;

test.afterAll(async () => {
  await instance?.stop();
  instance = undefined;
});

test('a transcript of 2,000 rows renders within the budget of O-2', async ({ page }) => {
  test.setTimeout(300_000 * PERF);
  const running = await startE2eInstance({ slug: 'e2e-perf', letters: [], sessions: sessionSpec });
  instance = running;
  await running.settle([SESSION_ID]);
  await page.addInitScript(PROBE);

  const painted = async (): Promise<number> => {
    await expect.poll(() => page.evaluate<number>('window.__mcsPerf.painted'), { timeout: 60_000 }).toBeGreaterThan(0);
    return page.evaluate<number>('window.__mcsPerf.painted');
  };
  const longestTask = (): Promise<number> => page.evaluate<number>('window.__mcsPerf.longest');
  const transcriptResponseEnd = (): Promise<number> =>
    page.evaluate<number>(
      "performance.getEntriesByType('resource').filter((e) => e.name.includes('/transcript?')).at(-1).responseEnd",
    );
  const rows = page.locator('li[data-row-key]');

  const open = await test.step('open the Transcript tab', async () => {
    await page.goto(`${running.baseUrl}/sessions/${SESSION_ID}`);
    const at = await painted();
    await expect(rows).toHaveCount(PAGE_ROWS);
    const response = await page.evaluate<number>("performance.getEntriesByType('navigation')[0].responseEnd");
    // Reported, not asserted: the part after the data arrived, which is the render of the rows. The rest of `ms` is the start of
    // the application (scripts, the lazy route chunks and the requests before the transcript one).
    const data = await transcriptResponseEnd();
    return { rows: PAGE_ROWS, ms: at - response, fromTranscriptMs: at - data, longestTaskMs: await longestTask() };
  });

  const growth: { rows: number; ms: number; longestTaskMs: number }[] = [];
  await test.step('grow the window to 2,000 rows with Load older', async () => {
    const older = page.getByRole('button', { name: visibleText('transcript.loadOlder'), exact: true });
    for (let count = 2 * PAGE_ROWS; count <= ROWS; count += PAGE_ROWS) {
      await page.evaluate(
        `window.__mcsPerf.longest = 0; performance.clearResourceTimings(); window.__mcsPerf.watch(${String(count)})`,
      );
      await older.click();
      const at = await painted();
      await expect(rows).toHaveCount(count);
      growth.push({ rows: count, ms: at - (await transcriptResponseEnd()), longestTaskMs: await longestTask() });
    }
    await expect(older).toHaveCount(0);
  });

  const full = growth.at(-1);
  if (full === undefined) throw new Error('the window did not grow');
  const figures = {
    budgetMs: BUDGET_MS,
    perfFactor: PERF,
    machine: {
      platform: platform(),
      arch: arch(),
      logicalCpus: cpus().length,
      memoryGiB: Math.round(totalmem() / 1024 ** 3),
    },
    open: {
      rows: open.rows,
      ms: Math.round(open.ms),
      fromTranscriptMs: Math.round(open.fromTranscriptMs),
      longestTaskMs: Math.round(open.longestTaskMs),
    },
    growth: growth.map((step) => ({
      rows: step.rows,
      ms: Math.round(step.ms),
      longestTaskMs: Math.round(step.longestTaskMs),
    })),
  };
  const folder = join(import.meta.dirname, '..', 'test-results');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'perf.json'), `${JSON.stringify(figures, null, 2)}\n`);
  process.stdout.write(`O-2 figures: ${JSON.stringify(figures)}\n`);

  expect.soft(open.ms, 'open: navigation response to the newest rows painted').toBeLessThanOrEqual(BUDGET_MS);
  expect.soft(open.longestTaskMs, 'open: longest task').toBeLessThanOrEqual(BUDGET_MS);
  expect.soft(full.ms, 'window of 2,000 rows: transcript response to rows painted').toBeLessThanOrEqual(BUDGET_MS);
  expect
    .soft(Math.max(...growth.map((step) => step.longestTaskMs)), 'growth of the window: longest task')
    .toBeLessThanOrEqual(BUDGET_MS);
});
