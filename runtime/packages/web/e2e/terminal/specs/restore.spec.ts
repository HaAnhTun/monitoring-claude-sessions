// The restore list in the browser (ADR 0113, TC-RST-04..06) on the fixture of this suite: a real instance, the fake claude behind
// a real pseudo console, the built app in Chrome. Each test stops its own instance, writes the list an earlier run would have left
// (format 1, `data/terminal-restore.json`; how the app records it is proved by `cli/test/restore.pty.test.ts`) and starts it again.
// Labels are read through `dom.ts` only.
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { buildClaudeHome, scaled, waitFor } from '@mcs/testkit';

import { elementsWithin, signIn, workspace } from '../dom.ts';
import { SESSION_ELSEWHERE, SESSION_RESUMABLE, expect, test, type TerminalApp } from '../fixture.ts';
import { liveSessionNames } from '../workspace-helpers.ts';

// FIXTURE: an invented session id and a first prompt that looks like markup
const SESSION_MARKUP = 'dddd4444-4444-4444-8444-44444444dddd';
const MARKUP = '<img src=x onerror=alert(1)><b>FIXTURE label</b>';

/** The folder Claude Code keeps the transcripts of `cwd` in. */
function projectDirName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

/** Waits until the monitor knows the sessions: only then can the list say whether they can come back. */
async function imported(app: TerminalApp, sessionIds: readonly string[]): Promise<void> {
  const { instance } = app;
  for (const sessionId of sessionIds) {
    await waitFor(
      async () =>
        (await instance.api(await instance.cookie()).get(`/api/v3/sessions/${sessionId}/resume`)).status === 200,
      { what: 'the monitor to import the session', timeoutMs: scaled(60_000), intervalMs: 250 },
    );
  }
}

/** Restarts the instance over the list of a run that was stopped with these sessions open. `whileDown` changes the world first. */
async function restartWithList(
  app: TerminalApp,
  sessions: readonly { readonly sessionId: string; readonly folder: string }[],
  whileDown: () => void = () => undefined,
): Promise<void> {
  const { instance } = app;
  await imported(
    app,
    sessions.map((session) => session.sessionId),
  );
  await instance.stop({ force: true, keepFiles: true });
  whileDown();
  const now = new Date().toISOString();
  writeFileSync(
    path.join(instance.paths.instanceDir, 'data', 'terminal-restore.json'),
    JSON.stringify({
      schema_version: 1,
      updatedAt: now,
      running: false,
      runId: '0123456789ab',
      lastRun: { id: 'ba9876543210', endedAt: now, reason: 'stop', forced: true, terminals: sessions.length },
      entries: sessions.map((session, index) => ({
        id: `r_${String(index + 1).padStart(12, '0')}`,
        sessionId: session.sessionId,
        path: session.folder,
        startedAt: now,
        lastSeenAt: now,
      })),
    }),
  );
  await instance.start();
}

test('TC-RST-04 the banner offers the sessions of the last run and "Restore all" resumes them', async ({
  launch,
  watch,
}) => {
  const own = await launch('e2e-rst-04');
  const { world, instance, origin } = own;
  await restartWithList(own, [
    { sessionId: SESSION_RESUMABLE, folder: world.folders.beta },
    { sessionId: SESSION_ELSEWHERE, folder: world.folders.gamma },
  ]);
  const page = await watch.page();
  await signIn(page, await instance.accessUrl());
  await page.goto(`${origin}/`);
  const ui = workspace(page);

  await expect(ui.restore.title(2)).toBeVisible();
  await expect(ui.restore.reason('stop')).toBeVisible();
  await expect(ui.restore.ghosts).toHaveCount(2);
  await expect(ui.restore.ghost('FIXTURE-beta').restore).toBeVisible();
  expect(await liveSessionNames(own), 'nothing starts by itself').toEqual([]);

  await ui.restore.all.click();
  await expect.poll(async () => (await liveSessionNames(own)).length, { message: 'two terminals run' }).toBe(2);
  await expect(ui.restore.ghosts).toHaveCount(0);
  await expect(ui.restore.banner).toHaveCount(0);
  await expect(ui.filter, 'the focus of the button that left with the banner is in the list').toBeFocused();
  await expect
    .poll(() => new URL(page.url()).searchParams.get('session') ?? '', { message: 'a restored terminal is selected' })
    .not.toBe('');
  await watch.close(page);
});

test('TC-RST-05 a session whose transcript is gone is a blocked row with its reason, and Forget removes it', async ({
  launch,
  watch,
}) => {
  const own = await launch('e2e-rst-05');
  const { world, instance, origin } = own;
  await restartWithList(own, [{ sessionId: SESSION_RESUMABLE, folder: world.folders.beta }], () => {
    rmSync(
      path.join(
        instance.paths.claudeHome,
        'projects',
        projectDirName(world.folders.beta),
        `${SESSION_RESUMABLE}.jsonl`,
      ),
    );
  });
  const page = await watch.page();
  await signIn(page, await instance.accessUrl());
  await page.goto(`${origin}/`);
  const ui = workspace(page);
  const ghost = ui.restore.ghost('FIXTURE-beta');

  await expect(ghost.reason('transcript_gone')).toBeVisible();
  await expect(ghost.restore).toHaveAttribute('aria-disabled', 'true');
  await ghost.restore.focus();
  await page.keyboard.press('Enter');
  await expect(ghost.restore, 'the button keeps the focus').toBeFocused();
  await expect(ui.restore.all).toHaveAttribute('aria-disabled', 'true');
  expect(await liveSessionNames(own)).toEqual([]);

  await ghost.forget.click();
  await expect(ui.restore.ghosts).toHaveCount(0);
  await expect(ui.restore.banner).toHaveCount(0);
  await page.reload();
  await expect(ui.folder('FIXTURE-alpha').head).toBeVisible();
  await expect(ui.restore.ghosts, 'the row is gone from the list of the app too').toHaveCount(0);
  await watch.close(page);
});

test('TC-RST-06 a title that looks like markup is text', async ({ launch, watch }) => {
  const own = await launch('e2e-rst-06');
  const { world, instance, origin } = own;
  buildClaudeHome(instance.paths.claudeHome, {
    nowMs: Date.now(),
    sessions: [
      {
        id: SESSION_MARKUP,
        project: projectDirName(world.folders.alpha),
        cwd: world.folders.alpha,
        build: (b) => {
          b.user(MARKUP);
          b.assistant({ messageId: 'msg_e2e_markup_1', text: 'FIXTURE answer', stop: 'end_turn' });
          b.turnEnd();
        },
      },
    ],
  });
  await restartWithList(own, [{ sessionId: SESSION_MARKUP, folder: world.folders.alpha }]);
  // the first prompt is a title only for a person who asked to see every title
  const page = await watch.page({ prefs: { workspaceTitles: 'all' } });
  await signIn(page, await instance.accessUrl());
  await page.goto(`${origin}/`);
  const ui = workspace(page);

  const ghost = ui.restore.ghost('FIXTURE-alpha');
  await expect(ghost.title).toHaveText(MARKUP);
  expect(await elementsWithin(page, 'li.workspace-ghost', ['img', 'b', 'script'])).toBe(0);
  await watch.close(page);
});
