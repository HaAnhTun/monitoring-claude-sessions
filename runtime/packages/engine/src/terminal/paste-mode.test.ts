import { describe, expect, it } from 'vitest';

import { Prng, seedFromEnv } from '../../test/support/prng.ts';
import { createPasteModeTracker } from './paste-mode.ts';
import type { PasteMode } from './types.ts';

const ESC = '\u001b';
const ON = `${ESC}[?2004h`;
const OFF = `${ESC}[?2004l`;

function after(...chunks: readonly (string | Uint8Array)[]): PasteMode {
  const tracker = createPasteModeTracker();
  for (const chunk of chunks) tracker.feed(typeof chunk === 'string' ? Buffer.from(chunk, 'latin1') : chunk);
  return tracker.value();
}

describe('TC-CTL-10 paste-mode tracker', () => {
  it('is unknown until the application says something', () => {
    expect(after()).toBe('unknown');
    expect(after('hello\r\n', `${ESC}[2J${ESC}[1;1H`)).toBe('unknown');
    expect(after('')).toBe('unknown');
  });

  it('follows the set and the reset of mode 2004, the last one winning', () => {
    expect(after(`banner${ON}prompt`)).toBe('on');
    expect(after(OFF)).toBe('off');
    expect(after(ON, OFF)).toBe('off');
    expect(after(`${OFF}${ON}${OFF}${ON}`)).toBe('on');
  });

  it('finds 2004 inside a parameter list', () => {
    expect(after(`${ESC}[?1049;2004h`)).toBe('on');
    expect(after(`${ESC}[?2004;1004h`)).toBe('on');
    expect(after(ON, `${ESC}[?1000;2004;1006l`)).toBe('off');
    expect(after(`${ESC}[?1;;2004h`)).toBe('on');
  });

  it('ignores other modes, other final bytes and a number that only contains 2004', () => {
    for (const noise of [
      `${ESC}[?1004h`,
      `${ESC}[?20040h`,
      `${ESC}[?12004h`,
      `${ESC}[?200h`,
      `${ESC}[2004h`,
      `${ESC}[?2004m`,
      `${ESC}[?2004$p`,
      `${ESC}[?2004 h`,
      `${ESC}[?2004:1h`,
      `${ESC}?2004h`,
      `[?2004h`,
    ]) {
      expect(after(noise), JSON.stringify(noise)).toBe('unknown');
      expect(after(ON, noise), JSON.stringify(noise)).toBe('on');
    }
  });

  it('turns off on a full reset and on a soft reset', () => {
    expect(after(ON, `${ESC}c`)).toBe('off');
    expect(after(ON, `${ESC}[!p`)).toBe('off');
    expect(after(`${ESC}c`, ON)).toBe('on');
  });

  it('keeps its state when a sequence is split at any byte', () => {
    for (const sequence of [ON, `${ESC}[?1049;2004h`]) {
      const bytes = Buffer.from(sequence, 'latin1');
      for (let at = 0; at <= bytes.length; at += 1) {
        expect(after(bytes.subarray(0, at), bytes.subarray(at)), `split at ${at}`).toBe('on');
      }
      expect(after(...[...bytes].map((byte) => Uint8Array.of(byte)))).toBe('on');
    }
    const reset = Buffer.from(`${ESC}[!p`, 'latin1');
    for (let at = 0; at <= reset.length; at += 1) {
      expect(after(ON, reset.subarray(0, at), reset.subarray(at)), `split at ${at}`).toBe('off');
    }
  });

  it('starts over when a byte cannot continue the sequence, and ESC starts a new one', () => {
    expect(after(`${ESC}[?20\r04h`)).toBe('unknown');
    expect(after(`${ESC}[?${ON}`)).toBe('on');
    expect(after(`${ESC}${ON}`)).toBe('on');
    expect(after(`${ESC}]0;title ${ESC}\\${ON}`)).toBe('on');
  });

  it('gives up on a parameter list longer than 32 characters', () => {
    const fits = `${ESC}[?${'1;'.repeat(14)}2004h`; // 28 + 4 parameter characters
    const over = `${ESC}[?${'1;'.repeat(15)}2004h`;
    expect(after(fits)).toBe('on');
    expect(after(over)).toBe('unknown');
    expect(after(`${ESC}[?${'9'.repeat(5000)}h`, ON)).toBe('on');
  });

  const seed = seedFromEnv(process.env, 960_010);
  it(`survives 1 MiB of hostile noise and still reads the next sequence (seed ${seed})`, () => {
    const prng = new Prng(seed);
    const alphabet = Buffer.from(`${ESC}[?;0123456789hlc!p abc\r\n\u0007\u009b`, 'latin1');
    const tracker = createPasteModeTracker();
    const noise = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < noise.length; i += 1)
      noise[i] = prng.chance(0.2) ? prng.int(256) : (alphabet[prng.int(alphabet.length)] ?? 0);
    tracker.feed(noise);
    expect(['on', 'off', 'unknown']).toContain(tracker.value());
    tracker.feed(Buffer.from(`\n${ON}`, 'latin1'));
    expect(tracker.value()).toBe('on');
    tracker.feed(Buffer.from(`\n${OFF}`, 'latin1'));
    expect(tracker.value()).toBe('off');
  });
});
