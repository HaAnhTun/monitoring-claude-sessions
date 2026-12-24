import { describe, expect, it } from 'vitest';

import { sanitizeUntrusted } from './sanitize.ts';

const chars = (...codes: number[]): string => String.fromCodePoint(...codes);

describe('TC-CTL-20 untrusted text of an agent', () => {
  it('drops control, format, separator and lone surrogate characters', () => {
    const hostile = [
      'a',
      chars(0x1b), // ESC
      'b',
      chars(0x07), // BEL
      'c',
      chars(0x202e), // right-to-left override
      'd',
      chars(0x200b), // zero width space
      'e',
      chars(0x9b), // C1 CSI
      'f',
      '\ud800',
      'g',
    ].join('');
    expect(sanitizeUntrusted(hostile, { keepLines: false, maxChars: 80 })).toEqual({
      text: 'abcdefg',
      truncated: false,
    });
  });

  it('turns line breaks and tabs into one space when lines are not kept', () => {
    const text = `  one\r\ntwo\tthree\n\n\nfour${chars(0x2028)}five${chars(0x2029)}six  `;
    expect(sanitizeUntrusted(text, { keepLines: false, maxChars: 80 }).text).toBe('one two three four five six');
  });

  it('keeps LF and TAB, and no other control character, when lines are kept', () => {
    const text = `one\r\ntwo\rthree\n\tfour${chars(0x0b)}${chars(0x1b)}[31m`;
    expect(sanitizeUntrusted(text, { keepLines: true, maxChars: 80 }).text).toBe('one\ntwo\nthree\n\tfour[31m');
  });

  it('cuts by code points, never inside a surrogate pair, and says so', () => {
    const emoji = chars(0x1f600);
    const cut = sanitizeUntrusted(emoji.repeat(5), { keepLines: false, maxChars: 3 });
    expect(cut).toEqual({ text: emoji.repeat(3), truncated: true });
    expect(cut.text.isWellFormed()).toBe(true);
    expect(sanitizeUntrusted('abc', { keepLines: false, maxChars: 3 }).truncated).toBe(false);
  });

  it('answers the empty string for text that holds nothing visible', () => {
    expect(sanitizeUntrusted(` \n${chars(0x1b, 0x200b)} `, { keepLines: false, maxChars: 80 }).text).toBe('');
  });
});
