// The attention center in a real browser (ADR 0107, design attention-trust 9; TC-ATT-30): a real instance, four fake claudes
// behind real pseudo consoles, the built app in Chrome. A session "waits" because the fake claude writes it into its registry
// entry (`/status waiting`); the server, the event stream and the page do the rest. The `Notification` of the page is a
// recording double and the test decides what the person can see (`ergo-helpers.ts`), because a headless browser has no window
// that could be left.
//
// The sessions that wait have no transcript: the page then reads the registry state of their link, which holds for as long as
// the entry says so. The last step writes a turn with `/open-turn` and `/end-turn`, so its session is a monitored one that
// goes from working to done.
//
// Silence is never proven by waiting: every "nothing fired" is followed by an event that falls due later than the silent one
// would have, and when that one has arrived the earlier one would have arrived too.
import { scaled } from '@mcs/testkit';

import { attention, expectLive, faviconHref, focusPlace, signIn, terminalInput, workspace } from '../dom.ts';
import { driveSession, stubAttention, type DrivenSession } from '../ergo-helpers.ts';
import { expect, test, type TerminalApp } from '../fixture.ts';
import { endAllSessions } from '../workspace-helpers.ts';

test.use({ appPurpose: 'e2e-attention' });

/** The delay of this page: long enough that an answer can be given inside it (the registry is read every few seconds). */
const DELAY_SECONDS = 10;
const DELAY_MS = DELAY_SECONDS * 1000;
/** How long an event that is due after the delay may take to show. */
const DUE = { timeout: DELAY_MS + scaled(20_000) };

/** Looking elsewhere with the window in sight: in the page every signal shows, outside it the person is away. */
const AWAY = { visible: true, focused: false };
const HIDDEN = { visible: false, focused: false };
const HERE = { visible: true, focused: true };

const PERMISSION = 'permission FIXTURE';

/** A session id for each: the fake claude starts every process with the same one. */
const idOf = (letter: 'a' | 'b' | 'c' | 'd'): string => `7e570000-0000-4000-8000-00000000000${letter}`;

interface Session {
  readonly name: string;
  readonly drive: DrivenSession;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `<registry status>/<transcript>` of the link of every live session, by name. */
async function linksOf(app: TerminalApp): Promise<Record<string, string>> {
  const reply = await app.instance.api(await app.instance.cookie()).get('/api/v3/terminal/state');
  const sessions = isRecord(reply.json) && Array.isArray(reply.json['sessions']) ? reply.json['sessions'] : [];
  const found: Record<string, string> = {};
  for (const session of sessions) {
    if (!isRecord(session) || typeof session['name'] !== 'string' || !isRecord(session['link'])) continue;
    found[session['name']] = `${String(session['link']['registryStatus'])}/${String(session['link']['transcript'])}`;
  }
  return found;
}

/** A session started by the harness in `folder`, with its own session id and an `idle` registry entry. */
async function start(app: TerminalApp, folder: string, id: string): Promise<Session> {
  const { name } = await app.instance.createSession(folder);
  const drive = await driveSession(app.instance, name);
  await drive.rewriteId(id);
  await drive.status('idle');
  return { name, drive };
}

/** The session the address of the page selects; '' for none. */
function selectedSession(url: string): string {
  return new URL(url).searchParams.get('session') ?? '';
}

test('TC-ATT-30 title, favicon, strip and one notification after the delay; silent when answered or looked at', async ({
  app,
  watch,
}) => {
  const { instance, world } = app;
  await endAllSessions(app);
  const a = await start(app, world.folders.alpha, idOf('a'));
  const b = await start(app, world.folders.beta, idOf('b'));
  const c = await start(app, world.folders.gamma, idOf('c'));
  const d = await start(app, world.folders.hostile, idOf('d'));
  await a.drive.status('waiting', PERMISSION);
  // the server has read every entry before the page looks
  await expect
    .poll(() => linksOf(app), { timeout: scaled(30_000) })
    .toEqual({ [a.name]: 'waiting/none', [b.name]: 'idle/none', [c.name]: 'idle/none', [d.name]: 'idle/none' });

  // titles 'all' lets the row of a monitored session show its first prompt: the sign that the page holds its monitor row
  const page = await watch.page({
    prefs: { attentionNotify: true, attentionDelaySeconds: DELAY_SECONDS, workspaceTitles: 'all' },
  });
  const view = await stubAttention(page, AWAY);
  await signIn(page, await instance.accessUrl());
  const ui = workspace(page);
  const att = attention(page);
  const shown = async (): Promise<number> => (await view.notifications()).length;
  const title = (): Promise<string> => page.title();
  const said = async (from = 0): Promise<readonly string[]> => (await view.announcements()).slice(from);

  await test.step('the first load shows what waits', async () => {
    await expect(att.row(a.name)).toContainText(att.reason('permission'));
    await expect(att.heading(1)).toBeVisible();
    await expect.poll(title).toContain(att.titlePrefix(1));
    await expect.poll(() => faviconHref(page)).toBe('/favicon-attention.svg');
  });

  await test.step('a session that starts to wait: the strip at once, one fixed notification after the delay', async () => {
    // `a` goes on waiting: an event the first load had wrongly scheduled for it would fall due before the one of `b`
    await view.setView(HIDDEN);
    const asked = Date.now();
    await b.drive.status('waiting', PERMISSION);
    await expect(att.row(b.name)).toContainText(att.reason('permission'));
    await expect(att.heading(2)).toBeVisible();
    // the live region gets its text after the notification: once it is there, everything due so far was shown
    await expect.poll(() => said(), DUE).toContain(att.announcement(b.name));
    expect(await shown(), 'the only notification: the first load was silent').toBe(1);
    const [notification] = await view.notifications();
    expect(notification).toMatchObject({
      title: att.notification.title,
      body: att.notification.body(1),
      tag: 'caw-attention',
      silent: true,
    });
    expect((notification?.at ?? 0) - asked, 'not before the delay').toBeGreaterThanOrEqual(DELAY_MS);
    expect(await said(), 'what waited at the first load was never announced').not.toContain(att.announcement(a.name));
    await expect.poll(title).toContain(att.titlePrefix(2));
    await expect.poll(() => faviconHref(page)).toBe('/favicon-attention.svg');
    await view.setView(AWAY);
  });

  await test.step('answered, the strip, the title and the icon are plain again', async () => {
    await a.drive.status('idle');
    await b.drive.status('idle');
    await expect(att.strip).toHaveCount(0);
    await expect.poll(title).not.toContain(att.titlePrefix(1));
    await expect.poll(title).not.toContain(att.titlePrefix(2));
    await expect.poll(() => faviconHref(page)).toBe('/favicon.svg');
  });

  await test.step('a permission answered inside the delay says nothing', async () => {
    await c.drive.status('waiting', PERMISSION);
    await expect(att.row(c.name)).toBeVisible();
    const seenAt = Date.now();
    await c.drive.status('idle');
    await expect(att.strip).toHaveCount(0);
    expect(Date.now() - seenAt, 'the answer came inside the delay, or this step proves nothing').toBeLessThan(DELAY_MS);
    // the event of this one falls due after the one of the answered permission would have
    await d.drive.status('waiting', PERMISSION);
    await expect.poll(() => said(), DUE).toContain(att.announcement(d.name));
    expect(await shown()).toBe(2);
    expect(await said()).not.toContain(att.announcement(c.name));
  });

  await test.step('a click on the notification selects its session', async () => {
    expect(selectedSession(page.url())).toBe('');
    await view.setView(HERE);
    await view.clickNotification(1);
    await expect.poll(() => selectedSession(page.url())).toBe(d.name);
    await expectLive(page, d.name);
    await d.drive.status('idle');
    await expect(att.strip).toHaveCount(0);
  });

  await test.step('the session on the visible page fires nothing, another one is still announced', async () => {
    await ui.folder('FIXTURE-alpha').open();
    await ui.session(a.name).click();
    await expectLive(page, a.name);
    const before = (await said()).length;
    await a.drive.status('waiting', PERMISSION);
    await expect(att.row(a.name)).toBeVisible();
    await c.drive.status('waiting', PERMISSION);
    await expect.poll(() => said(before), DUE).toContain(att.announcement(c.name));
    expect(await said(before)).not.toContain(att.announcement(a.name));
    expect(await shown(), 'no notification for a person who is here').toBe(2);
  });

  await test.step('a click on a row of the strip selects, "n" goes to the next one that needs the person', async () => {
    await expect(att.heading(2)).toBeVisible();
    await att.row(c.name).getByRole('link').click();
    await expect.poll(() => selectedSession(page.url())).toBe(c.name);
    await expectLive(page, c.name);

    /** Out of the terminal (single keys belong to the program while it has the keyboard), then `n`. */
    const next = async (): Promise<void> => {
      await expect(terminalInput(page)).toBeFocused();
      await page.keyboard.press('Control+Shift+Space');
      await expect.poll(async () => (await focusPlace(page)).inTerminal).toBe(false);
      await page.keyboard.press('n');
    };
    await next();
    await expect.poll(() => selectedSession(page.url())).toBe(a.name);
    await expectLive(page, a.name);
    await next();
    await expect.poll(() => selectedSession(page.url())).toBe(c.name);
    await expectLive(page, c.name);

    await a.drive.status('idle');
    await c.drive.status('idle');
    await expect(att.strip).toHaveCount(0);
    await next();
    await expect(ui.liveRegion).toHaveText(att.noneNeeding);
    expect(selectedSession(page.url())).toBe(c.name);
  });

  await test.step('a turn that goes on and then ends is announced as finished', async () => {
    await b.drive.openTurn();
    await ui.folder('FIXTURE-beta').open();
    await expect(ui.session(b.name)).toContainText('FIXTURE prompt 0');
    await view.setView(AWAY);
    await b.drive.endTurn();
    await expect(att.row(b.name)).toContainText(att.done.reason, DUE);
    await expect.poll(shown, DUE).toBe(3);
    expect((await view.notifications())[2]).toMatchObject({ body: att.done.notificationBody(1), tag: 'caw-attention' });
    await expect.poll(title).toContain(att.done.titlePrefix(1));
    await expect.poll(() => said()).toContain(att.done.announcement(b.name));
    // a finished turn puts no dot on the icon: the title says it
    expect(await faviconHref(page)).toBe('/favicon.svg');
  });
});
