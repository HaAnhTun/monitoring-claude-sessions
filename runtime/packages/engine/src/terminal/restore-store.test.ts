// The restore file `data/terminal-restore.json` (ADR 0113): format v1, at most 64 entries for 14 days, written atomically through
// one promise chain. A corrupt file is kept once as `.bad`, a file of a newer format is never overwritten, every entry is checked
// again on read, and reading never writes. Real temp folders and invented ids and drive paths.
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { useTempDirs } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { nodeUserFoldersFs } from '../folders/user-folders.ts';
import {
  RESTORE_READ_MAX_BYTES,
  RESTORE_SCHEMA_VERSION,
  RestoreStoreError,
  createRestoreStore,
  readRestoreSummary,
  restoreFileOf,
  type RestoreEntry,
  type RestoreStoreFs,
} from './restore-store.ts';

const makeTemp = useTempDirs();
const NOW = Date.UTC(2026, 10, 15, 8, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

const hex = (n: number): string => n.toString(16).padStart(12, '0');
const sid = (n: number): string => `00000000-0000-4000-8000-${hex(n)}`;
const iso = (ms: number): string => new Date(ms).toISOString();

function restoreFile(): string {
  return path.join(makeTemp('restore').path, 'data', 'terminal-restore.json');
}

function ids(): () => string {
  let n = 0xa00;
  return () => hex((n += 1));
}

function make(file: string, o: { now?: () => number; fs?: RestoreStoreFs; newId?: () => string } = {}) {
  return createRestoreStore({
    file,
    now: o.now ?? (() => NOW),
    win32: true,
    newId: o.newId ?? ids(),
    ...(o.fs === undefined ? {} : { fs: o.fs }),
  });
}

function entry(n: number, over: Partial<RestoreEntry> = {}): RestoreEntry {
  return {
    id: `r_${hex(n)}`,
    sessionId: sid(n),
    path: `D:\\FIXTURE-work\\app${String(n)}`,
    startedAtMs: NOW - DAY,
    lastSeenAtMs: NOW - 1000,
    ...over,
  };
}

/** The wire form of an entry in the file. */
function stored(n: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `r_${hex(n)}`,
    sessionId: sid(n),
    path: `D:\\FIXTURE-work\\app${String(n)}`,
    startedAt: iso(NOW - DAY),
    lastSeenAt: iso(NOW - 1000),
    ...over,
  };
}

function put(file: string, body: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
}

function fileOf(entries: readonly unknown[], over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: 1,
    updatedAt: iso(NOW - 500),
    running: false,
    runId: hex(0x5be),
    lastRun: null,
    entries,
    ...over,
  };
}

interface Raw {
  schema_version: number;
  updatedAt: string;
  running: boolean;
  runId: string | null;
  lastRun: Record<string, unknown> | null;
  entries: Record<string, unknown>[];
}

const read = (file: string): Raw => JSON.parse(readFileSync(file, 'utf8')) as Raw;
const sessionIds = (entries: readonly RestoreEntry[]): string[] => entries.map((e) => e.sessionId);

async function unwritable(promise: Promise<unknown>): Promise<void> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(RestoreStoreError);
  expect((error as RestoreStoreError).code).toBe('state_unwritable');
}

describe('the place and the format', () => {
  it('the file sits in the data folder of the instance and has schema_version 1', () => {
    expect(restoreFileOf(path.join('D:', 'instance'))).toBe(
      path.join('D:', 'instance', 'data', 'terminal-restore.json'),
    );
    expect(RESTORE_SCHEMA_VERSION).toBe(1);
    expect(RESTORE_READ_MAX_BYTES).toBe(128 * 1024);
  });
});

describe('load', () => {
  it('a missing file is absent and empty, and loading writes nothing', async () => {
    const file = restoreFile();
    const snapshot = await make(file).load();
    expect(snapshot).toMatchObject({ state: 'absent', running: false, runId: null, lastRun: null, entries: [] });
    expect(() => statSync(path.dirname(file))).toThrow();
  });

  it('reads the header and the entries of a good file', async () => {
    const file = restoreFile();
    const lastRun = { id: hex(7), endedAt: iso(NOW - DAY), reason: 'stop', forced: false, terminals: 2 };
    put(file, fileOf([stored(1)], { running: true, lastRun }));
    const snapshot = await make(file).load();
    expect(snapshot).toMatchObject({ state: 'ok', running: true, runId: hex(0x5be), updatedAtMs: NOW - 500 });
    expect(snapshot.lastRun).toEqual({
      id: hex(7),
      endedAtMs: NOW - DAY,
      reason: 'stop',
      forced: false,
      terminals: 2,
    });
    expect(snapshot.entries).toEqual([entry(1)]);
  });

  it('keeps a header field it cannot read empty: a bad run id or a bad last run is none', async () => {
    const file = restoreFile();
    put(file, fileOf([], { runId: 'nope', lastRun: { reason: 'crash' }, updatedAt: 'yesterday' }));
    const snapshot = await make(file).load();
    expect(snapshot).toMatchObject({ state: 'ok', runId: null, lastRun: null, updatedAtMs: null });
  });

  it.each([
    ['not JSON', '{'],
    ['not an object', '[]'],
    ['no entries array', JSON.stringify(fileOf([], { entries: {} }))],
    ['no running flag', JSON.stringify(fileOf([], { running: 'yes' }))],
    ['version zero', JSON.stringify(fileOf([], { schema_version: 0 }))],
    ['over 128 KiB', JSON.stringify(fileOf([], { pad: 'x'.repeat(RESTORE_READ_MAX_BYTES) }))],
  ])('a file that cannot be used (%s) is corrupt and empty, and is left alone by a load', async (_name, text) => {
    const file = restoreFile();
    put(file, text);
    const snapshot = await make(file).load();
    expect(snapshot).toMatchObject({ state: 'corrupt', entries: [], running: false, lastRun: null });
    expect(readFileSync(file, 'utf8')).toBe(text);
    expect(readdirSync(path.dirname(file))).toEqual(['terminal-restore.json']);
  });

  it('a file of a newer version is not parsed', async () => {
    const file = restoreFile();
    put(file, fileOf([stored(1)], { schema_version: 2, running: true }));
    const snapshot = await make(file).load();
    expect(snapshot).toMatchObject({ state: 'newer_version', entries: [], running: false, lastRun: null });
  });

  it.each([
    ['a UNC path', { path: '\\\\server\\share\\x' }],
    ['a device path', { path: '\\\\.\\PhysicalDrive0' }],
    ['a relative path', { path: 'work\\app' }],
    ['a control character', { path: 'D:\\work\\a\u0007b' }],
    ['a path that is too long', { path: `D:\\${'a'.repeat(1100)}` }],
    ['a path that is not text', { path: 7 }],
    ['a bad entry id', { id: 'r_XYZ' }],
    ['a bad session id', { sessionId: '../secrets' }],
    ['a start time that does not parse', { startedAt: 'soon' }],
    ['a last-seen time that does not parse', { lastSeenAt: null }],
  ])('drops an entry with %s and counts it', async (_name, over) => {
    const file = restoreFile();
    put(file, fileOf([stored(1, over), stored(2), 'junk']));
    const snapshot = await make(file).load();
    expect(sessionIds(snapshot.entries)).toEqual([sid(2)]);
    expect(snapshot.dropped).toBe(2);
    expect(snapshot.state).toBe('ok');
  });

  it('keeps the first of two entries of one session, and of two entries with one id', async () => {
    const file = restoreFile();
    put(file, fileOf([stored(1), stored(2, { sessionId: sid(1) }), stored(3, { id: `r_${hex(1)}` })]));
    const snapshot = await make(file).load();
    expect(snapshot.entries.map((e) => e.id)).toEqual([`r_${hex(1)}`]);
  });

  it('drops an entry not seen for more than 14 days; a time in the future counts as fresh', async () => {
    const file = restoreFile();
    put(
      file,
      fileOf([
        stored(1, { lastSeenAt: iso(NOW - 14 * DAY - 1) }),
        stored(2, { lastSeenAt: iso(NOW - 14 * DAY) }),
        stored(3, { lastSeenAt: iso(NOW + 3 * DAY) }),
      ]),
    );
    const snapshot = await make(file).load();
    expect(sessionIds(snapshot.entries)).toEqual([sid(2), sid(3)]);
  });

  it('holds 64 entries at most: the oldest last-seen go first', async () => {
    const file = restoreFile();
    const many = Array.from({ length: 70 }, (_, i) => stored(i + 1, { lastSeenAt: iso(NOW - 100_000 + i) }));
    put(file, fileOf(many));
    const snapshot = await make(file).load();
    expect(snapshot.entries).toHaveLength(64);
    expect(sessionIds(snapshot.entries)[0]).toBe(sid(7));
    expect(sessionIds(snapshot.entries)[63]).toBe(sid(70));
  });
});

describe('begin', () => {
  it('a first start: no previous run, running is set and a run id is written', async () => {
    const file = restoreFile();
    const store = make(file);
    const started = await store.begin();
    expect(started).toEqual({ previous: null, entries: [] });
    expect(read(file)).toEqual({
      schema_version: 1,
      updatedAt: iso(NOW),
      running: true,
      runId: hex(0xa01),
      lastRun: null,
      entries: [],
    });
    expect(store.snapshot()).toMatchObject({ state: 'ok', running: true, runId: hex(0xa01) });
  });

  it('a file that still says running ended uncleanly: that run, at the last write, with the entries it held', async () => {
    const file = restoreFile();
    put(file, fileOf([stored(1), stored(2)], { running: true }));
    const started = await make(file).begin();
    expect(started.previous).toEqual({
      id: hex(0x5be),
      endedAtMs: NOW - 500,
      reason: 'unclean',
      forced: false,
      terminals: 2,
    });
    expect(sessionIds(started.entries)).toEqual([sid(1), sid(2)]);
    expect(read(file).lastRun).toEqual({
      id: hex(0x5be),
      endedAt: iso(NOW - 500),
      reason: 'unclean',
      forced: false,
      terminals: 2,
    });
  });

  it('after a clean end the previous run is the one the file recorded', async () => {
    const file = restoreFile();
    const lastRun = { id: hex(7), endedAt: iso(NOW - DAY), reason: 'restart', forced: true, terminals: 3 };
    put(file, fileOf([stored(1)], { lastRun }));
    const started = await make(file).begin();
    expect(started.previous).toEqual({
      id: hex(7),
      endedAtMs: NOW - DAY,
      reason: 'restart',
      forced: true,
      terminals: 3,
    });
    expect(read(file)).toMatchObject({ running: true, lastRun });
  });

  it('writes the list after the time to live was applied', async () => {
    const file = restoreFile();
    put(file, fileOf([stored(1, { lastSeenAt: iso(NOW - 15 * DAY) }), stored(2)]));
    await make(file).begin();
    expect(read(file).entries.map((e) => e['sessionId'])).toEqual([sid(2)]);
  });

  it('keeps a corrupt file once as .bad before it is replaced', async () => {
    const file = restoreFile();
    put(file, 'first damage');
    await make(file).begin();
    expect(readFileSync(`${file}.bad`, 'utf8')).toBe('first damage');
    put(file, 'second damage');
    await make(file).begin();
    expect(readFileSync(`${file}.bad`, 'utf8')).toBe('first damage');
    expect(read(file).running).toBe(true);
  });

  it('never writes over a file of a newer version', async () => {
    const file = restoreFile();
    const text = JSON.stringify(fileOf([stored(1)], { schema_version: 2 }));
    put(file, text);
    const store = make(file);
    await unwritable(store.begin());
    await unwritable(store.replace([entry(2)]));
    await unwritable(store.finish({ id: hex(1), endedAtMs: NOW, reason: 'stop', forced: false, terminals: 0 }));
    expect(readFileSync(file, 'utf8')).toBe(text);
    expect(readdirSync(path.dirname(file))).toEqual(['terminal-restore.json']);
  });
});

describe('replace and finish', () => {
  it('replace writes the whole list and keeps the header of this run', async () => {
    const file = restoreFile();
    let now = NOW;
    const store = make(file, { now: () => now });
    await store.begin();
    now += 1000;
    await store.replace([entry(1)]);
    expect(read(file)).toMatchObject({ updatedAt: iso(NOW + 1000), running: true, runId: hex(0xa01) });
    expect(read(file).entries).toEqual([stored(1)]);
    expect(store.snapshot().entries).toEqual([entry(1)]);
  });

  it('recreates a file that was deleted while the app ran', async () => {
    const file = restoreFile();
    const store = make(file);
    await store.begin();
    writeFileSync(file, '');
    await store.replace([entry(1)]);
    expect(read(file)).toMatchObject({ running: true, runId: hex(0xa01) });
  });

  it('a load while the run is open leaves the header of the run alone, whatever happened to the file', async () => {
    const file = restoreFile();
    const store = make(file);
    await store.begin();
    rmSync(file);
    expect((await store.load()).state).toBe('absent');
    await store.replace([entry(1)]);
    expect(read(file)).toMatchObject({ running: true, runId: hex(0xa01) });
  });

  it('never writes more than 64 entries', async () => {
    const file = restoreFile();
    const store = make(file);
    await store.begin();
    await store.replace(Array.from({ length: 70 }, (_, i) => entry(i + 1, { lastSeenAtMs: NOW - 1000 + i })));
    expect(read(file).entries).toHaveLength(64);
    expect(read(file).entries[0]?.['sessionId']).toBe(sid(7));
  });

  it('finish records the end of this run: not running, the last run, and the list in the same write when given', async () => {
    const file = restoreFile();
    let writes = 0;
    const store = make(file, {
      fs: {
        ...nodeUserFoldersFs,
        writeAtomic: (target, data) => {
          writes += 1;
          return nodeUserFoldersFs.writeAtomic(target, data);
        },
      },
    });
    await store.begin();
    writes = 0;
    await store.finish({ id: hex(0xa01), endedAtMs: NOW, reason: 'stop', forced: true, terminals: 1 }, [entry(1)]);
    expect(writes).toBe(1);
    expect(read(file)).toMatchObject({
      running: false,
      lastRun: { id: hex(0xa01), endedAt: iso(NOW), reason: 'stop', forced: true, terminals: 1 },
    });
    expect(read(file).entries).toEqual([stored(1)]);
  });

  it('requests mode 0600', async () => {
    const file = restoreFile();
    await make(file).begin();
    // Windows has no file modes: the profile ACL applies (ADR 0113), so only POSIX can be asserted.
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(file).isFile()).toBe(true);
  });

  it('runs overlapping changes one after another, in call order', async () => {
    const file = restoreFile();
    const events: string[] = [];
    const slow: RestoreStoreFs = {
      ...nodeUserFoldersFs,
      writeAtomic: async (target, data) => {
        events.push('start');
        await nodeUserFoldersFs.writeAtomic(target, data);
        events.push('end');
      },
    };
    const store = make(file, { fs: slow });
    await store.begin();
    events.length = 0;
    await Promise.all([store.replace([entry(1)]), store.replace([entry(2)])]);
    expect(events).toEqual(['start', 'end', 'start', 'end']);
    expect(read(file).entries).toEqual([stored(2)]);
  });

  it('a write that fails is state_unwritable, and the next one still runs', async () => {
    const file = restoreFile();
    let fail = false;
    const store = make(file, {
      fs: {
        ...nodeUserFoldersFs,
        writeAtomic: (target, data) =>
          fail ? Promise.reject(new Error('disk full')) : nodeUserFoldersFs.writeAtomic(target, data),
      },
    });
    await store.begin();
    fail = true;
    await unwritable(store.replace([entry(1)]));
    fail = false;
    await store.replace([entry(2)]);
    expect(read(file).entries).toEqual([stored(2)]);
  });

  it('a file that exists and cannot be read at all is not overwritten', async () => {
    const file = restoreFile();
    let writes = 0;
    const store = make(file, {
      fs: {
        readText: () => Promise.resolve({ kind: 'unreadable' }),
        writeAtomic: () => {
          writes += 1;
          return Promise.resolve();
        },
        keepCopy: () => Promise.resolve(),
      },
    });
    expect((await store.load()).state).toBe('corrupt');
    await unwritable(store.begin());
    expect(writes).toBe(0);
  });

  it('a load that throws is no throw of load', async () => {
    const store = make(restoreFile(), {
      fs: { ...nodeUserFoldersFs, readText: () => Promise.reject(new Error('boom')) },
    });
    expect((await store.load()).state).toBe('corrupt');
  });
});

describe('readRestoreSummary', () => {
  const options = { now: () => NOW, win32: true };

  it('counts the usable entries and names the run, and never writes', async () => {
    const file = restoreFile();
    const lastRun = { id: hex(7), endedAt: iso(NOW - DAY), reason: 'stop', forced: false, terminals: 2 };
    put(file, fileOf([stored(1), stored(2, { lastSeenAt: iso(NOW - 15 * DAY) })], { running: true, lastRun }));
    const writing: RestoreStoreFs = {
      ...nodeUserFoldersFs,
      writeAtomic: () => Promise.reject(new Error('a summary must not write')),
      keepCopy: () => Promise.reject(new Error('a summary must not copy')),
    };
    expect(await readRestoreSummary(file, writing, options)).toEqual({
      state: 'ok',
      running: true,
      entries: 1,
      lastRun: { id: hex(7), endedAtMs: NOW - DAY, reason: 'stop', forced: false, terminals: 2 },
      runId: hex(0x5be),
      updatedAtMs: NOW - 500,
    });
  });

  it('says absent for no file and corrupt for a damaged one, which it leaves alone', async () => {
    const file = restoreFile();
    expect(await readRestoreSummary(file)).toMatchObject({ state: 'absent', entries: 0, running: false });
    put(file, 'damage');
    expect(await readRestoreSummary(file)).toMatchObject({ state: 'corrupt', entries: 0 });
    expect(readdirSync(path.dirname(file))).toEqual(['terminal-restore.json']);
  });
});
