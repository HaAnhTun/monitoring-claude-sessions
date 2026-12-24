// CAW-171 (V4 WP-126), UI-I13 (04 11.4): with follow off, the row a person reads stays where it is while 50 records arrive. It is
// measured in a real browser on demo E (the long run), newest first and oldest first, with every kind shown and with filters on,
// and across the change of a filter. No component test can prove it: the offsets only exist with real layout.
import { expect, test, type Page } from '@playwright/test';
import { TranscriptBuilder } from '@mcs/testkit';

import { startE2eInstance, type E2eInstance } from '../support/instance.ts';
import { visibleText, wholeText } from '../support/text.ts';

const PERF = Math.max(1, Number(process.env['MCS_PERF_FACTOR'] ?? '1') || 1);
const PAGE_MS = 30_000 * PERF;
/** How far the row may move, in CSS pixels. */
const DRIFT_PX = 2;

let instance: E2eInstance | undefined;

test.beforeAll(async () => {
  instance = await startE2eInstance({ slug: 'e2e-anchor', letters: ['E'] });
  await instance.settle([instance.demo.sessions.E.sessionId]);
});

test.afterAll(async () => {
  await instance?.stop();
  instance = undefined;
});

function running(): E2eInstance {
  if (instance === undefined) throw new Error('the instance of the anchor spec did not start');
  return instance;
}

interface Place {
  key: string;
  top: number;
}

/** Two frames: the layout of the last change is done, and the viewer has taken the new anchor. */
async function painted(page: Page): Promise<void> {
  await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
}

/** The first transcript row a person sees in the list, and its offset from the top of the window. */
async function firstVisible(page: Page): Promise<Place> {
  return page.evaluate<Place>(`(() => {
    const scroller = document.querySelector('.tv-scroller');
    const edge = scroller.getBoundingClientRect().top;
    for (const row of scroller.querySelectorAll('[data-row-key]:not([hidden])')) {
      const box = row.getBoundingClientRect();
      if (box.bottom > edge) return { key: row.dataset.rowKey, top: box.top };
    }
    return { key: '', top: 0 };
  })()`);
}

async function topOf(page: Page, key: string): Promise<number> {
  const box = await page.locator(`li[data-row-key="${key}"]`).boundingBox();
  if (box === null) throw new Error(`the row ${key} is not drawn`);
  return box.y;
}

/** Waits until the row has been at one place for two looks in a row, so that no late layout is measured as drift. */
async function settled(page: Page): Promise<Place> {
  let previous: Place = { key: '', top: Number.NaN };
  await expect(async () => {
    await painted(page);
    const next = await firstVisible(page);
    const same = next.key === previous.key && next.top === previous.top;
    previous = next;
    expect(same).toBe(true);
  }).toPass({ timeout: PAGE_MS });
  expect(previous.key, 'the list shows a row').not.toBe('');
  return previous;
}

/**
 * Puts a tool row of the middle of the list a few pixels above the top of the list, as a person who scrolled there, and waits
 * until the viewer has turned follow off and the list rests.
 */
async function readTheMiddle(page: Page): Promise<Place> {
  await page.evaluate(`(() => {
    const scroller = document.querySelector('.tv-scroller');
    const tools = [...scroller.querySelectorAll('li[data-row-key]:not([hidden])')].filter((row) => row.querySelector('details'));
    const row = tools[Math.floor(tools.length / 2)];
    scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 7;
  })()`);
  await expect(page.getByRole('switch', { name: visibleText('transcript.toolbar.follow') })).toHaveAttribute(
    'aria-checked',
    'false',
  );
  return settled(page);
}

let batch = 0;

/**
 * Fifty records at the end of the transcript of E, as Claude Code appends them: words, tool calls and their results. Every
 * message ends with a stop reason: without one the session header would mark its token figures as a lower bound, grow by a
 * line and move the whole transcript, which is not what the anchor of the list is about.
 */
function appendFifty(): { last: string } {
  const at = running();
  batch += 1;
  const seed = `anchor-${String(batch)}`;
  const builder = new TranscriptBuilder({
    sessionId: at.demo.sessions.E.sessionId,
    cwd: at.repo,
    startMs: Date.now(),
    stepMs: 1,
    uuidSeed: seed,
  });
  const last = `FIXTURE ${seed} last`;
  for (let step = 0; step < 16; step += 1) {
    const messageId = `msg_${seed}_${String(step)}`;
    builder.assistant({ messageId, text: `FIXTURE ${seed} step ${String(step)}`, stop: null });
    const id = builder.toolUse('Bash', { command: `echo FIXTURE ${seed}` }, { messageId });
    builder.toolResult(id, { content: `FIXTURE ${seed} done` });
  }
  builder.assistant({ messageId: `msg_${seed}_end`, text: `FIXTURE ${seed} almost`, stop: 'end_turn' });
  builder.assistant({ messageId: `msg_${seed}_last`, text: last, stop: 'end_turn' });
  expect(builder.lines()).toHaveLength(50);
  builder.appendTo(at.demo.sessions.E.transcriptPath, 0);
  return { last };
}

/** Appends 50 records under the reader and expects the row being read to be the same one at the same place. */
async function expectAnchored(page: Page, what: string): Promise<void> {
  const before = await readTheMiddle(page);
  const { last } = appendFifty();
  await expect(
    page.locator('li[data-row-key]').filter({ hasText: last }),
    `${what}: the new records are in the list`,
  ).toHaveCount(1, { timeout: PAGE_MS });
  const after = await settled(page);
  expect(after.key, `${what}: the same row is the first one`).toBe(before.key);
  expect(Math.abs(after.top - before.top), `${what}: drift of the row in pixels`).toBeLessThanOrEqual(DRIFT_PX);
}

test('with follow off the row being read stays put while records arrive', async ({ page }) => {
  test.setTimeout(240_000 * PERF);
  const { baseUrl, demo } = running();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${baseUrl}/sessions/${demo.sessions.E.sessionId}?tab=transcript`);
  await expect(page.locator('li[data-row-key]').first()).toBeVisible({ timeout: PAGE_MS });
  const show = page.getByRole('button', { name: wholeText(visibleText('transcript.toolbar.show')) });
  const panel = page.getByRole('dialog', { name: visibleText('transcript.toolbar.showPanel') });
  const say = panel.getByRole('button', { name: visibleText('transcript.toolbar.kind.say'), exact: true });
  const newest = panel.getByRole('checkbox', { name: visibleText('transcript.toolbar.newestFirst') });

  /** Changes a control of the Show panel and closes the panel again. */
  const change = async (act: () => Promise<unknown>): Promise<void> => {
    await show.click();
    await act();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  };

  await test.step('newest first, every kind', async () => {
    await expectAnchored(page, 'newest first');
  });

  await test.step('a filter changes under the reader: rows go and come back', async () => {
    const before = await readTheMiddle(page);
    for (const shown of ['false', 'true']) {
      await change(async () => {
        await say.click();
        await expect(say).toHaveAttribute('aria-pressed', shown);
      });
      const after = await settled(page);
      expect(after.key).toBe(before.key);
      expect(Math.abs((await topOf(page, before.key)) - before.top), 'drift over a filter').toBeLessThanOrEqual(
        DRIFT_PX,
      );
    }
  });

  await test.step('newest first, with a filter on', async () => {
    await change(async () => {
      await say.click();
    });
    await expectAnchored(page, 'newest first, filtered');
    await change(async () => {
      await say.click();
    });
  });

  await test.step('oldest first, every kind', async () => {
    await change(async () => {
      await newest.uncheck();
    });
    await expectAnchored(page, 'oldest first');
  });

  await test.step('oldest first, with a filter on', async () => {
    await change(async () => {
      await say.click();
    });
    await expectAnchored(page, 'oldest first, filtered');
  });
});
