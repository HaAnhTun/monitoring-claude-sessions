// Layout spikes with live terminals: items 2 and 3 of S-L1 (moving a slot that holds a live xterm and socket), item 7 (React
// StrictMode) and spike H, which is item 5 (two, then four flooding terminals). The scratch page renders the real TerminalView of
// the app inside panels of the library, served on the origin of a real test instance with the fake claude behind a real pseudo
// console. NOT a product test and in no Playwright or vitest project: it measures and writes down, it does not judge
// (docs/design/layout-spike-results.md holds the verdict, which the owner writes).
//
// Run by hand on Windows, after `npm run build`, with the library installed in a scratch folder (page/harness.ts):
//   LAYOUT_SPIKE_DIR=<folder> npx playwright test -c packages/web/e2e/spikes --workers=1 --output=<folder>/playwright
import { execFileSync } from 'node:child_process';
import os from 'node:os';

import type { Page } from '@playwright/test';

import { signIn } from '../terminal/dom.ts';
import { expect, test, type TerminalApp, type Watch } from '../terminal/fixture.ts';
import { endAllSessions } from '../terminal/workspace-helpers.ts';
import { buildPage, realPolicy, record, scratch, serve, SPIKE_PREFIX } from './page/harness.ts';

test.use({ appPurpose: 'spike-multi-terminal', channel: 'chrome' });
test.setTimeout(900_000);

const NAMED_SOCKET = /\/terminal\/sessions\/([^/]+)\/socket/;
const VIEWPORT = { width: 1600, height: 900 };

/** Counts the xterm elements ever added to the document: a terminal that was opened and disposed again is counted too. */
const COUNT_XTERM = `window.__xtermAdded = 0;
new MutationObserver((records) => {
  for (const entry of records) {
    for (const node of entry.addedNodes) {
      if (node instanceof Element && node.classList.contains('xterm')) window.__xtermAdded += 1;
    }
  }
}).observe(document, { subtree: true, childList: true });`;

interface Resize {
  readonly session: string;
  readonly cols: number;
  readonly rows: number;
}

interface Wire {
  /** The resize frames the page sent, in order. */
  readonly resizes: Resize[];
  /** Sockets the page created. */
  created: number;
  /** Bytes received per session. */
  readonly received: Map<string, number>;
  /** The distinct `BURST-DONE:` lines seen per session since `clearDone`. */
  readonly done: Map<string, Set<string>>;
  clearDone: () => void;
}

function watchWire(page: Page): Wire {
  const tails = new Map<string, string>();
  const wire: Wire = {
    resizes: [],
    created: 0,
    received: new Map(),
    done: new Map(),
    clearDone: () => {
      wire.done.clear();
      wire.received.clear();
      tails.clear();
    },
  };
  page.on('websocket', (socket) => {
    const session = NAMED_SOCKET.exec(socket.url())?.[1];
    if (session === undefined) return;
    wire.created += 1;
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return;
      const frame = JSON.parse(payload) as { type?: string; cols?: number; rows?: number };
      if (frame.type === 'resize') wire.resizes.push({ session, cols: frame.cols ?? 0, rows: frame.rows ?? 0 });
    });
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string') return;
      wire.received.set(session, (wire.received.get(session) ?? 0) + payload.length);
      const text = (tails.get(session) ?? '') + payload.toString('latin1');
      const seen = wire.done.get(session) ?? new Set<string>();
      for (const match of text.matchAll(/BURST-DONE:(\d+):[0-9a-f]{8}/g)) seen.add(match[0]);
      wire.done.set(session, seen);
      tails.set(session, text.slice(-64));
    });
  });
  return wire;
}

interface Opened {
  readonly page: Page;
  readonly wire: Wire;
}

async function openSpikePage(
  app: TerminalApp,
  watch: Watch,
  dist: string,
  names: readonly string[],
  renderer: 'dom' | 'auto' = 'dom',
): Promise<Opened> {
  const page = await watch.page({ viewport: VIEWPORT, prefs: { terminalRenderer: renderer } });
  await signIn(page, await app.instance.accessUrl());
  // The test fulfils the document, so Chrome does not know that it came from loopback and refuses the socket to 127.0.0.1
  // (local network access). A page that the instance serves itself needs no such permission.
  await page.context().grantPermissions(['local-network-access'], { origin: app.origin });
  const wire = watchWire(page);
  await page.addInitScript(COUNT_XTERM);
  await serve(page, app.origin, dist, SPIKE_PREFIX, await realPolicy(app.origin));
  await page.goto(`${app.origin}${SPIKE_PREFIX}index.html?s=${names.join(',')}`);
  for (const name of names) {
    const host = page.locator(`[data-host="${name}"]`);
    await expect(host.locator('[data-terminal][data-cols]')).toBeVisible();
    await expect(host.locator('.terminal-status')).toHaveText('');
  }
  return { page, wire };
}

async function startSessions(app: TerminalApp, count: number): Promise<string[]> {
  await endAllSessions(app);
  const names: string[] = [];
  for (let index = 0; index < count; index += 1) {
    names.push((await app.instance.createSession(app.world.folders.alpha)).name);
  }
  return names;
}

const rowsOf = (page: Page, name: string): Promise<string[]> =>
  page.locator(`[data-host="${name}"] .xterm-rows > div`).allTextContents();

async function waitForText(page: Page, name: string, text: string): Promise<void> {
  await expect
    .poll(async () => (await rowsOf(page, name)).join('').includes(text), { message: `${name} shows ${text}` })
    .toBe(true);
}

/** Types a line into the terminal of `name` and sends it with Enter. */
async function send(page: Page, name: string, line: string): Promise<void> {
  await page.locator(`[data-host="${name}"] textarea`).focus();
  await page.keyboard.type(line);
  await page.keyboard.press('Enter');
}

test('item 7: StrictMode in a development build, two terminals in library panels', async ({ app, watch }) => {
  const where = scratch();
  const dist = await buildPage(where, {
    name: 'terminals-dev',
    entry: 'terminals-page.tsx.txt',
    jitless: true,
    development: true,
  });
  const names = await startSessions(app, 2);
  const { page, wire } = await openSpikePage(app, watch, dist, names);
  for (const name of names) await waitForText(page, name, '>');
  for (const name of names) await send(page, name, 'echo-probe');
  for (const name of names) await waitForText(page, name, 'ECHO:echo-probe');
  record(where, 'item7-strictmode', {
    effectRunsForOneMount: await page.evaluate<number>('window.__effects'),
    terminals: names.length,
    xtermEverAdded: await page.evaluate<number>('window.__xtermAdded'),
    xtermPresent: await page.locator('.xterm').count(),
    socketsCreated: wire.created,
    socketsOpen: watch.streams(page).sockets.length,
    echoRowsPerTerminal: await Promise.all(
      names.map(async (name) => (await rowsOf(page, name)).filter((row) => row.startsWith('ECHO:')).length),
    ),
  });
});

interface HostState {
  readonly cols: number;
  readonly rows: number;
  readonly width: number;
  readonly sameXterm: boolean;
}

const hostState = (name: string): string => `(() => {
  const host = document.querySelector('[data-host="${name}"]');
  const terminal = host.querySelector('[data-terminal]');
  return {
    cols: Number(terminal.getAttribute('data-cols')),
    rows: Number(terminal.getAttribute('data-rows')),
    width: Math.round(host.getBoundingClientRect().width),
    sameXterm: host.querySelector('.xterm').__mark === '${name}',
  };
})()`;

const FOCUS = `(() => {
  const active = document.activeElement;
  const host = active === null ? null : active.closest('[data-host]');
  return { tag: active === null ? '' : active.tagName.toLowerCase(), host: host === null ? null : host.dataset.host };
})()`;

/** Whether the grid of one terminal fills its host (no room left for another column or row). */
const fitted = (name: string): string => `(() => {
  const host = document.querySelector('[data-host="${name}"] [data-terminal]');
  const screen = host.querySelector('.xterm-screen').getBoundingClientRect();
  const cols = Number(host.getAttribute('data-cols'));
  const rows = Number(host.getAttribute('data-rows'));
  const spareX = host.clientWidth - screen.width;
  const spareY = host.clientHeight - screen.height;
  return spareX >= -0.5 && spareX < screen.width / cols + 32 && spareY >= -0.5 && spareY < screen.height / rows + 24;
})()`;

/**
 * Waits until every named terminal fits its host again. A frame that arrived late would still be counted: the run records the
 * total of all resize frames at its end.
 */
async function settle(page: Page, names: readonly string[]): Promise<void> {
  for (const name of names) {
    await expect.poll(() => page.evaluate<boolean>(fitted(name)), { message: `${name} fits its host` }).toBe(true);
  }
}

test('items 2 and 3: moving a slot that holds a live terminal', async ({ app, watch }) => {
  const where = scratch();
  const dist = await buildPage(where, { name: 'terminals', entry: 'terminals-page.tsx.txt', jitless: true });
  const names = await startSessions(app, 2);
  const [a, b] = names as [string, string];
  const { page, wire } = await openSpikePage(app, watch, dist, names);
  for (const name of names) await waitForText(page, name, '>');
  await settle(page, names);
  for (const name of names) {
    await page.evaluate(`document.querySelector('[data-host="${name}"] .xterm').__mark = '${name}'`);
  }

  // history in A, then scrolled up: what a move must not lose
  await send(page, a, '/burst 16');
  await waitForText(page, a, 'BURST-DONE:');
  const hostA = page.locator(`[data-host="${a}"]`);
  await hostA.locator('[data-terminal]').hover();
  await page.mouse.wheel(0, -2000);
  await expect(hostA.locator('.terminal-latest')).toBeVisible();
  await hostA.locator('textarea').focus();
  const topRow = async (): Promise<string> => ((await rowsOf(page, a))[0] ?? '').slice(0, 24);

  const moves: unknown[] = [];
  const observe = async (label: string, act: string, settled: readonly string[]): Promise<void> => {
    const before = {
      a: await page.evaluate<HostState>(hostState(a)),
      b: await page.evaluate<HostState>(hostState(b)),
      top: await topRow(),
      scrolledUp: await hostA.locator('.terminal-latest').isVisible(),
      focus: await page.evaluate<unknown>(FOCUS),
      sockets: wire.created,
    };
    const from = wire.resizes.length;
    await page.evaluate(act);
    await settle(page, settled);
    // the fit is debounced by 100 ms: wait for the size the move must send before counting
    for (const name of settled) {
      await expect
        .poll(
          async () => {
            const size = await page.evaluate<HostState>(hostState(name));
            const last = wire.resizes.findLast((frame) => frame.session === name);
            return last === undefined || (last.cols === size.cols && last.rows === size.rows);
          },
          { message: `the last frame of ${name} is its fitted size` },
        )
        .toBe(true);
    }
    moves.push({
      move: label,
      before,
      after: {
        a: await page.evaluate<HostState>(hostState(a)),
        b: await page.evaluate<HostState>(hostState(b)),
        focus: await page.evaluate<unknown>(FOCUS),
        newSockets: wire.created - before.sockets,
        openSockets: watch.streams(page).sockets.length,
        xtermPresent: await page.locator('.xterm').count(),
      },
      frames: wire.resizes.slice(from),
      // read after the frames: only a visible terminal has rows to read
      ...(settled.includes(a)
        ? { topRowAfter: await topRow(), scrolledUpAfter: await hostA.locator('.terminal-latest').isVisible() }
        : {}),
    });
  };

  await observe('swap A to the narrower slot', 'window.__spike.swap(0, 1)', names);
  await observe('swap back', 'window.__spike.swap(0, 1)', names);
  await observe('park A in a hidden element', 'window.__spike.park(0)', [b]);
  await observe('attach A again', 'window.__spike.unpark(0)', names);

  // input still reaches the process after all of it, and the repair of focus is one call
  await send(page, a, 'after-moves');
  await waitForText(page, a, 'ECHO:after-moves');
  const allCols = wire.resizes.map((frame) => frame.cols);
  record(where, 'item2-3-move', {
    viewport: VIEWPORT,
    moves,
    minColsOfAllFrames: Math.min(...allCols),
    resizeFramesTotal: wire.resizes.length,
    inputAfterMoves: 'echoed',
  });
});

function cpuSecondsOf(pid: number): number {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${String(pid)}).CPU`], {
    encoding: 'utf8',
  });
  return Number(out.trim().replace(',', '.'));
}

const START_SAMPLER = `(() => {
  const state = { frames: [], long: [], api: [], failures: 0, running: true };
  window.__load = state;
  let last = performance.now();
  const tick = (now) => {
    state.frames.push(now - last);
    last = now;
    if (state.running) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  state.observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) state.long.push(entry.duration);
  });
  state.observer.observe({ entryTypes: ['longtask'] });
  const ask = async () => {
    const started = performance.now();
    try {
      const response = await fetch('/api/v3/health', { cache: 'no-store' });
      await response.arrayBuffer();
      if (!response.ok) state.failures += 1;
    } catch {
      state.failures += 1;
    }
    state.api.push(performance.now() - started);
    if (state.running) window.setTimeout(ask, 250);
  };
  void ask();
})()`;

const STOP_SAMPLER = `(() => {
  const state = window.__load;
  state.running = false;
  state.observer.disconnect();
  const sorted = (list) => [...list].sort((x, y) => x - y);
  const at = (list, share) => (list.length === 0 ? 0 : Math.round(list[Math.min(list.length - 1, Math.floor(list.length * share))]));
  const frames = sorted(state.frames);
  const api = sorted(state.api);
  return {
    frames: frames.length,
    frameMsMedian: at(frames, 0.5),
    frameMsP95: at(frames, 0.95),
    frameMsMax: at(frames, 1),
    longTasks: state.long.length,
    longTaskMsTotal: Math.round(state.long.reduce((sum, ms) => sum + ms, 0)),
    longTaskMsMax: Math.round(Math.max(0, ...state.long)),
    apiCalls: api.length,
    apiMsMedian: at(api, 0.5),
    apiMsMax: at(api, 1),
    apiFailures: state.failures,
  };
})()`;

/**
 * Three bursts of 8 MiB per terminal. Only the line that ends the last one is waited for: ConPTY draws the screen, it does not
 * pass every line of a fast program on, so an earlier `BURST-DONE` line may never reach the page. The last one stays on the
 * screen. Its line count follows from the size and the width of the last burst, which no other burst shares.
 */
const BURSTS = ['/burst 8192 100', '/burst 8192 101', '/burst 8192 102'] as const;
const LAST_DONE = `BURST-DONE:${String(Math.floor((8192 * 1024) / 102))}:`;

test('item 5 (spike H): two, then four flooding terminals', async ({ app, watch }) => {
  test.setTimeout(2_400_000);
  const where = scratch();
  const dist = await buildPage(where, { name: 'terminals', entry: 'terminals-page.tsx.txt', jitless: true });
  const runs: unknown[] = [];
  for (const [count, renderer] of [
    [2, 'dom'],
    [4, 'dom'],
    [2, 'auto'],
    [4, 'auto'],
  ] as const) {
    const names = await startSessions(app, count);
    const { page, wire } = await openSpikePage(app, watch, dist, names, renderer);
    const sizes = await Promise.all(
      names.map((name) =>
        page.evaluate<unknown>(`(() => {
          const terminal = document.querySelector('[data-host="${name}"] [data-terminal]');
          return { cols: Number(terminal.dataset.cols), rows: Number(terminal.dataset.rows) };
        })()`),
      ),
    );
    const session = await page.context().newCDPSession(page);
    await session.send('Performance.enable');
    const metrics = async (): Promise<Record<string, number>> =>
      Object.fromEntries(
        (await session.send('Performance.getMetrics')).metrics.map((metric) => [metric.name, metric.value]),
      );
    const pid = app.instance.statePid();
    if (pid === null) throw new Error('the instance has no process id');

    wire.clearDone();
    const before = await metrics();
    const serverBefore = cpuSecondsOf(pid);
    await page.evaluate(START_SAMPLER);
    const started = performance.now();
    for (const name of names) {
      for (const line of BURSTS) await send(page, name, line);
    }
    await expect
      .poll(() => names.every((name) => [...(wire.done.get(name) ?? [])].some((line) => line.startsWith(LAST_DONE))), {
        message: 'every terminal finished its bursts',
        timeout: 600_000,
        intervals: [500],
      })
      .toBe(true);
    const wallSeconds = (performance.now() - started) / 1000;
    const load = await page.evaluate<Record<string, number>>(STOP_SAMPLER);
    const after = await metrics();
    const serverSeconds = cpuSecondsOf(pid) - serverBefore;
    const streams = watch.streams(page);
    const share = (name: string): number =>
      Number((((after[name] ?? 0) - (before[name] ?? 0)) / wallSeconds).toFixed(2));
    runs.push({
      terminals: count,
      renderer,
      webglCanvases: await page.locator('.xterm canvas').count(),
      sizes,
      wallSeconds: Number(wallSeconds.toFixed(1)),
      receivedMiB: names.map((name) => Number(((wire.received.get(name) ?? 0) / 1_048_576).toFixed(1))),
      pageMainThreadBusyShare: share('TaskDuration'),
      pageScriptShare: share('ScriptDuration'),
      jsHeapMB: Math.round((after['JSHeapUsedSize'] ?? 0) / 1_000_000),
      serverCpuCores: Number((serverSeconds / wallSeconds).toFixed(2)),
      sockets: streams.sockets.length,
      eventSources: streams.eventSources.length,
      refused503: watch.responses().filter((response) => response.status === 503).length,
      ...load,
    });
    await watch.close(page);
    // written after every run: a later run that fails keeps what the earlier ones measured
    record(where, 'item5-flood', { logicalProcessors: os.cpus().length, viewport: VIEWPORT, runs });
  }
});
