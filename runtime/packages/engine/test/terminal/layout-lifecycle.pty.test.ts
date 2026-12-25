// The terminal lifecycle audit, engine layer (CAW-131; docs/design/layout-lifecycle-audit.md; project `pty`, Windows only).
// The production TerminalService over a real pseudo console and the real customization store live in one process, one fake
// claude runs on the terminal with one viewer, and the store goes through everything that changes a layout. After each of
// them the terminal is what it was: the same process with the same start time, no byte typed into it, no resize, the same
// replay, the same viewers, the same child processes and the same child registry, and the service reported nothing.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  FIXTURE_EPOCH_MS,
  FakeClock,
  describePtyTests,
  findProcesses,
  readFakeLog,
  scaled,
  waitFor,
} from '@mcs/testkit';
import { FUZZ_BASE_LAYOUT, FUZZ_CATALOGUE, fuzzLayout, randomLayout } from '@mcs/testkit/layout-fuzz';
import {
  BUILTIN_PANELS,
  DEFAULT_LAYOUT,
  catalogueFromDefinitions,
  formatLayout,
  layoutHashInput,
  validateLayout,
  type LayoutDocument,
  type LayoutOp,
} from '@mcs/shared/layout';
import { afterEach, expect, it } from 'vitest';

import { openCustomizeStore, type CustomizeStore, type CustomizeStoreOptions } from '../../src/customize/index.ts';
import { createNodeCustomizeFs } from '../../src/customize/fs.ts';
import { pidAlive, processStartTimes } from '../../src/platform/process.ts';
import { resolveWorkspace } from '../../src/workspace/paths.ts';
import {
  PER_TEST_TIMEOUT_MS,
  outputWaitMs,
  useRealHarnesses,
  type RealHarness,
  type RealHarnessOptions,
  type RealSession,
} from './real-harness.ts';

const RANDOM_LAYOUTS = 50;
const FUZZ_STEPS = 300;
/** More seeds than fifty sound layouts need: the generator also makes layouts that the validator refuses. */
const MAX_SEED = 10_000;
const LONG_TIMEOUT_MS = scaled(180_000);

/** Everything of a terminal that no layout change may move. */
interface Facts {
  readonly row: { name: string; pid: number; startedAt: number; cols: number; rows: number; viewers: number };
  readonly startTimes: ReadonlyMap<number, number>;
  readonly replay: Buffer;
  /** The bytes the viewer of the session has received. */
  readonly seen: number;
  /** The pids of every process of this run. */
  readonly processes: readonly number[];
  /** The text of the child registry of the service. */
  readonly registry: string;
  /** What the fake claude logged: its start, and every byte and resize it was given. */
  readonly logged: number;
}

interface Rig {
  readonly h: RealHarness;
  readonly s: RealSession;
  readonly store: CustomizeStore;
  readonly clock: FakeClock;
  /** The folder of the store. */
  readonly dir: string;
}

function rowOf(h: RealHarness, name: string): Facts['row'] {
  const info = h.service.list().find((session) => session.name === name);
  if (info === undefined) throw new Error('the session is gone');
  const { pid, startedAt, cols, rows, viewers } = info;
  return { name, pid, startedAt, cols, rows, viewers };
}

/** What a viewer that attaches now is replayed; it is gone again when this returns. */
function replayOf(s: RealSession): Buffer {
  const viewer = s.attachViewer();
  viewer.detach();
  return viewer.output.raw();
}

/** The replay once no output is on its way: two looks a quarter of a second apart give the same bytes. */
async function settledReplay(s: RealSession): Promise<Buffer> {
  let last = replayOf(s);
  return waitFor(
    () => {
      const next = replayOf(s);
      const settled = next.equals(last);
      last = next;
      return settled ? next : null;
    },
    { what: 'the replay to settle', timeoutMs: outputWaitMs(), intervalMs: 250 },
  );
}

function registryOf(h: RealHarness): string {
  const folder = path.join(h.mcsHome, 'terminals');
  return readdirSync(folder)
    .sort()
    .map((name) => readFileSync(path.join(folder, name), 'utf8'))
    .join('\n');
}

const processIds = async (h: RealHarness): Promise<number[]> =>
  (await findProcesses(h.marker)).map((found) => found.pid).sort((a, b) => a - b);

async function factsOf({ h, s }: Rig): Promise<Facts> {
  const replay = await settledReplay(s);
  const startTimes = await processStartTimes([s.pid, s.fakePid]);
  if (startTimes === null) throw new Error('the start times of the processes cannot be read');
  return {
    row: rowOf(h, s.name),
    startTimes,
    replay,
    seen: s.output.raw().length,
    processes: await processIds(h),
    registry: registryOf(h),
    logged: readFakeLog(path.join(h.root, 'fake-claude.log')).entries.length,
  };
}

function expectSameFacts(before: Facts, after: Facts): void {
  expect(after.row).toEqual(before.row);
  expect(after.startTimes).toEqual(before.startTimes);
  expect(after.replay.equals(before.replay)).toBe(true);
  expect(after.seen).toBe(before.seen);
  expect(after.processes).toEqual(before.processes);
  expect(after.registry).toBe(before.registry);
  expect(after.logged).toBe(before.logged);
}

/**
 * Runs `scenario` and proves that the terminal did not notice it. The changes of the service are counted before the facts are
 * read again, because reading a replay attaches a viewer, which is a change of its own.
 */
async function untouched(rig: Rig, scenario: () => Promise<void>): Promise<void> {
  const before = await factsOf(rig);
  const changes = rig.h.changes.length;
  await scenario();
  expect(rig.h.changes.slice(changes)).toEqual([]);
  expectSameFacts(before, await factsOf(rig));
}

/** The process that was there still answers. Typing changes the replay, so this comes after the comparisons. */
async function stillAnswers({ s }: Rig): Promise<void> {
  expect(pidAlive(s.fakePid)).toBe(true);
  expect(Number((await s.ask('/pid', 'PID:')).split(' ')[0])).toBe(s.fakePid);
}

function putLayout(rig: Rig, doc: LayoutDocument): void {
  const folder = path.join(rig.dir, 'layouts');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, `${doc.id}.json`), formatLayout(doc));
}

async function switchToFile(rig: Rig, doc: LayoutDocument): Promise<void> {
  putLayout(rig, doc);
  await expect(rig.store.switchTo(doc.id)).resolves.toMatchObject({ applied: true, snapshot: { layout: doc.id } });
}

async function apply(rig: Rig, ...ops: LayoutOp[]): Promise<void> {
  const result = await rig.store.applyOps({ baseHash: rig.store.snapshot().hash, ops });
  expect(result.applied).toBe(true);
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

describePtyTests('the terminal beside the customization store, on a real pseudo console', () => {
  const start = useRealHarnesses();
  const stores: CustomizeStore[] = [];

  afterEach(async () => {
    for (const store of stores.splice(0)) await store.stop(0);
  });

  async function rigOf(
    over: Partial<CustomizeStoreOptions> = {},
    options: RealHarnessOptions = { route: 'direct' },
  ): Promise<Rig> {
    const h = start(options);
    const s = await h.open();
    const root = path.join(h.root, 'instances');
    mkdirSync(path.join(root, 'user'), { recursive: true });
    const ws = resolveWorkspace(root, 'user');
    const clock = new FakeClock(FIXTURE_EPOCH_MS);
    // no hint and a poll of an hour: the test asks for every look itself
    const store = openCustomizeStore({
      ws,
      clock,
      // the panel types of a real instance
      catalogue: () => catalogueFromDefinitions(BUILTIN_PANELS),
      hint: false,
      pollMs: 3_600_000,
      ...over,
    });
    stores.push(store);
    await store.start();
    store.slots.bind('a', s.name);
    return { h, s, store, clock, dir: path.join(ws.dir, 'customize') };
  }

  it(
    'AUD-01 an op batch, a hidden and shown terminal panel, a layout switch, an undo and a reset reach no terminal',
    async () => {
      const rig = await rigOf();
      await untouched(rig, async () => {
        await apply(
          rig,
          { op: 'add', use: 'caw.terminal', side: 'bottom', config: { bind: 'slot', slot: 'a' } },
          resize(400),
          { op: 'move', panel: 'projects', side: 'bottom', beside: 'terminal' },
        );
        await apply(rig, { op: 'hide', panel: 'terminal' });
        await apply(rig, { op: 'show', panel: 'terminal', side: 'bottom' });
        await switchToFile(rig, tabbed('other', 'projects'));
        await expect(rig.store.undo()).resolves.toMatchObject({ applied: true });
        await expect(rig.store.reset('default')).resolves.toMatchObject({ applied: true });
        expect(rig.store.slots.snapshot()['a']?.session).toBe(rig.s.name);
      });
      await stillAnswers(rig);
      await rig.h.close();
    },
    PER_TEST_TIMEOUT_MS,
  );

  it(
    'AUD-02 switching the tab in front back and forth reaches no terminal',
    async () => {
      const rig = await rigOf();
      await untouched(rig, async () => {
        for (let round = 0; round < 3; round += 1) {
          await switchToFile(rig, tabbed('front-projects', 'projects'));
          await switchToFile(rig, tabbed('front-terminal', 'terminal'));
        }
      });
      await stillAnswers(rig);
      await rig.h.close();
    },
    PER_TEST_TIMEOUT_MS,
  );

  it(
    'AUD-03 a render failure that rolls the layout back reaches no terminal',
    async () => {
      const rig = await rigOf();
      await apply(rig, resize(400));
      await apply(rig, { op: 'hide', panel: 'projects' });
      await untouched(rig, async () => {
        const { hash } = rig.store.snapshot();
        const report = {
          clientId: 'c-audit1',
          layoutHash: hash,
          visibility: 'visible',
          viewport: [1200, 800],
          panels: [],
        };
        await expect(rig.store.postReport({ ...report, ok: true })).resolves.toEqual({ rolledBack: false });
        await expect(rig.store.postReport({ ...report, ok: false })).resolves.toEqual({ rolledBack: true });
        expect(rig.store.snapshot().hash).not.toBe(hash);
      });
      await stillAnswers(rig);
      await rig.h.close();
    },
    PER_TEST_TIMEOUT_MS,
  );

  it(
    'AUD-04 a foreign edit of the pointer and of the working copy is undone or waits, and reaches no terminal',
    async () => {
      const rig = await rigOf();
      await apply(rig, resize(400));
      await untouched(rig, async () => {
        const active = path.join(rig.dir, 'active.json');
        const pointer = JSON.parse(readFileSync(active, 'utf8')) as Record<string, unknown>;
        writeFileSync(active, JSON.stringify({ ...pointer, seq: 99, hash: `sha256:${'0'.repeat(64)}` }));
        putLayout(rig, tabbed('default', 'projects'));
        await rig.store.tickNow();
        expect(rig.store.snapshot()).toMatchObject({ seq: 1, status: { code: 'tampered' } });
        expect(rig.store.proposals().map((proposal) => proposal.source)).toContain('disk');
      });
      await stillAnswers(rig);
      await rig.h.close();
    },
    PER_TEST_TIMEOUT_MS,
  );

  it(
    'AUD-05 a preview of a change stays inert: a proposal that nobody applied reaches no terminal and no layout',
    async () => {
      const rig = await rigOf();
      await untouched(rig, async () => {
        const { seq, hash } = rig.store.snapshot();
        const { proposal } = await rig.store.propose({ source: 'agent', ops: [{ op: 'hide', panel: 'terminal' }] });
        expect(rig.store.proposal(proposal?.id ?? '')?.doc).not.toBeNull();
        expect(rig.store.response().body.pendingCount).toBe(1);
        expect(rig.store.snapshot()).toMatchObject({ seq, hash });
      });
      await stillAnswers(rig);
      await rig.h.close();
    },
    PER_TEST_TIMEOUT_MS,
  );

  it(
    `AUD-06 ${String(RANDOM_LAYOUTS)} random layouts applied one after the other reach no terminal`,
    async () => {
      const layouts = soundLayouts(RANDOM_LAYOUTS);
      expect(layouts).toHaveLength(RANDOM_LAYOUTS);
      const rig = await rigOf();
      await untouched(rig, async () => {
        for (const [index, layout] of layouts.entries()) {
          // the two ids take turns, so the file that is written is never that of the applied layout
          await switchToFile(rig, { ...layout, id: index % 2 === 0 ? 'fuzz-a' : 'fuzz-b' });
          expect(rig.store.slots.snapshot()['a']?.session).toBe(rig.s.name);
        }
      });
      await stillAnswers(rig);
      await rig.h.close();
    },
    LONG_TIMEOUT_MS,
  );

  it(
    `AUD-07 a fuzz of ${String(FUZZ_STEPS)} operations applied as they come reaches no terminal and keeps the slot`,
    async () => {
      const rig = await rigOf();
      await switchToFile(rig, FUZZ_BASE_LAYOUT);
      await untouched(rig, async () => {
        const counts = { applied: 0, unchanged: 0, refused: 0 };
        let steps = 0;
        for (const { ops } of fuzzLayout(1, FUZZ_STEPS)) {
          steps += 1;
          const changes = rig.h.changes.length;
          try {
            const result = await rig.store.applyOps({ baseHash: rig.store.snapshot().hash, ops });
            counts[result.applied ? 'applied' : 'unchanged'] += 1;
          } catch (error) {
            // a batch the generator means to be refused
            expect(error).toMatchObject({ name: 'CustomizeError', code: 'layout_invalid' });
            counts.refused += 1;
          }
          expect(rig.h.changes).toHaveLength(changes);
          expect(rig.store.slots.snapshot()['a']?.session).toBe(rig.s.name);
        }
        expect(counts.applied + counts.unchanged + counts.refused).toBe(steps);
        expect(counts.applied).toBeGreaterThan(50);
        expect(counts.refused).toBeGreaterThan(0);
      });
      await stillAnswers(rig);
      await rig.h.close();
    },
    LONG_TIMEOUT_MS,
  );

  it(
    'AUD-08 a second viewer sees nothing of a layout change and leaves the count as it was',
    async () => {
      const rig = await rigOf();
      const second = rig.s.attachViewer();
      await untouched(rig, async () => {
        const received = second.output.raw().length;
        expect(rowOf(rig.h, rig.s.name).viewers).toBe(2);
        await apply(rig, { op: 'hide', panel: 'terminal' });
        await apply(rig, { op: 'show', panel: 'terminal' });
        expect(second.output.raw()).toHaveLength(received);
      });
      second.detach();
      expect(rowOf(rig.h, rig.s.name).viewers).toBe(1);
      await stillAnswers(rig);
      await rig.h.close();
    },
    PER_TEST_TIMEOUT_MS,
  );

  it(
    'AUD-09 a slot is rebound without a word to either session, and only the session that ended is swept from it',
    async () => {
      const rig = await rigOf();
      const alone = await factsOf(rig);
      // a log of its own for the other fake claude: the log of the session that stays holds only what reached that one
      rig.h.env['FAKE_CLAUDE_LOG'] = path.join(rig.h.root, 'fake-claude-other.log');
      const other = await rig.h.open();
      expect((await processIds(rig.h)).length).toBeGreaterThan(alone.processes.length);
      const names = (): string[] => rig.h.service.list().map((session) => session.name);
      await untouched(rig, () => {
        expect(rig.store.slots.bind('b', other.name)).toEqual({ movedFrom: null });
        expect(rig.store.slots.bind('a', other.name)).toEqual({ movedFrom: 'b' });
        expect(rig.store.slots.bind('b', rig.s.name)).toEqual({ movedFrom: null });
        expect(rig.store.slots.sweep(names())).toEqual([]);
        return Promise.resolve();
      });

      const changes = rig.h.changes.length;
      other.line('/exit');
      await other.waitEnd();
      expect(rig.store.slots.sweep(names())).toEqual(['a']);
      expect(Object.keys(rig.store.slots.snapshot())).toEqual(['b']);
      expect(rig.h.changes.slice(changes).map((change) => change.session.name)).not.toContain(rig.s.name);
      await waitFor(
        async () => (await processIds(rig.h)).join() === alone.processes.join() && registryOf(rig.h) === alone.registry,
        { what: 'the processes of the ended session to be gone', timeoutMs: outputWaitMs(), intervalMs: 250 },
      );
      // nothing was typed into the session that stays since the first facts, so they are what it has to be still
      expectSameFacts(alone, await factsOf(rig));
      await stillAnswers(rig);
      await rig.h.close();
    },
    PER_TEST_TIMEOUT_MS,
  );

  it(
    'AUD-10 a store whose writes and tick jobs fail leaves the terminal working',
    async () => {
      const state = { broken: false };
      const real = createNodeCustomizeFs();
      const rig = await rigOf({
        fs: {
          writeAtomic: (file, text) =>
            state.broken ? Promise.reject(new Error('FIXTURE write failure')) : real.writeAtomic(file, text),
        },
        tickJobs: [
          () => {
            throw new Error('FIXTURE tick job failure');
          },
        ],
      });
      state.broken = true;
      await untouched(rig, async () => {
        await expect(rig.store.switchTo('nothing-here')).rejects.toMatchObject({ code: 'layout_not_found' });
        await expect(
          rig.store.applyOps({ baseHash: rig.store.snapshot().hash, ops: [resize(400)] }),
        ).rejects.toMatchObject({ code: 'state_unwritable' });
        await rig.store.tickNow();
        expect(rig.store.snapshot().seq).toBe(0);
      });
      await stillAnswers(rig);
      await rig.h.close();
    },
    PER_TEST_TIMEOUT_MS,
  );
});
