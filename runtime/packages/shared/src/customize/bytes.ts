// Sizes in UTF-8 bytes, which is what the budgets count.
import { utf8ByteLength } from './layout-port.ts';

const MARK = '...';

/** `text` in at most `maxBytes` bytes, cut between code points and marked with `...`. */
export function fitBytes(text: string, maxBytes: number): string {
  if (utf8ByteLength(text) <= maxBytes) return text;
  const room = Math.max(0, maxBytes - MARK.length);
  let kept = '';
  let used = 0;
  for (const point of text) {
    used += utf8ByteLength(point);
    if (used > room) break;
    kept += point;
  }
  return `${kept.trimEnd()}${MARK}`;
}

export { utf8ByteLength };
