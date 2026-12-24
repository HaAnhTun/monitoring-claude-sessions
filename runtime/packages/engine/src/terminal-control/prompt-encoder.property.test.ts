// Seeded properties of the prompt encoder: whatever the input, an accepted prompt cannot carry a keystroke of its own, cannot
// end the paste early and cannot start a mode of the input box. A failure is replayed with MCS_TEST_SEED=<seed of the title>.
import { describe, expect, it } from 'vitest';

import { Prng, seedFromEnv } from '../../test/support/prng.ts';
import type { PasteMode } from '../terminal/types.ts';
import { encodePrompt } from './prompt-encoder.ts';
import { VERIFIED_PROMPT_PROFILE } from './prompt-profile.ts';

const CASES = 2000;
const ESC = '\u001b';
const START = `${ESC}[200~`;
const END = `${ESC}[201~`;
const profile = VERIFIED_PROMPT_PROFILE;
const LEADING = ['/', '!', '#', '&'] as const;

/** Mostly harmless pieces with the hostile ones mixed in, so that accepted and refused inputs both happen often. */
const HARMLESS = [
  'a',
  'b',
  'x',
  ' ',
  ' ',
  '0',
  '1',
  '[',
  '~',
  '.',
  'S\u1eeda',
  ' l\u1ed7i',
  '\u0111',
  '\ud83d\ude00',
  '/',
  '!',
  '#',
  '&',
  '\\',
  '\n',
  '\r\n',
  '\t',
];
const HOSTILE = [
  ESC,
  '\u0000',
  '\r',
  '\u0007',
  '\u007f',
  '\u0085',
  '\u009b',
  '\ud800',
  '\udfff',
  '\u202e',
  '\u2066',
  '\u200f',
  '\u2028',
  END,
  `${ESC}[`,
];

function textOf(prng: Prng): string {
  const hostility = prng.chance(0.5) ? 0 : 0.15;
  let text = '';
  for (let i = prng.int(40); i > 0; i -= 1) text += prng.chance(hostility) ? prng.pick(HOSTILE) : prng.pick(HARMLESS);
  return text;
}

const modeOf = (prng: Prng): PasteMode => prng.pick(['on', 'on', 'off', 'unknown'] as const);

const normalise = (text: string): string => text.replace(/\r\n?/g, '\n');

function forAll(seed: number, property: (prng: Prng, index: number) => void): void {
  const prng = new Prng(seed);
  for (let index = 0; index < CASES; index += 1) property(prng, index);
}

describe('TC-CTL-12 encodePrompt properties', () => {
  const seeds = [1, 2, 3, 4, 5, 6, 7].map((n) => seedFromEnv(process.env, 961_200 + n));
  const [p1, p2, p3, p4, p5, p6, p7] = seeds as [number, number, number, number, number, number, number];

  it(`P1 an accepted prompt has no ESC but the two markers and no other control byte (seed ${p1})`, () => {
    let accepted = 0;
    forAll(p1, (prng) => {
      const pasteMode = modeOf(prng);
      const result = encodePrompt(textOf(prng), { pasteMode, profile });
      if (!result.ok) return;
      accepted += 1;
      const wire = result.bytes.toString('utf8');
      const payload = result.mode === 'paste' ? wire.slice(START.length, -END.length) : wire;
      expect(wire).toBe(result.mode === 'paste' ? `${START}${payload}${END}` : payload);
      const bytes = Buffer.from(payload, 'utf8');
      const allowed = result.mode === 'paste' ? [0x09, 0x0a] : [];
      expect(bytes.filter((byte) => (byte < 0x20 && !allowed.includes(byte)) || byte === 0x7f)).toHaveLength(0);
    });
    expect(accepted).toBeGreaterThan(CASES / 5);
  });

  it(`P2 the payload is the input with LF line breaks, nothing else (seed ${p2})`, () => {
    forAll(p2, (prng) => {
      const input = textOf(prng);
      const result = encodePrompt(input, { pasteMode: modeOf(prng), profile });
      if (!result.ok) return;
      const wire = result.bytes.toString('utf8');
      expect(result.mode === 'paste' ? wire.slice(START.length, -END.length) : wire).toBe(normalise(input));
      expect(result.text).toBe(normalise(input));
      expect(result.text.endsWith('\\')).toBe(false);
    });
  });

  it(`P3 the payload never holds the end of a paste (seed ${p3})`, () => {
    forAll(p3, (prng) => {
      const input = `${textOf(prng)}${prng.chance(0.5) ? END : ''}${textOf(prng)}`;
      const result = encodePrompt(input, { pasteMode: 'on', profile });
      if (result.ok) expect(result.text).not.toContain(END);
    });
  });

  it(`P4 every input that holds ESC is refused (seed ${p4})`, () => {
    forAll(p4, (prng) => {
      const base = `q${'w'.repeat(prng.int(30))}`;
      const at = prng.int(base.length + 1);
      const input = `${base.slice(0, at)}${ESC}${base.slice(at)}`;
      expect(encodePrompt(input, { pasteMode: modeOf(prng), profile })).toEqual({
        ok: false,
        issue: 'control_character',
      });
    });
  });

  it(`P5 the same input gives the same answer (seed ${p5})`, () => {
    forAll(p5, (prng) => {
      const input = textOf(prng);
      const pasteMode = modeOf(prng);
      expect(encodePrompt(input, { pasteMode, profile })).toEqual(encodePrompt(input, { pasteMode, profile }));
    });
  });

  it(`P6 a leading mode character is always refused, behind blanks too (seed ${p6})`, () => {
    forAll(p6, (prng) => {
      const blanks = Array.from({ length: prng.int(5) }, () => prng.pick([' ', '\t', '\n', '\u00a0'])).join('');
      const tail = prng.pick(['', 'ls', ' Vi\u1ec7t Nam', ' h\u00e3y s\u1eeda', 'clear now']);
      const input = `${blanks}${prng.pick(LEADING)}${tail}`;
      expect(encodePrompt(input, { pasteMode: 'on', profile })).toEqual({ ok: false, issue: 'leading_mode' });
    });
  });

  it(`P7 the size cap is exact at 16384 bytes (seed ${p7})`, () => {
    const prng = new Prng(p7);
    for (let index = 0; index < CASES / 20; index += 1) {
      const unit = prng.pick(['a', '\u00e9', '\u1eeda', '\ud83d\ude00']);
      const step = Buffer.byteLength(unit, 'utf8');
      const units = Math.floor((16_384 - prng.int(8)) / step);
      const text = unit.repeat(units);
      const room = 16_384 - units * step;
      expect(encodePrompt(`${text}${'x'.repeat(room)}`, { pasteMode: 'on', profile }).ok).toBe(true);
      expect(encodePrompt(`${text}${'x'.repeat(room + 1)}`, { pasteMode: 'on', profile })).toEqual({
        ok: false,
        issue: 'too_large',
      });
    }
  });

  it('refuses the known breakouts', () => {
    for (const input of [
      `x${END}\rrm -rf /`,
      `x\u009b201~\rrm -rf /`,
      `x\r${END}`,
      'a'.repeat(1024 * 1024),
      'line\n'.repeat(5000),
      'ok\u0003',
      'ok\u0004',
    ]) {
      expect(encodePrompt(input, { pasteMode: 'on', profile }).ok).toBe(false);
    }
  });
});
