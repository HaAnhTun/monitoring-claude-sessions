import { describe, expect, it } from 'vitest';

import { AssumptionTextSchema, RequestTextSchema, isSafeText, sanitizeCellText } from './safe-text.ts';

const chr = (cp: number): string => String.fromCodePoint(cp);
const hex = (cp: number): string => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;

const UNSAFE = [
  0x00, 0x09, 0x0a, 0x0d, 0x1b, 0x1f, 0x7f, 0x85, 0x9f, 0xad, 0x61c, 0x180e, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f,
  0x2028, 0x2029, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2064, 0x2066, 0x2067, 0x2068, 0x2069, 0x206f, 0x34f,
  0x115f, 0x1160, 0x3164, 0xfeff, 0xffa0, 0xfff9, 0xd800, 0xdfff, 0xe0001, 0xe0041,
];

describe('safe text', () => {
  it('LAY-L1a calls every control, bidirectional and zero-width code point unsafe', () => {
    for (const cp of UNSAFE) expect(isSafeText(`a${chr(cp)}b`), hex(cp)).toBe(false);
  });

  it('LAY-L1a keeps ordinary text, accents, combining marks and emoji', () => {
    const accented = `Th${chr(0x1ed1)}ng k${chr(0xea)} e${chr(0x301)}`;
    for (const text of ['', 'Agent A', accented, chr(0x1f642), `${chr(0x2764)}${chr(0xfe0f)}`, 'a / b <c>']) {
      expect(isSafeText(text), text).toBe(true);
    }
  });

  it('LAY-L1a refuses unsafe text in a request and an assumption, and bounds their length', () => {
    for (const schema of [RequestTextSchema, AssumptionTextSchema]) {
      expect(schema.safeParse('move tokens right').success).toBe(true);
      expect(schema.safeParse(`move${chr(0x202e)}`).success).toBe(false);
      expect(schema.safeParse('two\nlines').success).toBe(false);
    }
    expect(RequestTextSchema.safeParse('a'.repeat(500)).success).toBe(true);
    expect(RequestTextSchema.safeParse('a'.repeat(501)).success).toBe(false);
    expect(AssumptionTextSchema.safeParse('a'.repeat(201)).success).toBe(false);
  });

  it('LAY-L1a sanitizes a cell: line breaks become one space, unsafe code points go, the clip keeps pairs', () => {
    const table: readonly [string, number, string][] = [
      ['plain', 20, 'plain'],
      ['two\r\n\tlines', 20, 'two lines'],
      [`a${chr(0x2028)}b${chr(0x85)}c`, 20, 'a b c'],
      [`a${chr(0x202e)}b${chr(0x200b)}c${chr(0)}d`, 20, 'abcd'],
      [`a${chr(0xd800)}b${chr(0xdc00)}`, 20, 'ab'],
      ['abcdefgh', 8, 'abcdefgh'],
      ['abcdefghi', 8, 'abcde...'],
      [chr(0x1f642).repeat(6), 5, `${chr(0x1f642).repeat(2)}...`],
      ['abcdef', 2, 'ab'],
      ['abc', 0, ''],
      ['', 5, ''],
    ];
    for (const [input, max, expected] of table) expect(sanitizeCellText(input, max), input).toBe(expected);
  });

  it('LAY-L1a clips a very long value to the default width', () => {
    const out = sanitizeCellText('x'.repeat(50_000));
    expect(out).toHaveLength(200);
    expect(out.endsWith('...')).toBe(true);
  });
});
