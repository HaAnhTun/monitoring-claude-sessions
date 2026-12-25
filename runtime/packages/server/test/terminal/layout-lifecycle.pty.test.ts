// The terminal lifecycle audit, server layer (CAW-131; docs/design/layout-lifecycle-audit.md; project `pty`, Windows only).
// One real app in a hermetic temp root (`startUserInstance`), the fake claude on a real pseudo console and one viewer on its
// socket, while the layout is changed through the real routes. After each scenario the session is what it was: the same
// process with the same start time, nothing typed into it or resized (the log of the fake has no new line), no frame for the
// viewer that stayed, the same replay for one that attaches now, the viewer count back within 2 seconds, the same processes.
// The tests share the app and the session and run in file order.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';

import { pidAlive } from '@mcs/engine';
import {
  ErrorEnvelopeSchema,
  TerminalStateSchema,
  buildPath,
  layoutRoutes,
  routes,
  type TerminalSessionInfo,
} from '@mcs/shared';
import {
  DEFAULT_LAYOUT,
  formatLayout,
  layoutHashInput,
  validateLayout,
  type LayoutDocument,
  type LayoutOp,
} from '@mcs/shared/layout';
import {
  TAG,
  describePtyTests,
  killAllTracked,
  parseReady,
  scaled,
  startUserInstance,
  stripAnsi,
  waitFor,
  type ApiReply,
  type OpenedTerminalSocket,
  type UserApi,
  type UserInstance,
} from '@mcs/testkit';
import { FUZZ_BASE_LAYOUT, FUZZ_CATALOGUE, fuzzLayout, randomLayout } from '@mcs/testkit/layout-fuzz';
import { afterAll, beforeAll, expect, it } from 'vitest';

const OUTPUT_WAIT_MS = scaled(30_000);
/** How long the viewer count may take to be what it was. */
const VIEWERS_WAIT_MS = scaled(2_000);
const STEP_TIMEOUT_MS = scaled(60_000);
/** The monitor follows the files: the registry poll, the transcript tail, a stat tick, the health report. */
const MONITOR_WAIT_MS = scaled(60_000);
const LONG_TIMEOUT_MS = scaled(300_000);
const LAYOUTS = 50;
const FUZZ_STEPS = 300;
/** More seeds than fifty sound layouts need: the generator also makes layouts that the validator refuses. */
const MAX_SEED = 10_000;

interface Running {
  readonly app: UserInstance;
  readonly api: UserApi;
  readonly name: string;
  /** The viewer that stays for the whole file. */
  readonly viewer: OpenedTerminalSocket;
  /** The pid the fake claude gave in its READY line. */
  readonly pid: number;
}

interface Facts {
  /** Its `createdAt` is the start time of the process. */
  readonly row: TerminalSessionInfo;
  readonly replay: Buffer;
  /** What the viewer that stayed has received: bytes of output and text frames. */
  readonly output: number;
  readonly frames: number;
  /** What the fake claude logged: its start, and every byte and resize it was given. */
  readonly logged: number;
  /** The lines of that log that are bytes typed into a fake claude or a resize it was given. */
  readonly reached: number;
  readonly processes: readonly number[];
}

let running: Running;

const sessionsOf = async (api: UserApi): Promise<TerminalSessionInfo[]> =>
  TerminalStateSchema.parse((await api.get(routes.terminalState.path)).json).sessions;

async function rowOf(name: string): Promise<TerminalSessionInfo> {
  const row = (await sessionsOf(running.api)).find((session) => session.name === name);
  if (row === undefined) throw new Error('the session is gone');
  return row;
}

const viewersBack = (viewers: number) =>
  waitFor(async () => (await rowOf(running.name)).viewers === viewers, {
    what: `the viewer count to be ${String(viewers)} again`,
    timeoutMs: VIEWERS_WAIT_MS,
    intervalMs: 50,
  });

/** What a viewer that attaches now is replayed; it is gone again when this returns. */
async function replayOf(): Promise<Buffer> {
  const { client, replay } = await running.app.ws(running.name);
  await client.close();
  await viewersBack(1);
  return replay;
}

/** The replay once no output is on its way: two viewers in a row are replayed the same. */
async function settledReplay(): Promise<Buffer> {
  let last = await replayOf();
  return waitFor(
    async () => {
      const next = await replayOf();
      const settled = next.equals(last);
      last = next;
      return settled ? next : null;
    },
    { what: 'the replay to settle', timeoutMs: OUTPUT_WAIT_MS, intervalMs: 250 },
  );
}

/**
 * What the page does when a panel moved: the view of the terminal is mounted again, it attaches and sends one fit resize,
 * here with the size the session has, and the old view is gone.
 */
async function remount(): Promise<void> {
  const { client, ready } = await running.app.ws(running.name);
  client.sendText(JSON.stringify({ type: 'resize', cols: ready.cols, rows: ready.rows }));
  await client.close();
  await viewersBack(1);
}

const processIds = async (): Promise<number[]> =>
  (await running.app.processes()).map((found) => found.pid).sort((a, b) => a - b);

async function factsOf(): Promise<Facts> {
  const replay = await settledReplay();
  const { viewer, app, name } = running;
  const log = app.fakeLog();
  return {
    row: await rowOf(name),
    replay,
    output: viewer.client.collected().length,
    frames: viewer.client.texts().length,
    logged: log.entries.length,
    reached: log.count('stdin') + log.count('resize'),
    processes: await processIds(),
  };
}

/** Types a line for the viewer that stayed and waits for `answer` in the output that follows. It changes the replay. */
async function typed(line: string, answer: RegExp): Promise<RegExpExecArray> {
  const { client, replay } = running.viewer;
  const seen = (): string => stripAnsi(Buffer.concat([replay, client.collected()]));
  const from = seen().length;
  client.sendBinary(Buffer.from(`${line}\r`));
  return waitFor(() => answer.exec(seen().slice(from)), {
    what: `the answer of ${line}`,
    timeoutMs: OUTPUT_WAIT_MS,
  });
}

/** Types `/pid` and reads the answer: the process that was there still answers. */
const askPid = async (): Promise<number> => Number((await typed('/pid', new RegExp(`${TAG.pid}(\\d+)`)))[1]);

/** What of the session and its viewers has to be as it was; the log and the processes of the run are the caller's. */
function expectSameSession(before: Facts, after: Facts): void {
  // the link to a transcript and the folder key come from the monitor, not from the terminal
  const terminalOf = ({ name, createdAt, cols, rows, viewers }: TerminalSessionInfo) => ({
    name,
    createdAt,
    cols,
    rows,
    viewers,
  });
  expect(terminalOf(after.row)).toEqual(terminalOf(before.row));
  expect(pidAlive(running.pid)).toBe(true);
  expect(after.replay.equals(before.replay)).toBe(true);
  expect(after.output).toBe(before.output);
  expect(after.frames).toBe(before.frames);
}

/** Runs `scenario` and proves that the terminal did not notice it. */
async function untouched(scenario: () => Promise<void>): Promise<void> {
  const before = await factsOf();
  expect(before.replay.length).toBeGreaterThan(0);
  await scenario();
  const after = await factsOf();
  expectSameSession(before, after);
  expect(after.logged).toBe(before.logged);
  expect(after.processes).toEqual(before.processes);
  // this types into the session, so it comes after the comparisons; the next scenario takes fresh facts
  expect(await askPid()).toBe(running.pid);
}

/** What the last ingestion report of the monitor says about the transcripts it reads. */
async function transcriptsHealth() {
  const reply = await running.api.get(routes.healthIngest.path);
  expect(reply.status, reply.body).toBe(200);
  return routes.healthIngest.response.parse(reply.json).receiving.transcripts;
}

async function layoutNow() {
  return layoutRoutes.layoutGet.response.parse((await running.api.get(layoutRoutes.layoutGet.path)).json);
}

async function changed(reply: Promise<ApiReply>): Promise<void> {
  const { status, body, json } = await reply;
  expect(status, body).toBe(200);
  expect(json).toMatchObject({ applied: true });
}

const customizeFile = (...parts: string[]): string => path.join(running.app.paths.instanceDir, 'customize', ...parts);

function putLayout(doc: LayoutDocument): void {
  mkdirSync(customizeFile('layouts'), { recursive: true });
  writeFileSync(customizeFile('layouts', `${doc.id}.json`), formatLayout(doc));
}

async function switchToFile(doc: LayoutDocument): Promise<void> {
  putLayout(doc);
  await changed(running.api.post(layoutRoutes.layoutSwitch.path, { id: doc.id }));
}

async function ops(...list: LayoutOp[]): Promise<ApiReply> {
  const { hash } = await layoutNow();
  return running.api.post(layoutRoutes.layoutOps.path, { baseHash: hash, ops: list });
}

const resize = (px: number): LayoutOp => ({ op: 'resize', panel: 'projects', size: { px } });

/** The default layout with its two panels as tabs of one group, one of them in front. */
const tabbed = (id: string, active: 'projects' | 'terminal'): LayoutDocument => ({
  ...structuredClone(DEFAULT_LAYOUT),
  id,
  title: `Tabs ${id}`,
  root: { type: 'tabs', active, items: ['projects', 'terminal'] },
});

/** The first `count` different layouts of the seeded generator that the validator accepts. */
function soundLayouts(count: number): LayoutDocument[] {
  const found = new Map<string, LayoutDocument>();
  for (let seed = 1; seed <= MAX_SEED && found.size < count; seed += 1) {
    const layout = randomLayout(seed);
    if (validateLayout(layout, FUZZ_CATALOGUE).some((finding) => finding.severity === 'error')) continue;
    found.set(layoutHashInput(layout), layout);
  }
  return [...found.values()];
}

/** Opens an event stream of the app, waits for its first bytes and cuts the connection. */
function cutStream(urlPath: string, cookie: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const headers = { Accept: 'text/event-stream', Cookie: cookie };
    const stream = request(
      { host: '127.0.0.1', port: running.app.port, path: urlPath, headers, agent: false },
      (res) => {
        if (res.statusCode !== 200) {
          stream.destroy();
          reject(new Error(`${urlPath} answered ${String(res.statusCode)}`));
          return;
        }
        res.once('data', () => {
          stream.destroy();
          resolve();
        });
      },
    );
    stream.once('error', reject);
    stream.end();
  });
}

describePtyTests('the terminal beside the layout routes of a running app', () => {
  beforeAll(async () => {
    const app = await startUserInstance({ purpose: 'layout-audit' });
    const api = app.api(await app.cookie());
    const { name } = await app.createSession(app.project('audit'));
    const viewer = await app.ws(name);
    const ready = await waitFor(
      () => parseReady(stripAnsi(Buffer.concat([viewer.replay, viewer.client.collected()]))),
      { what: 'the READY line of the fake claude', timeoutMs: OUTPUT_WAIT_MS },
    );
    running = { app, api, name, viewer, pid: ready.pid };
    const enabled = await api.post(layoutRoutes.layoutSettings.path, { enabled: true });
    expect(enabled.status, enabled.body).toBe(200);
    const bound = await api.post(buildPath(layoutRoutes.layoutSlotBind, { slot: 'a' }), { session: name });
    expect(bound.status, bound.body).toBe(200);
  }, LONG_TIMEOUT_MS);

  afterAll(async () => {
    await killAllTracked();
  }, LONG_TIMEOUT_MS);

  it(
    'AUD-21 an op batch, a hidden and shown terminal panel, both tabs, a switch, an undo and a reset reach no terminal',
    async () => {
      await untouched(async () => {
        await changed(
          ops({ op: 'add', use: 'caw.health', side: 'right' }, resize(400), {
            op: 'move',
            panel: 'projects',
            side: 'bottom',
            beside: 'terminal',
          }),
        );
        await remount();
        await changed(ops({ op: 'hide', panel: 'terminal' }));
        await remount();
        await changed(ops({ op: 'show', panel: 'terminal' }));
        await remount();
        await switchToFile(tabbed('front-projects', 'projects'));
        await switchToFile(tabbed('front-terminal', 'terminal'));
        await remount();
        await changed(running.api.post(layoutRoutes.layoutUndo.path, {}));
        await changed(running.api.post(layoutRoutes.layoutSwitch.path, { id: 'default' }));
        await changed(running.api.post(layoutRoutes.layoutReset.path, { id: 'default' }));
        await remount();
      });
    },
    STEP_TIMEOUT_MS,
  );

  it(
    'AUD-22 a render failure that rolls the layout back reaches no terminal',
    async () => {
      await changed(ops(resize(400)));
      await changed(ops({ op: 'hide', panel: 'projects' }));
      await untouched(async () => {
        const { hash } = await layoutNow();
        const report = {
          clientId: 'c-audit1',
          layoutHash: hash,
          visibility: 'visible',
          viewport: [1200, 800],
          panels: [],
        };
        const seen = await running.api.post(layoutRoutes.layoutReportPost.path, { ...report, ok: true });
        expect(seen.json, seen.body).toEqual({ accepted: true, rolledBack: false });
        const failed = await running.api.post(layoutRoutes.layoutReportPost.path, { ...report, ok: false });
        expect(failed.json, failed.body).toEqual({ accepted: true, rolledBack: true });
        expect((await layoutNow()).hash).not.toBe(hash);
        await remount();
      });
    },
    STEP_TIMEOUT_MS,
  );

  it(
    'AUD-23 a foreign edit of the files is undone, its preview stays inert, and neither reaches the terminal',
    async () => {
      await changed(ops(resize(360)));
      await untouched(async () => {
        const before = await layoutNow();
        const active = customizeFile('active.json');
        const pointer = JSON.parse(readFileSync(active, 'utf8')) as Record<string, unknown>;
        writeFileSync(active, JSON.stringify({ ...pointer, seq: 9_999, hash: `sha256:${'0'.repeat(64)}` }));
        putLayout(tabbed('default', 'projects'));
        const tampered = await waitFor(
          async () => {
            const now = await layoutNow();
            return now.status.code === 'tampered' && now.pending?.source === 'disk' ? now : null;
          },
          { what: 'the edit to be undone and to wait as a proposal', timeoutMs: OUTPUT_WAIT_MS, intervalMs: 200 },
        );
        const preview = await running.api.get(
          buildPath(layoutRoutes.layoutProposalGet, { pid: tampered.pending?.id ?? '' }),
        );
        expect(preview.status, preview.body).toBe(200);
        expect(layoutRoutes.layoutProposalGet.response.parse(preview.json).proposal.doc).not.toBeNull();
        expect(await layoutNow()).toMatchObject({ seq: before.seq, hash: before.hash });
      });
    },
    STEP_TIMEOUT_MS,
  );

  it(
    `AUD-24 ${String(LAYOUTS)} random layouts, each followed by a remount of the view, reach no terminal`,
    async () => {
      const layouts = soundLayouts(LAYOUTS);
      expect(layouts).toHaveLength(LAYOUTS);
      await untouched(async () => {
        for (const [index, layout] of layouts.entries()) {
          // the two ids take turns, so the file that is written is never that of the applied layout
          await switchToFile({ ...layout, id: index % 2 === 0 ? 'fuzz-a' : 'fuzz-b' });
          await remount();
        }
        expect((await layoutNow()).slots['a']).toEqual({ bound: true });
      });
    },
    LONG_TIMEOUT_MS,
  );

  it(
    `AUD-25 a fuzz of ${String(FUZZ_STEPS)} operations applied as they come reaches no terminal and keeps the slot`,
    async () => {
      await switchToFile(FUZZ_BASE_LAYOUT);
      await untouched(async () => {
        const counts = { applied: 0, unchanged: 0, refused: 0 };
        let steps = 0;
        for (const step of fuzzLayout(1, FUZZ_STEPS)) {
          steps += 1;
          const reply = await ops(...step.ops);
          if (reply.status === 200) {
            const { applied } = layoutRoutes.layoutOps.response.parse(reply.json);
            counts[applied ? 'applied' : 'unchanged'] += 1;
            if (applied) await remount();
          } else {
            // a batch the generator means to be refused: by the shape of the request or by the layout it would give
            const { error } = ErrorEnvelopeSchema.parse(reply.json);
            expect(['layout_invalid', 'validation_failed'], reply.body).toContain(error.code);
            counts.refused += 1;
          }
        }
        expect(counts.applied + counts.unchanged + counts.refused).toBe(steps);
        expect(counts.applied).toBeGreaterThan(50);
        expect(counts.refused).toBeGreaterThan(0);
        expect((await layoutNow()).slots['a']).toEqual({ bound: true });
      });
    },
    LONG_TIMEOUT_MS,
  );

  it(
    'AUD-26 a second client sees nothing of a layout change and leaves the count as it was',
    async () => {
      await switchToFile(tabbed('two-clients', 'terminal'));
      await untouched(async () => {
        const second = await running.app.ws(running.name);
        try {
          expect((await rowOf(running.name)).viewers).toBe(2);
          // its replay is among the bytes it has received
          const received = second.client.collected().length;
          const frames = second.client.texts().length;
          await changed(ops({ op: 'hide', panel: 'terminal' }));
          await changed(ops({ op: 'show', panel: 'terminal' }));
          expect(second.client.collected()).toHaveLength(received);
          expect(second.client.texts()).toHaveLength(frames);
        } finally {
          await second.client.close();
        }
        await viewersBack(1);
      });
    },
    STEP_TIMEOUT_MS,
  );

  it(
    'AUD-27 a slot is rebound without a word to the session, and is swept when its session ends',
    async () => {
      const { app, api, name } = running;
      const alone = await processIds();
      const other = (await app.createSession(app.project('other'))).name;
      // both fake claudes write one log: the new one has to have started before its lines are counted
      await waitFor(() => app.fakeLog().count('start') === 2, {
        what: 'the second fake claude to start',
        timeoutMs: OUTPUT_WAIT_MS,
      });
      expect((await processIds()).length).toBeGreaterThan(alone.length);
      const bind = async (slot: string, session: string): Promise<void> => {
        const reply = await api.post(buildPath(layoutRoutes.layoutSlotBind, { slot }), { session });
        expect(reply.status, reply.body).toBe(200);
      };
      await untouched(async () => {
        await bind('b', other);
        await bind('a', other);
        await bind('b', name);
      });

      // the end of a session is what the layout routes act on: the session that stays is compared from before it to after
      const before = await factsOf();
      await app.killSession(other);
      // the snapshot sweeps nothing itself: the end of the session did
      await waitFor(async () => (await layoutNow()).slots['a'] === undefined, {
        what: 'the slot of the ended session to be swept',
        timeoutMs: OUTPUT_WAIT_MS,
        intervalMs: 100,
      });
      expect(Object.keys((await layoutNow()).slots)).toEqual(['b']);
      const slots = layoutRoutes.layoutSlots.response.parse((await api.get(layoutRoutes.layoutSlots.path)).json);
      expect(slots.slots['b']?.session).toBe(name);
      expect((await sessionsOf(api)).map((session) => session.name)).toEqual([name]);
      await waitFor(async () => (await processIds()).join() === alone.join(), {
        what: 'the processes of the ended session to be gone',
        timeoutMs: OUTPUT_WAIT_MS,
        intervalMs: 250,
      });
      const after = await factsOf();
      expectSameSession(before, after);
      // both fake claudes write one log: the end of the other one may be in it, but nothing typed and no resize
      expect(after.reached).toBe(before.reached);
      expect(after.processes).toEqual(alone);
      expect(await askPid()).toBe(running.pid);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    'AUD-28 the terminal keeps working while the event streams are cut and the monitor cannot read its source',
    async () => {
      const cookie = await running.app.cookie();
      // the monitor has to be reading something of this session, or there is nothing for it to lose
      await typed('/open-turn', new RegExp(`${TAG.turnOpened}\\S+`));
      await waitFor(
        async () => {
          const { link } = await rowOf(running.name);
          return link.status === 'linked' && link.transcript === 'tracked';
        },
        { what: 'the monitor to track the transcript of the session', timeoutMs: MONITOR_WAIT_MS, intervalMs: 250 },
      );
      expect((await transcriptsHealth()).filesMissing).toBe(0);
      await untouched(async () => {
        await cutStream(routes.stream.path, cookie);
        await cutStream(routes.terminalEvents.path, cookie);
        // where the transcripts are read from is a file now, not a folder
        const projects = path.join(running.app.paths.claudeHome, 'projects');
        rmSync(projects, { recursive: true, force: true, maxRetries: 10 });
        writeFileSync(projects, 'FIXTURE: not a folder');
        await waitFor(async () => (await transcriptsHealth()).filesMissing > 0, {
          what: 'the monitor to report the transcript it cannot read',
          timeoutMs: MONITOR_WAIT_MS,
          intervalMs: 250,
        });
        await changed(ops(resize(420)));
        await remount();
      });
    },
    LONG_TIMEOUT_MS,
  );
});
