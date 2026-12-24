// Text a person reads in a frame header or a table cell (ADR 0120): a bidirectional override would reorder it, and a
// zero-width or control code point would hide part of it.
import { z } from 'zod';

import { ASSUMPTION_MAX_CHARS, REQUEST_MAX_CHARS } from './limits.ts';

/** Letters and marks that render as nothing although their Unicode category is not a format or control one. */
const INVISIBLE = [0x34f, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x3164, 0xffa0];

// written as escapes: several of them combine with a neighbour inside a character class
const UNSAFE_CLASS = [
  String.raw`\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}`,
  ...INVISIBLE.map((cp) => `\\u{${cp.toString(16)}}`),
].join('');

/** One control, bidirectional, zero-width or unpaired surrogate code point. */
export const UNSAFE_TEXT = new RegExp(`[${UNSAFE_CLASS}]`, 'u');

const UNSAFE_ALL = new RegExp(UNSAFE_TEXT.source, 'gu');
/** Tabs and every line break. */
const BREAKS = new RegExp(`[\\t\\n\\v\\f\\r${String.fromCodePoint(0x85, 0x2028, 0x2029)}]+`, 'gu');

export function isSafeText(text: string): boolean {
  return !UNSAFE_TEXT.test(text);
}

const CELL_MAX_CHARS = 200;
const ELLIPSIS = '...';

/**
 * Untrusted text for one line of output: breaks become one space, unsafe code points are removed, and a longer value is cut
 * to `maxChars` code points with an ASCII ellipsis, never inside a surrogate pair.
 */
export function sanitizeCellText(text: string, maxChars: number = CELL_MAX_CHARS): string {
  // by code point, so a surrogate pair is never cut
  const chars = Array.from(text.replace(BREAKS, ' ').replace(UNSAFE_ALL, ''));
  if (chars.length <= maxChars) return chars.join('');
  if (maxChars <= ELLIPSIS.length) return chars.slice(0, maxChars).join('');
  return `${chars.slice(0, maxChars - ELLIPSIS.length).join('')}${ELLIPSIS}`;
}

/** The `params.issue` of a refused text, read by the parser. */
export const UNSAFE_TEXT_ISSUE = 'unsafe_text';

export function safeText(schema: z.ZodString) {
  return schema.refine(isSafeText, {
    message: 'the text holds a control, bidirectional or zero-width character',
    params: { issue: UNSAFE_TEXT_ISSUE },
  });
}

/** The person's words behind a proposal. */
export const RequestTextSchema = safeText(z.string().max(REQUEST_MAX_CHARS));
/** One thing an agent decided by itself. */
export const AssumptionTextSchema = safeText(z.string().max(ASSUMPTION_MAX_CHARS));
