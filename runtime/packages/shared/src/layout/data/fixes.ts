// The repairs the data validator proposes (ADR 0131), and the one bound on what a message repeats. A fix is proposed only
// when one candidate qualifies and it changes that token alone; `validateDataPanelConfig` proves it before anyone sees it.
import { jsonPointer, safePointer, type JsonPatchOp } from '../findings.ts';
import { JsonValueSchema, type JsonValue } from '../json.ts';
import { nearNames } from '../parse.ts';
import { sanitizeCellText } from '../safe-text.ts';

export type Segments = readonly PropertyKey[];

/** The most characters of a key or token of a config that a finding repeats. */
export const KEY_TOKEN_MAX_CHARS = 40;

export function shortToken(text: string): string {
  return sanitizeCellText(text, KEY_TOKEN_MAX_CHARS);
}

/** `undefined` when the path had to be cut: a cut path names another value, so no fix may use it. */
function wholePointer(segments: Segments): string | undefined {
  const path = safePointer(segments);
  return path === jsonPointer(segments) ? path : undefined;
}

export function replaceFix(segments: Segments, value: JsonValue): JsonPatchOp[] | undefined {
  const path = wholePointer(segments);
  return path === undefined ? undefined : [{ op: 'replace', path, value }];
}

export interface Suggestion {
  /** The names the given one may stand for. */
  readonly near: string[];
  /** Set when there is exactly one. */
  readonly only: string | undefined;
}

export function suggest(given: string, known: readonly string[]): Suggestion {
  const near = nearNames(given, known);
  const [first, more] = near;
  return { near, only: more === undefined ? first : undefined };
}

export interface KeyRepair extends Suggestion {
  readonly key: string;
  readonly fix: JsonPatchOp[] | undefined;
}

/**
 * For each unknown key of one object, the known keys it may stand for and the rename. No rename when the name is taken,
 * when two keys stand for it (the second would overwrite the first) or when `accepts` refuses the value under it.
 */
export function keyRepairs(
  holder: Readonly<Record<string, unknown>>,
  at: Segments,
  keys: readonly string[],
  known: readonly string[],
  accepts: (name: string, value: JsonValue) => boolean = () => true,
): KeyRepair[] {
  const read = keys.map((key) => ({ key, ...suggest(key, known) }));
  const claims = new Map<string, number>();
  for (const { only } of read) if (only !== undefined) claims.set(only, (claims.get(only) ?? 0) + 1);
  return read.map((repair) => {
    const { key, only } = repair;
    const from = wholePointer([...at, key]);
    if (from === undefined || only === undefined || claims.get(only) !== 1 || Object.hasOwn(holder, only)) {
      return { ...repair, fix: undefined };
    }
    const value = JsonValueSchema.safeParse(holder[key]);
    if (!value.success || !accepts(only, value.data)) return { ...repair, fix: undefined };
    const fix: JsonPatchOp[] = [
      { op: 'add', path: jsonPointer([...at, only]), value: value.data },
      { op: 'remove', path: from },
    ];
    return { ...repair, fix };
  });
}
