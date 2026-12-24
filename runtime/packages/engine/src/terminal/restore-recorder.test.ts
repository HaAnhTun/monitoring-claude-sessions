// The recording rules RR1 to RR10 of the restore list (ADR 0113, design "continuity" section 2.4), one by one over the real store
// and a file held in memory, with `FakeClock` and fake timers: what is recorded, what removes an entry and what never does.
import type { TerminalLink } from '@mcs/shared';
import { FakeClock } from '@mcs/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  RESTORE_EXIT_GRACE_MS,
  RESTORE_TOUCH_MS,
  RESTORE_WRITE_DEBOUNCE_MS,
  createRestoreRecorder,
  type RestoreRecorder,
} from './restore-recorder.ts';
import { createRestoreStore, type RestoreEntry, type RestoreStore, type RestoreStoreFs } from './restore-store.ts';
import type { SessionExit, SessionInfo } from './types.ts';

const NOW = Date.UTC(2026, 10, 15, 8, 0, 0);
const APP = 'D:\\FIXTURE-work\\app';
const LIB = 'D:\\FIXTURE-work\\lib';
/** Stands for anything a link may carry that must never reach the file or the log. */
const CANARY = 'CANARY-waiting-for-a-secret';

const hex = (n: number): string => n.toString(16).padStart(12, '0');
const sid = (n: number): string => `00000000-0000-4000-8000-${hex(n)}`;

function link(sessionId: string | null, over: Partial<TerminalLink> = {}): TerminalLink {
  return {
    status: 'linked',
    sessionId,
    previousSessionIds: [],
    basis: 'registry-pid',
    confidence: 'high',
    since: new Date(NOW).toISOString(),
    claudePid: 4321,
    transcript: 'tracked',
    registryStatus: 'idle',
    waitingFor: null,
    reason: null,
    shared: false,
    ...over,
  };
}

interface Raw {
  running: boolean;
  runId: string | null;
  lastRun: Record<string, unknown> | null;
  entries: { id: string; sessionId: string; path: string; lastSeenAt: string }[];
}

interface Harness {
  readonly clock: FakeClock;
  readonly store: RestoreStore;
  readonly recorder: RestoreRecorder;
  readonly warnings: { event: string; fields: unknown }[];
  readonly writes: number;
  failWrites: boolean;
  text(): string;
  file(): Raw;
  created(name: string, cwd?: string): void;
  ended(name: string, reason: SessionExit['reason'], code?: number | null): void;
  link(name: string, sessionId: string | null, over?: Partial<TerminalLink>): void;
  /** Moves both clocks and waits for the writes that became due. */
  elapse(ms: number): Promise<void>;
  /** Waits for a debounced write. */
  written(): Promise<void>;
  /** The session ids of the list the recorder holds. */
  ids(): string[];
}

async function harness(carried: readonly RestoreEntry[] = []): Promise<Harness> {
  const clock = new FakeClock(NOW);
  let content: string | null = null;
  const disk = { writes: 0, fail: false };
  const fs: RestoreStoreFs = {
    readText: () =>
      Promise.resolve(content === null ? { kind: 'absent' as const } : { kind: 'text' as const, text: content }),
    writeAtomic: (_file, data) => {
      if (disk.fail) return Promise.reject(new Error(`cannot write ${APP}`));
      content = data;
      disk.writes += 1;
      return Promise.resolve();
    },
    keepCopy: () => Promise.resolve(),
  };
  let next = 0x100;
  const newId = (): string => hex((next += 1));
  const store = createRestoreStore({ file: 'F', now: () => clock.now(), fs, win32: true, newId });
  await store.begin();
  const warnings: Harness['warnings'] = [];
  const recorder = createRestoreRecorder({
    store,
    clock,
    newId,
    logger: { warn: (event, fields) => warnings.push({ event, fields }) },
  });
  recorder.seed(carried);
  const session = (name: string, cwd: string): SessionInfo => ({
    name,
    cwd,
    pid: 100,
    startedAt: clock.now(),
    cols: 120,
    rows: 30,
    viewers: 0,
  });
  const folders = new Map<string, string>();
  let version = 0;
  const h: Harness = {
    clock,
    store,
    recorder,
    warnings,
    get writes() {
      return disk.writes;
    },
    get failWrites() {
      return disk.fail;
    },
    set failWrites(value) {
      disk.fail = value;
    },
    text: () => content ?? '',
    file: () => JSON.parse(content ?? 'null') as Raw,
    created(name, cwd = APP) {
      folders.set(name, cwd);
      recorder.onTerminalChange({ type: 'created', session: session(name, cwd), version: (version += 1) });
    },
    ended(name, reason, code = null) {
      recorder.onTerminalChange({
        type: 'ended',
        session: session(name, folders.get(name) ?? APP),
        exit: { code, reason },
        version: (version += 1),
      });
    },
    link(name, sessionId, over) {
      recorder.onLinkChange(name, link(sessionId, over));
    },
    async elapse(ms) {
      clock.advance(ms);
      await vi.advanceTimersByTimeAsync(ms);
      // `load` runs on the chain of the writes, so it waits for them
      await store.load();
    },
    written: () => h.elapse(RESTORE_WRITE_DEBOUNCE_MS),
    ids: () => recorder.entries().map((entry) => entry.sessionId),
  };
  return h;
}

const carriedEntry = (n: number, over: Partial<RestoreEntry> = {}): RestoreEntry => ({
  id: `r_${hex(n)}`,
  sessionId: sid(n),
  path: LIB,
  startedAtMs: NOW - 3_600_000,
  lastSeenAtMs: NOW - 60_000,
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the constants', () => {
  it('a 5 s grace, a 500 ms debounce and a 60 s touch', () => {
    expect([RESTORE_EXIT_GRACE_MS, RESTORE_WRITE_DEBOUNCE_MS, RESTORE_TOUCH_MS]).toEqual([5000, 500, 60_000]);
  });
});

describe('RR1: only a linked and tracked session is recorded', () => {
  it('records the folder, the session id and the times, once', async () => {
    const h = await harness();
    h.created('t1');
    h.link('t1', sid(1), { waitingFor: CANARY });
    h.link('t1', sid(1), { registryStatus: 'busy' });
    await h.written();
    expect(h.recorder.entries()[0]?.id).toMatch(/^r_[0-9a-f]{12}$/);
    expect(h.recorder.entries()).toEqual([
      {
        id: h.recorder.entries()[0]?.id,
        sessionId: sid(1),
        path: APP,
        startedAtMs: NOW,
        lastSeenAtMs: NOW,
      },
    ]);
    expect(h.file().entries.map((e) => [e.sessionId, e.path])).toEqual([[sid(1), APP]]);
    expect(h.text()).not.toContain(CANARY);
  });

  it.each([
    ['a pending link', { status: 'pending' as const }],
    ['an ambiguous link', { status: 'ambiguous' as const }],
    ['a transcript that is not tracked yet', { transcript: 'none' as const }],
  ])('records nothing for %s', async (_name, over) => {
    const h = await harness();
    h.created('t1');
    h.link('t1', sid(1), over);
    h.link('t1', null);
    await h.written();
    expect(h.recorder.entries()).toEqual([]);
  });

  it('records nothing for a terminal it never saw, and nothing for an id that is not a session id', async () => {
    const h = await harness();
    h.link('unknown', sid(1));
    h.created('t1');
    h.link('t1', '../secrets');
    await h.written();
    expect(h.recorder.entries()).toEqual([]);
  });

  it('adopts the carried entry of the same session: same id, the folder of this terminal', async () => {
    const h = await harness([carriedEntry(1)]);
    h.created('t1');
    h.link('t1', sid(1));
    expect(h.recorder.entries()).toEqual([carriedEntry(1, { path: APP, lastSeenAtMs: NOW })]);
  });
});

describe('RR2: the entry follows the identity of its terminal', () => {
  it('takes the new id of a /clear or a resume that made one', async () => {
    const h = await harness();
    h.created('t1');
    h.link('t1', sid(1));
    const [first] = h.recorder.entries();
    h.link('t1', sid(2));
    expect(h.recorder.entries().map((e) => [e.id, e.sessionId])).toEqual([[first?.id, sid(2)]]);
  });

  it('keeps the old id while the new one has no transcript yet', async () => {
    const h = await harness();
    h.created('t1');
    h.link('t1', sid(1));
    h.link('t1', sid(2), { transcript: 'none' });
    expect(h.ids()).toEqual([sid(1)]);
  });

  it('merges a carried entry that already has the new id away', async () => {
    const h = await harness([carriedEntry(2)]);
    h.created('t1');
    h.link('t1', sid(1));
    h.link('t1', sid(2));
    expect(h.ids()).toEqual([sid(2)]);
    expect(h.recorder.entries()[0]?.id).not.toBe(carriedEntry(2).id);
  });

  it('a terminal that moves to the session of another one joins its entry', async () => {
    const h = await harness();
    h.created('t1');
    h.created('t2', LIB);
    h.link('t1', sid(1));
    h.link('t2', sid(2));
    h.link('t2', sid(1));
    expect(h.ids()).toEqual([sid(1)]);
  });

  it('a terminal that leaves a shared session gets its own entry and leaves the other alone', async () => {
    const h = await harness();
    h.created('t1');
    h.created('t2', LIB);
    h.link('t1', sid(1));
    h.link('t2', sid(1));
    h.link('t2', sid(2));
    expect(h.ids()).toEqual([sid(1), sid(2)]);
  });
});

describe('RR3: the last-seen time', () => {
  it('is refreshed at most once a minute while the link changes', async () => {
    const h = await harness();
    h.created('t1');
    h.link('t1', sid(1));
    await h.elapse(RESTORE_TOUCH_MS - 1);
    h.link('t1', sid(1), { registryStatus: 'busy' });
    expect(h.recorder.entries()[0]?.lastSeenAtMs).toBe(NOW);
    await h.elapse(1);
    h.link('t1', sid(1), { status: 'pending', sessionId: null });
    await h.written();
    expect(h.recorder.entries()[0]?.lastSeenAtMs).toBe(NOW + RESTORE_TOUCH_MS);
    expect(h.file().entries[0]?.lastSeenAt).toBe(new Date(NOW + RESTORE_TOUCH_MS).toISOString());
  });

  it('is the end time for every entry a live terminal owns, at the freeze', async () => {
    const h = await harness([carriedEntry(9)]);
    h.created('t1');
    h.link('t1', sid(1));
    await h.elapse(1234);
    await h.recorder.freeze({ reason: 'stop', force: false }, 1);
    expect(h.file().entries.map((e) => [e.sessionId, e.lastSeenAt])).toEqual([
      [sid(9), new Date(carriedEntry(9).lastSeenAtMs).toISOString()],
      [sid(1), new Date(NOW + 1234).toISOString()],
    ]);
  });
});

describe('RR4: one write 500 ms after the first change of a burst', () => {
  it('writes once, trailing, with everything that changed meanwhile', async () => {
    const h = await harness();
    const before = h.writes;
    h.created('t1');
    h.created('t2');
    h.link('t1', sid(1));
    await h.elapse(RESTORE_WRITE_DEBOUNCE_MS - 1);
    h.link('t2', sid(2));
    expect(h.writes).toBe(before);
    await h.elapse(1);
    expect(h.writes).toBe(before + 1);
    expect(h.file().entries.map((e) => e.sessionId)).toEqual([sid(1), sid(2)]);
    await h.elapse(10_000);
    expect(h.writes).toBe(before + 1);
  });

  it('a failed write is logged with a code only, at most once a minute, and the next one writes the whole list', async () => {
    const h = await harness();
    h.created('t1');
    h.created('t2');
    h.failWrites = true;
    h.link('t1', sid(1));
    await h.written();
    h.link('t2', sid(2));
    await h.written();
    expect(h.warnings).toEqual([{ event: 'terminal.restore_write_failed', fields: { code: 'state_unwritable' } }]);
    await h.elapse(RESTORE_TOUCH_MS);
    h.link('t1', sid(1));
    await h.written();
    expect(h.warnings).toHaveLength(2);
    h.failWrites = false;
    h.link('t1', sid(3));
    await h.written();
    expect(h.file().entries.map((e) => e.sessionId)).toEqual([sid(3), sid(2)]);
  });
});

describe('RR5: a kill removes the entry at once', () => {
  it('removes it', async () => {
    const h = await harness();
    h.created('t1');
    h.link('t1', sid(1));
    h.ended('t1', 'killed', 1);
    expect(h.recorder.entries()).toEqual([]);
    await h.written();
    expect(h.file().entries).toEqual([]);
  });

  it('a shared session stays until its last owner is killed', async () => {
    const h = await harness();
    h.created('t1');
    h.created('t2');
    h.link('t1', sid(1));
    h.link('t2', sid(1));
    h.ended('t1', 'killed');
    expect(h.ids()).toEqual([sid(1)]);
    h.ended('t2', 'killed');
    expect(h.ids()).toEqual([]);
  });
});

describe('RR6: a clean exit removes the entry after a 5 s grace', () => {
  it('is still listed until the grace ends', async () => {
    const h = await harness();
    h.created('t1');
    h.link('t1', sid(1));
    h.ended('t1', 'exited', 0);
    await h.elapse(RESTORE_EXIT_GRACE_MS - 1);
    expect(h.ids()).toEqual([sid(1)]);
    expect([...h.recorder.endedThisRun()]).toEqual([]);
    await h.elapse(1);
    expect(h.ids()).toEqual([]);
    await h.written();
    expect(h.file().entries).toEqual([]);
  });

  it('a session that a terminal takes up again within the grace stays', async () => {
    const h = await harness();
    h.created('t1');
    h.link('t1', sid(1));
    h.ended('t1', 'exited', 0);
    h.created('t2');
    h.link('t2', sid(1));
    await h.elapse(RESTORE_EXIT_GRACE_MS * 2);
    expect(h.ids()).toEqual([sid(1)]);
  });

  it('a shared session is not removed by the clean exit of one owner', async () => {
    const h = await harness();
    h.created('t1');
    h.created('t2');
    h.link('t1', sid(1));
    h.link('t2', sid(1));
    h.ended('t1', 'exited', 0);
    await h.elapse(RESTORE_EXIT_GRACE_MS * 2);
    expect(h.ids()).toEqual([sid(1)]);
  });
});

describe('RR7: any other end keeps the entry', () => {
  it.each([
    ['another exit code', 'exited' as const, 1],
    ['the interrupt code', 'exited' as const, -1_073_741_510],
    ['no exit code', 'exited' as const, null],
    ['a lost process', 'lost' as const, null],
  ])('%s: the entry stays, marked as ended in this run', async (_name, reason, code) => {
    const h = await harness();
    h.created('t1');
    h.link('t1', sid(1));
    h.ended('t1', reason, code);
    await h.elapse(RESTORE_EXIT_GRACE_MS * 2);
    expect(h.ids()).toEqual([sid(1)]);
    expect([...h.recorder.endedThisRun()]).toEqual([h.recorder.entries()[0]?.id]);
  });

  it('a terminal that takes the session up again is no longer an ended one', async () => {
    const h = await harness();
    h.created('t1');
    h.link('t1', sid(1));
    h.ended('t1', 'exited', 1);
    h.created('t2');
    h.link('t2', sid(1));
    expect([...h.recorder.endedThisRun()]).toEqual([]);
  });
});

describe('RR8: the shutdown of the service never removes', () => {
  it('keeps the entry, without a mark', async () => {
    const h = await harness();
    h.created('t1');
    h.link('t1', sid(1));
    h.ended('t1', 'shutdown', 0);
    await h.elapse(RESTORE_EXIT_GRACE_MS * 2);
    expect(h.ids()).toEqual([sid(1)]);
    expect([...h.recorder.endedThisRun()]).toEqual([]);
  });
});

describe('RR9: the freeze', () => {
  it('writes running false and the end of this run before anything else can happen', async () => {
    const h = await harness();
    const runId = h.file().runId;
    h.created('t1');
    h.link('t1', sid(1));
    const flushed = h.recorder.freeze({ reason: 'restart', force: true }, 1);
    expect(h.recorder.frozen()).toBe(true);
    await flushed;
    expect(h.file()).toMatchObject({
      running: false,
      runId,
      lastRun: { id: runId, endedAt: new Date(NOW).toISOString(), reason: 'restart', forced: true, terminals: 1 },
    });
    expect(h.file().entries.map((e) => e.sessionId)).toEqual([sid(1)]);
  });

  it('cancels every pending grace, and from then on nothing is added or removed', async () => {
    const h = await harness([carriedEntry(9)]);
    h.created('t1');
    h.created('t2');
    h.link('t1', sid(1));
    h.link('t2', sid(2));
    h.ended('t1', 'exited', 0);
    await h.recorder.freeze({ reason: 'stop', force: false }, 1);
    const written = h.text();
    const writes = h.writes;
    h.ended('t2', 'killed');
    h.created('t3');
    h.link('t3', sid(3));
    h.recorder.adopt('t2', sid(9));
    expect(h.recorder.forget([carriedEntry(9).id])).toBe(0);
    await h.elapse(RESTORE_EXIT_GRACE_MS * 2);
    expect(h.ids()).toEqual([sid(9), sid(1), sid(2)]);
    expect(h.text()).toBe(written);
    expect(h.writes).toBe(writes);
  });

  it('is idempotent: the first call wins', async () => {
    const h = await harness();
    await Promise.all([
      h.recorder.freeze({ reason: 'upgrade', force: false }, 0),
      h.recorder.freeze({ reason: 'signal', force: true }, 7),
    ]);
    expect(h.file().lastRun).toMatchObject({ reason: 'upgrade', forced: false, terminals: 0 });
  });

  it('a freeze that cannot write does not throw into the shutdown', async () => {
    const h = await harness();
    h.failWrites = true;
    await expect(h.recorder.freeze({ reason: 'stop', force: false }, 0)).resolves.toBeUndefined();
    expect(h.warnings).toHaveLength(1);
  });

  it('dispose clears the timers and writes nothing', async () => {
    const h = await harness();
    const writes = h.writes;
    h.created('t1');
    h.link('t1', sid(1));
    h.recorder.dispose();
    await h.elapse(RESTORE_EXIT_GRACE_MS);
    expect(h.writes).toBe(writes);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('RR10: at most 64 entries', () => {
  it('drops the oldest last-seen among the entries no live terminal owns', async () => {
    const carried = Array.from({ length: 64 }, (_, i) => carriedEntry(i + 1, { lastSeenAtMs: NOW - 10_000 + i }));
    const h = await harness(carried);
    h.created('t1');
    // the entry of t1 gets the oldest time of all
    h.clock.set(NOW - 20_000);
    h.link('t1', sid(1));
    h.clock.set(NOW);
    h.created('t2');
    h.link('t2', sid(100));
    expect(h.recorder.entries()).toHaveLength(64);
    // the oldest is owned by t1, so the next oldest went
    expect(h.ids()).toContain(sid(1));
    expect(h.ids()).not.toContain(sid(2));
    expect(h.ids()).toContain(sid(100));
  });
});

describe('adopt and forget', () => {
  it('a resume keeps the entry when claude continues under a new id', async () => {
    const h = await harness([carriedEntry(1)]);
    h.created('t1');
    h.recorder.adopt('t1', sid(1));
    h.link('t1', sid(2));
    expect(h.recorder.entries().map((e) => [e.id, e.sessionId, e.path])).toEqual([[carriedEntry(1).id, sid(2), APP]]);
  });

  it('a resume that was linked before the adopt leaves no second row of the old id', async () => {
    const h = await harness([carriedEntry(1)]);
    h.created('t1');
    h.link('t1', sid(2));
    h.recorder.adopt('t1', sid(1));
    expect(h.ids()).toEqual([sid(2)]);
  });

  it('adopt of an ended entry removes its mark, and adopt of an unknown session or terminal does nothing', async () => {
    const h = await harness([carriedEntry(1)]);
    h.created('t1');
    h.link('t1', sid(2));
    h.ended('t1', 'lost');
    h.created('t2');
    h.recorder.adopt('t2', sid(2));
    h.recorder.adopt('t2', sid(77));
    h.recorder.adopt('nope', sid(1));
    expect([...h.recorder.endedThisRun()]).toEqual([]);
    expect(h.ids()).toEqual([sid(1), sid(2)]);
  });

  it('forget removes what no live terminal owns, counts it, and is idempotent', async () => {
    const h = await harness([carriedEntry(1), carriedEntry(2)]);
    h.created('t1');
    h.link('t1', sid(2));
    const ids = [carriedEntry(1).id, carriedEntry(2).id, carriedEntry(1).id, 'r_ffffffffffff'];
    expect(h.recorder.forget(ids)).toBe(1);
    expect(h.recorder.forget(ids)).toBe(0);
    await h.written();
    expect(h.file().entries.map((e) => e.sessionId)).toEqual([sid(2)]);
  });
});

describe('random sequences', () => {
  /** A small seeded generator, so that a failure is reproducible. */
  function random(seed: number): (below: number) => number {
    let state = seed;
    return (below) => {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      return (state >>> 8) % below;
    };
  }

  it.each([1, 2, 3])(
    'never names a session that was not linked and tracked, never holds more than 64, never writes link text (seed %i)',
    async (seed) => {
      const next = random(seed);
      const pick = <T>(list: readonly T[]): T => list[next(list.length)] as T;
      const h = await harness();
      const linked = new Set<string>();
      const live: string[] = [];
      let names = 0;
      let most = 0;
      for (let step = 0; step < 4000; step += 1) {
        const roll = next(100);
        if (roll < 25 && live.length < 16) {
          const name = `t${String((names += 1))}`;
          live.push(name);
          h.created(name, pick([APP, LIB]));
        } else if (roll < 65 && live.length > 0) {
          const id = sid(next(2000));
          const status = pick(['linked', 'linked', 'linked', 'pending', 'ambiguous'] as const);
          const transcript = pick(['tracked', 'tracked', 'none'] as const);
          if (status === 'linked' && transcript === 'tracked') linked.add(id);
          h.link(pick(live), id, { status, transcript, waitingFor: CANARY });
        } else if (roll < 85 && live.length > 0) {
          const name = live.splice(next(live.length), 1)[0]!;
          h.ended(name, pick(['exited', 'lost', 'lost', 'shutdown', 'killed'] as const), pick([0, 1, null]));
        } else if (roll < 87 && h.recorder.entries().length > 0) {
          h.recorder.forget([pick(h.recorder.entries()).id]);
        } else if (roll < 95 && live.length > 0) {
          const held = h.ids();
          h.recorder.adopt(pick(live), held.length > 0 && next(2) === 0 ? pick(held) : sid(next(2000)));
        } else {
          await h.elapse(next(8000));
        }
        const ids = h.ids();
        most = Math.max(most, ids.length);
        expect(ids.length).toBeLessThanOrEqual(64);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.filter((id) => !linked.has(id))).toEqual([]);
        expect(h.text()).not.toContain(CANARY);
      }
      // the sequence really reached the cap, so the bound was tested
      expect(most).toBe(64);
    },
  );
});
