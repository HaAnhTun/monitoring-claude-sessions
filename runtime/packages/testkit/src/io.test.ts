// The open-handle writer (06 6.2 `io.ts`): one file descriptor for every line, held open between the lines and after the last
// one, the way a live client writes its transcript. `setAge` states the age of a file from the clock of the fixture.
import type * as Fs from 'node:fs';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { FILE_HOLDER_SKIP_REASON, holdFileOpen } from './file-holder.ts';
import { appendWithOpenHandle, setAge } from './io.ts';
import { useTempDirs } from './temp.ts';
import { waitFor } from './wait.ts';

const calls = vi.hoisted(() => ({
  opened: [] as { path: string; fd: number }[],
  written: [] as number[],
  closed: [] as number[],
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>();
  return {
    ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      const fd = actual.openSync(...args);
      calls.opened.push({ path: String(args[0]), fd });
      return fd;
    },
    writeSync: (fd: number, buffer: NodeJS.ArrayBufferView, offset?: number) => {
      calls.written.push(fd);
      return actual.writeSync(fd, buffer, offset);
    },
    closeSync: (fd: number) => {
      calls.closed.push(fd);
      actual.closeSync(fd);
    },
  };
});

const makeTemp = useTempDirs();
const LINES = ['{"type":"FIXTURE one"}', '{"type":"FIXTURE two é"}', '{"type":"FIXTURE three"}'];

const bytesOf = (lines: readonly string[]): number => lines.reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0);

describe('appendWithOpenHandle', () => {
  it('writes every line through the one file descriptor it opened, then closes it', async () => {
    const file = join(makeTemp('io').path, 'a.jsonl');
    writeFileSync(file, '{"type":"FIXTURE zero"}\n');
    const before = statSync(file).size;
    calls.opened.length = 0;
    calls.written.length = 0;
    calls.closed.length = 0;

    const result = await appendWithOpenHandle(file, LINES, { holdMs: 1, gapMs: 1 });

    expect(calls.opened.filter((call) => call.path === file)).toEqual([{ path: file, fd: result.fd }]);
    expect(result.writes).toBeGreaterThanOrEqual(LINES.length);
    expect(calls.written).toEqual(Array.from({ length: result.writes }, () => result.fd));
    expect(calls.closed).toContain(result.fd);
    expect(statSync(file).size).toBe(before + bytesOf(LINES));
    expect(readFileSync(file, 'utf8').split('\n')).toEqual(['{"type":"FIXTURE zero"}', ...LINES, '']);
  });

  it('keeps the handle open between the lines: the first line is readable before the last one is written', async () => {
    const file = join(makeTemp('io-gap').path, 'a.jsonl');
    let done = false;
    const writing = appendWithOpenHandle(file, LINES.slice(0, 2), { holdMs: 1, gapMs: 500 }).then((result) => {
      done = true;
      return result;
    });
    await waitFor(
      () => Promise.resolve(statSync(file, { throwIfNoEntry: false })?.size === bytesOf(LINES.slice(0, 1))),
      { what: 'the first line alone', timeoutMs: 5000, intervalMs: 5 },
    );
    expect(done).toBe(false);
    await writing;
    expect(statSync(file).size).toBe(bytesOf(LINES.slice(0, 2)));
  });

  it('does not double a line feed that a line already has', async () => {
    const file = join(makeTemp('io-lf').path, 'a.jsonl');
    await appendWithOpenHandle(file, ['{"a":1}\n'], { holdMs: 0, gapMs: 0 });
    expect(readFileSync(file, 'utf8')).toBe('{"a":1}\n');
  });

  it.skipIf(FILE_HOLDER_SKIP_REASON !== null)(
    'appends while another program holds the file open without sharing delete (Windows)',
    async () => {
      const file = join(makeTemp('io-held').path, 'a.jsonl');
      writeFileSync(file, '');
      const holder = await holdFileOpen(file, 20_000);
      try {
        await appendWithOpenHandle(file, LINES, { holdMs: 0, gapMs: 0 });
        expect(statSync(file).size).toBe(bytesOf(LINES));
      } finally {
        await holder?.stop();
      }
    },
  );
});

describe('setAge', () => {
  it('sets the modification time to the age before the given now', async () => {
    const file = join(makeTemp('io-age').path, 'a.jsonl');
    writeFileSync(file, 'FIXTURE\n');
    const now = Date.UTC(2026, 9, 11, 14, 0, 0);
    await setAge(file, now, 600);
    expect(statSync(file).mtimeMs).toBe(now - 600_000);
  });
});
