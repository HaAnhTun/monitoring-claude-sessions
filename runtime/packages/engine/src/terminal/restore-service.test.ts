// The read side and the lifecycle of the restore list (ADR 0113, design "continuity" sections 2.4 to 2.6): the boot steps RB1 to
// RB4, what a list says of each entry (RX1), forget, the freeze of a shutdown and the stop. The store and the recorder are the real
// ones over a file held in memory; the folder service and the linker are scripts. Invented ids and drive paths only.
import {
  TerminalRestorableResponseSchema,
  type ResumeEligibility,
  type ResumeReason,
  type TerminalLink,
} from '@mcs/shared';
import { FakeClock } from '@mcs/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ResumeRefusal } from '../folders/resume.ts';
import { createRestoreRecorder } from './restore-recorder.ts';
import {
  RESTORE_CHECKING_MS,
  RESTORE_CHECK_PARALLEL,
  createRestoreService,
  type RestoreService,
} from './restore-service.ts';
import { createRestoreStore, type RestoreStoreFs } from './restore-store.ts';
import type { SessionExit, SessionInfo } from './types.ts';

const NOW = Date.UTC(2026, 10, 15, 8, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const APP = 'D:\\FIXTURE-work\\app';

const hex = (n: number): string => n.toString(16).padStart(12, '0');
const sid = (n: number): string => `00000000-0000-4000-8000-${hex(n)}`;
const rid = (n: number): string => `r_${hex(n)}`;
const iso = (ms: number): string => new Date(ms).toISOString();

function stored(n: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: rid(n),
    sessionId: sid(n),
    path: `D:\\FIXTURE-work\\app${String(n)}`,
    startedAt: iso(NOW - DAY),
    lastSeenAt: iso(NOW - 1000),
    ...over,
  };
}

function fileOf(entries: readonly unknown[], over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schema_version: 1,
    updatedAt: iso(NOW - 500),
    running: false,
    runId: hex(0x5be),
    lastRun: { id: hex(0x111), endedAt: iso(NOW - 500), reason: 'stop', forced: true, terminals: entries.length },
    entries,
    ...over,
  });
}

interface Raw {
  running: boolean;
  runId: string | null;
  lastRun: { id: string; reason: string; forced: boolean; terminals: number } | null;
  entries: { id: string; sessionId: string }[];
}

function link(sessionId: string): TerminalLink {
  return {
    status: 'linked',
    sessionId,
    previousSessionIds: [],
    basis: 'registry-pid',
    confidence: 'high',
    since: iso(NOW),
    claudePid: 4321,
    transcript: 'tracked',
    registryStatus: 'idle',
    waitingFor: null,
    reason: null,
    shared: false,
  };
}

function info(name: string, cwd = APP): SessionInfo {
  return { name, cwd, pid: 1000, startedAt: NOW, cols: 120, rows: 30, viewers: 0 };
}

function allowed(sessionId: string): ResumeEligibility {
  return {
    sessionId,
    allowed: true,
    forkAllowed: true,
    reason: null,
    folder: { key: 'd--fixture-work-app', path: APP },
    liveElsewhere: false,
    liveTerminal: null,
    redirectTo: null,
  };
}

function refused(sessionId: string, reason: ResumeReason): ResumeEligibility {
  return {
    ...allowed(sessionId),
    allowed: false,
    forkAllowed: reason === 'live_elsewhere',
    reason,
    liveElsewhere: reason === 'live_elsewhere',
    liveTerminal: reason === 'live_in_terminal' ? 'app-9' : null,
  };
}

interface Options {
  /** The file at the start; `null` is no file. */
  readonly content?: string | null;
  readonly policy?: 'ask' | 'off';
  readonly eligibility?: (sessionId: string) => Promise<ResumeEligibility>;
  readonly live?: number;
}

function rig(o: Options = {}) {
  const clock = new FakeClock(NOW);
  const disk = { content: o.content ?? null, calls: 0, fail: false };
  const fs: RestoreStoreFs = {
    readText: () => {
      disk.calls += 1;
      return Promise.resolve(
        disk.content === null ? { kind: 'absent' as const } : { kind: 'text' as const, text: disk.content },
      );
    },
    writeAtomic: (_file, data) => {
      disk.calls += 1;
      if (disk.fail) return Promise.reject(new Error(`cannot write ${APP}`));
      disk.content = data;
      return Promise.resolve();
    },
    keepCopy: () => Promise.resolve(),
  };
  let next = 0x100;
  const newId = (): string => hex((next += 1));
  const logs: { level: string; event: string; fields: unknown }[] = [];
  const logger = {
    info: (event: string, fields?: unknown): void => {
      logs.push({ level: 'info', event, fields });
    },
    warn: (event: string, fields?: unknown): void => {
      logs.push({ level: 'warn', event, fields });
    },
  };
  const store = createRestoreStore({ file: 'F', now: () => clock.now(), fs, win32: true, newId });
  const recorder = createRestoreRecorder({ store, clock, logger, newId });
  const owners = new Map<string, string>();
  const hints: string[] = [];
  const asked: string[] = [];
  const eligibility = o.eligibility ?? ((id: string) => Promise.resolve(allowed(id)));
  const counter = { live: o.live ?? 0 };
  const service: RestoreService = createRestoreService({
    store,
    recorder,
    clock,
    logger,
    policy: o.policy ?? 'ask',
    spacingMs: 400,
    maxSessions: 8,
    folders: {
      resumeEligibility: (id) => {
        asked.push(id);
        return eligibility(id);
      },
    },
    linker: { sessionOwner: (id) => owners.get(id) ?? null },
    hintSession: (id) => {
      hints.push(id);
    },
    liveCount: () => counter.live,
    bootedAtMs: NOW,
  });
  return {
    clock,
    disk,
    service,
    recorder,
    owners,
    hints,
    asked,
    logs,
    counter,
    file: (): Raw => JSON.parse(disk.content ?? 'null') as Raw,
    /** A terminal that exists and is linked to the session `n`. */
    open(name: string, n: number): void {
      service.onTerminalChange({ type: 'created', session: info(name), version: 1 });
      service.onLinkChange(name, link(sid(n)));
      owners.set(sid(n), name);
    },
    end(name: string, n: number, exit: SessionExit): void {
      owners.delete(sid(n));
      service.onTerminalChange({ type: 'ended', session: info(name), exit, version: 2 });
    },
    async entries() {
      return (await service.list()).entries;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('start: the boot steps RB1 to RB4', () => {
  it('RB1 opens a run over the file, hints every entry to the importer and serves the list of the last run', async () => {
    const r = rig({ content: fileOf([stored(1), stored(2)]) });
    await r.service.start();
    expect(r.file().running).toBe(true);
    expect(r.file().runId).not.toBe(hex(0x5be));
    expect(r.hints).toEqual([sid(1), sid(2)]);
    const list = await r.service.list();
    expect(list.available).toBe(true);
    expect(list.policy).toBe('ask');
    expect(list.spacingMs).toBe(400);
    expect(list.maxSessions).toBe(8);
    expect(list.lastRun).toEqual({
      id: hex(0x111),
      endedAt: iso(NOW - 500),
      reason: 'stop',
      forced: true,
      terminals: 2,
    });
    expect(list.entries.map((e) => [e.id, e.origin, e.status])).toEqual([
      [rid(1), 'previous', 'restorable'],
      [rid(2), 'previous', 'restorable'],
    ]);
    expect(() => TerminalRestorableResponseSchema.parse({ ...list, generatedAt: iso(NOW) })).not.toThrow();
    expect(r.logs.map((l) => l.event)).toContain('terminal.restore_loaded');
  });

  it('shapes an entry: the last folder name, the folder key of the path and the two times', async () => {
    const r = rig({ content: fileOf([stored(1)]) });
    await r.service.start();
    expect((await r.entries())[0]).toEqual({
      id: rid(1),
      sessionId: sid(1),
      name: 'app1',
      path: 'D:\\FIXTURE-work\\app1',
      folderKey: 'd--fixture-work-app1',
      startedAt: iso(NOW - DAY),
      lastSeenAt: iso(NOW - 1000),
      origin: 'previous',
      status: 'restorable',
      blocked: null,
      forkAllowed: true,
    });
  });

  it('RB2 a file that still says running ended uncleanly: the last write is the end and every entry counts', async () => {
    const r = rig({ content: fileOf([stored(1), stored(2), stored(3)], { running: true }) });
    await r.service.start();
    expect((await r.service.list()).lastRun).toMatchObject({
      reason: 'unclean',
      endedAt: iso(NOW - 500),
      terminals: 3,
      forced: false,
    });
    expect(r.logs).toContainEqual({ level: 'info', event: 'terminal.restore_unclean', fields: { count: 3 } });
  });

  it('RB3 without a file there is no previous run and nothing is offered', async () => {
    const r = rig();
    await r.service.start();
    expect(await r.service.list()).toMatchObject({ available: true, lastRun: null, entries: [] });
    expect(r.hints).toEqual([]);
  });

  it('RB4 with the policy off no file is read or written, by any call', async () => {
    const r = rig({ policy: 'off', content: fileOf([stored(1)]) });
    const before = r.disk.content;
    await r.service.start();
    r.open('app-1', 2);
    r.service.adopt('app-1', sid(1));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await r.service.forget([rid(1)])).toBe(0);
    expect(await r.service.list()).toMatchObject({ available: false, policy: 'off', lastRun: null, entries: [] });
    await r.service.freeze({ reason: 'stop', force: false });
    await r.service.stop();
    expect(r.disk.calls).toBe(0);
    expect(r.disk.content).toBe(before);
    expect(r.hints).toEqual([]);
    expect(r.asked).toEqual([]);
  });

  it('a file of a newer format makes the feature unavailable: nothing is overwritten and start does not reject', async () => {
    const content = JSON.stringify({ schema_version: 99, running: true, entries: [] });
    const r = rig({ content });
    await expect(r.service.start()).resolves.toBeUndefined();
    r.open('app-1', 1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await r.service.list()).toMatchObject({ available: false, policy: 'ask', entries: [] });
    expect(await r.service.forget([rid(1)])).toBe(0);
    await r.service.stop();
    expect(r.disk.content).toBe(content);
    expect(r.logs).toContainEqual({
      level: 'warn',
      event: 'terminal.restore_unavailable',
      fields: { code: 'state_unwritable' },
    });
  });

  it('starts once: a second call does not open a second run', async () => {
    const r = rig({ content: fileOf([stored(1)], { running: true }) });
    await Promise.all([r.service.start(), r.service.start()]);
    const runId = r.file().runId;
    await r.service.start();
    expect(r.file().runId).toBe(runId);
    expect(r.hints).toEqual([sid(1)]);
    expect((await r.service.list()).lastRun?.reason).toBe('unclean');
  });

  it('counts the entries it dropped from the file, and no id or path reaches a log line', async () => {
    const bad = stored(2, { path: '\\\\server\\share' });
    const r = rig({ content: fileOf([stored(1), bad], { running: true }) });
    await r.service.start();
    r.disk.fail = true;
    r.open('app-1', 3);
    await vi.advanceTimersByTimeAsync(1000);
    await r.service.stop();
    expect(r.logs).toContainEqual({ level: 'warn', event: 'terminal.restore_dropped', fields: { count: 1 } });
    const text = JSON.stringify(r.logs);
    expect(text).not.toContain('FIXTURE-work');
    expect(text).not.toContain('00000000-0000-4000');
    expect(text).not.toContain('r_');
  });
});

describe('list: the status of an entry (RX1)', () => {
  it.each(['transcript_gone', 'folder_missing', 'folder_unknown'] as const)(
    'a refusal %s is a blocked entry that says why',
    async (reason) => {
      const r = rig({ content: fileOf([stored(1)]), eligibility: (id) => Promise.resolve(refused(id, reason)) });
      await r.service.start();
      expect((await r.entries())[0]).toMatchObject({ status: 'blocked', blocked: reason, forkAllowed: false });
    },
  );

  it('a session held by another program is blocked and may be copied', async () => {
    const r = rig({
      content: fileOf([stored(1)]),
      eligibility: (id) => Promise.resolve(refused(id, 'live_elsewhere')),
    });
    await r.service.start();
    expect((await r.entries())[0]).toMatchObject({ status: 'blocked', blocked: 'live_elsewhere', forkAllowed: true });
  });

  it('never lists an entry that a live terminal owns, whichever of the two says so', async () => {
    const r = rig({
      content: fileOf([stored(1), stored(2), stored(3)]),
      eligibility: (id) => Promise.resolve(id === sid(2) ? refused(id, 'live_in_terminal') : allowed(id)),
    });
    await r.service.start();
    r.owners.set(sid(1), 'app-1');
    expect((await r.entries()).map((e) => e.id)).toEqual([rid(3)]);
    expect(r.asked).not.toContain(sid(1));
  });

  it('a session the database does not know is checking for 30 seconds after the boot, then its transcript is gone', async () => {
    const r = rig({
      content: fileOf([stored(1)]),
      eligibility: () => Promise.reject(new ResumeRefusal('session_not_found')),
    });
    await r.service.start();
    r.clock.advance(RESTORE_CHECKING_MS - 1);
    expect((await r.entries())[0]).toMatchObject({ status: 'checking', blocked: null, forkAllowed: false });
    r.clock.advance(1);
    expect((await r.entries())[0]).toMatchObject({
      status: 'blocked',
      blocked: 'transcript_gone',
      forkAllowed: false,
    });
    expect(RESTORE_CHECKING_MS).toBe(30_000);
  });

  it('lets any other failure of the question through', async () => {
    const boom = new Error('database is busy');
    const r = rig({ content: fileOf([stored(1)]), eligibility: () => Promise.reject(boom) });
    await r.service.start();
    await expect(r.service.list()).rejects.toBe(boom);
  });

  it('asks at most 8 questions at once, over two lists that run together', async () => {
    let running = 0;
    let most = 0;
    const waiting: (() => void)[] = [];
    const r = rig({
      content: fileOf(Array.from({ length: 20 }, (_, i) => stored(i + 1))),
      eligibility: async (id) => {
        running += 1;
        most = Math.max(most, running);
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
        });
        running -= 1;
        return allowed(id);
      },
    });
    await r.service.start();
    const both = Promise.all([r.service.list(), r.service.list()]);
    // 40 questions in groups of 8: each round answers the ones that are waiting and lets the next ones start
    for (let round = 0; round < 10; round += 1) {
      await vi.advanceTimersByTimeAsync(0);
      for (const next of waiting.splice(0)) next();
    }
    const [first, second] = await both;
    expect(most).toBe(RESTORE_CHECK_PARALLEL);
    expect(RESTORE_CHECK_PARALLEL).toBe(8);
    expect([first.entries.length, second.entries.length]).toEqual([20, 20]);
    expect(first.entries.map((e) => e.id)).toEqual(Array.from({ length: 20 }, (_, i) => rid(i + 1)));
  });

  it('marks an entry that was kept after an abnormal end of this run as ended', async () => {
    const r = rig();
    await r.service.start();
    r.open('app-1', 1);
    r.end('app-1', 1, { code: 1, reason: 'exited' });
    expect((await r.entries()).map((e) => [e.sessionId, e.origin])).toEqual([[sid(1), 'ended']]);
  });
});

describe('forget and adopt', () => {
  it('forget removes what is listed, ignores the rest and can be repeated', async () => {
    const r = rig({ content: fileOf([stored(1), stored(2)]) });
    await r.service.start();
    expect(await r.service.forget([rid(1), rid(1), rid(77)])).toBe(1);
    expect(await r.service.forget([rid(1)])).toBe(0);
    expect((await r.entries()).map((e) => e.id)).toEqual([rid(2)]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(r.file().entries.map((e) => e.id)).toEqual([rid(2)]);
  });

  it('adopt gives a carried entry to the terminal that resumed it, which keeps it under a new session id', async () => {
    const r = rig({ content: fileOf([stored(1)]) });
    await r.service.start();
    r.service.onTerminalChange({ type: 'created', session: info('app-1'), version: 1 });
    r.service.adopt('app-1', sid(1));
    r.service.onLinkChange('app-1', link(sid(2)));
    r.owners.set(sid(2), 'app-1');
    await vi.advanceTimersByTimeAsync(1000);
    expect(r.file().entries).toEqual([expect.objectContaining({ id: rid(1), sessionId: sid(2) })]);
    expect(await r.entries()).toEqual([]);
  });
});

describe('the freeze of a shutdown and the stop', () => {
  it('writes the reason and the force flag of the drain with the count of the terminals, and the first call wins', async () => {
    const r = rig();
    await r.service.start();
    r.open('app-1', 1);
    r.counter.live = 1;
    await r.service.freeze({ reason: 'restart', force: true });
    expect(r.file()).toMatchObject({ running: false, lastRun: { reason: 'restart', forced: true, terminals: 1 } });
    r.counter.live = 0;
    r.end('app-1', 1, { code: null, reason: 'killed' });
    await r.service.stop();
    expect(r.file().lastRun).toMatchObject({ reason: 'restart', forced: true, terminals: 1 });
    expect(r.file().entries).toHaveLength(1);
  });

  it('a stop that no drain came before records signal and writes the list at once', async () => {
    const r = rig();
    await r.service.start();
    r.open('app-1', 1);
    r.counter.live = 1;
    await r.service.stop();
    expect(r.file()).toMatchObject({ running: false, lastRun: { reason: 'signal', forced: false, terminals: 1 } });
    expect(r.file().entries.map((e) => e.sessionId)).toEqual([sid(1)]);
  });

  it('freezes a run that is still being opened, once it is open', async () => {
    const r = rig({ content: fileOf([stored(1)]) });
    const started = r.service.start();
    const frozen = r.service.freeze({ reason: 'stop', force: false });
    await Promise.all([started, frozen]);
    expect(r.file()).toMatchObject({ running: false, lastRun: { reason: 'stop' } });
  });

  it('a service that was never started freezes and stops without touching the file', async () => {
    const r = rig({ content: fileOf([stored(1)]) });
    await r.service.freeze();
    await r.service.stop();
    expect(r.disk.calls).toBe(0);
  });
});
