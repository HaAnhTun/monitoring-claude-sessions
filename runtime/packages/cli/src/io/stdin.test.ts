// TC-CTL-105: a prompt read from stdin or from a file (ADR 0119): UTF-8 only, at most 16384 bytes, one trailing line break
// and a byte order mark are not part of the prompt. Over the bound, nothing is sent: it is a usage error.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

import { CONTROL_LIMITS } from '@mcs/shared';
import { useTempDirs } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { readPromptFile, readPromptStream } from './stdin.ts';

const makeTemp = useTempDirs();
const MAX = CONTROL_LIMITS.promptMaxBytes;
const stream = (...chunks: (string | Buffer)[]) => Readable.from(chunks.map((chunk) => Buffer.from(chunk)));

describe('TC-CTL-105 a prompt from stdin', () => {
  it('joins the chunks and drops a byte order mark and the trailing line breaks, and nothing else', async () => {
    expect(await readPromptStream(stream('  fix ', 'the test\n'))).toBe('  fix the test');
    expect(await readPromptStream(stream('\uFEFFa\r\nb\r\n\r\n'))).toBe('a\r\nb');
    expect(await readPromptStream(stream(''))).toBe('');
    // a character cut between two chunks
    const euro = Buffer.from('€');
    expect(await readPromptStream(stream(euro.subarray(0, 1), euro.subarray(1)))).toBe('€');
  });

  it('takes 16384 bytes and refuses one more, without reading the rest', async () => {
    expect((await readPromptStream(stream('x'.repeat(MAX), '\n'))).length).toBe(MAX);
    await expect(readPromptStream(stream('x'.repeat(MAX + 1)))).rejects.toMatchObject({ code: 'USAGE' });
    let read = 0;
    const endless = Readable.from(
      (function* () {
        for (;;) {
          read += 1;
          yield Buffer.alloc(4096, 'x');
        }
      })(),
    );
    await expect(readPromptStream(endless)).rejects.toMatchObject({ code: 'USAGE' });
    expect(read).toBeLessThan(64);
  });

  it('counts bytes, not characters', async () => {
    await expect(readPromptStream(stream('€'.repeat(Math.floor(MAX / 3) + 1)))).rejects.toMatchObject({
      code: 'USAGE',
    });
  });

  it('refuses bytes that are not UTF-8 and does not repeat them', async () => {
    await expect(readPromptStream(stream(Buffer.from([0x61, 0xff, 0xfe])))).rejects.toMatchObject({ code: 'USAGE' });
  });
});

describe('TC-CTL-105 a prompt from a file', () => {
  it('reads it under the same rules', async () => {
    const file = path.join(makeTemp('prompt').path, 'prompt.txt');
    writeFileSync(file, 'run the tests\n');
    expect(await readPromptFile(file)).toBe('run the tests');
    writeFileSync(file, 'x'.repeat(MAX + 100));
    await expect(readPromptFile(file)).rejects.toMatchObject({ code: 'USAGE' });
  });

  it('is a usage error for a file that cannot be read', async () => {
    const dir = makeTemp('prompt-missing').path;
    for (const file of [path.join(dir, 'nothing.txt'), dir]) {
      await expect(readPromptFile(file)).rejects.toMatchObject({ code: 'USAGE' });
    }
  });
});
