// Makes text that an agent chose safe to keep and to show: no control, format or separator character and no lone surrogate,
// so it holds no terminal sequence, no bidi override and no invisible text. It is still untrusted text wherever it is shown.

export interface SanitizeOptions {
  /** True: line breaks become LF and LF and TAB stay. False: every run of blanks and line breaks becomes one space. */
  readonly keepLines: boolean;
  /** The most code points that stay. */
  readonly maxChars: number;
}

export interface Sanitized {
  readonly text: string;
  /** The text was longer than `maxChars`. */
  readonly truncated: boolean;
}

/** Control, format (bidi and zero width among them), line and paragraph separator, lone surrogate. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu;
/** The hidden characters that part words: they become a blank, so that the words do not run together. */
const BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]/g;

export function sanitizeUntrusted(input: string, o: SanitizeOptions): Sanitized {
  const unix = input.replace(/\r\n?/g, '\n');
  const visible = o.keepLines
    ? unix.replace(HIDDEN, (char) => (char === '\n' || char === '\t' ? char : ''))
    : unix.replace(BREAKS, ' ').replace(HIDDEN, '').replace(/\s+/g, ' ');
  const points = Array.from(visible.trim());
  const truncated = points.length > o.maxChars;
  return { text: (truncated ? points.slice(0, o.maxChars) : points).join('').trimEnd(), truncated };
}
