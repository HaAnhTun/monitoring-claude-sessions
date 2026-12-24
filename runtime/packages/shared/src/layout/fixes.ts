// The one certain fix a finding may carry (ADR 0120): an RFC 6902 subset applied to plain JSON, and the proof that a fix
// does what it says before anyone is offered it. Nothing throws.
import type { LayoutDocument } from './document.ts';
import type { Finding, JsonPatchOp } from './findings.ts';
import { cloneJson } from './json.ts';
import { parseLayoutValue } from './parse.ts';

export type ApplyFixResult = { ok: true; value: unknown } | { ok: false; failedAt: number };

const INDEX = /^(?:0|[1-9]\d*)$/;

/** The segments of a JSON Pointer; `null` when the text is not one. */
function segmentsOf(path: string): string[] | null {
  if (path === '') return [];
  if (!path.startsWith('/')) return null;
  return path
    .slice(1)
    .split('/')
    .map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'));
}

/** The position a segment names in an array of `length` items; `-1` for none. */
function indexOf(segment: string, length: number): number {
  if (!INDEX.test(segment)) return -1;
  const index = Number(segment);
  return index < length ? index : -1;
}

/** An own property only: a path never reaches a prototype. */
function memberOf(holder: unknown, segment: string): unknown {
  if (typeof holder !== 'object' || holder === null || !Object.hasOwn(holder, segment)) return undefined;
  // `length` is an own property of an array, and no item of it
  if (Array.isArray(holder) && indexOf(segment, holder.length) === -1) return undefined;
  return Reflect.get(holder, segment);
}

/** Writes into `holder`, which is a private copy. */
function patchArray(holder: unknown[], segment: string, op: JsonPatchOp['op'], value: unknown): boolean {
  if (op === 'add') {
    const index = segment === '-' ? holder.length : indexOf(segment, holder.length + 1);
    if (index === -1) return false;
    holder.splice(index, 0, value);
    return true;
  }
  const index = indexOf(segment, holder.length);
  if (index === -1) return false;
  if (op === 'replace') holder.splice(index, 1, value);
  else holder.splice(index, 1);
  return true;
}

function patchObject(holder: object, key: string, op: JsonPatchOp['op'], value: unknown): boolean {
  if (op !== 'add' && !Object.hasOwn(holder, key)) return false;
  if (op === 'remove') return Reflect.deleteProperty(holder, key);
  // `defineProperty` makes an own property even of `__proto__`, as `JSON.parse` does
  return Reflect.defineProperty(holder, key, { value, enumerable: true, writable: true, configurable: true });
}

/** The new root, or `undefined` when the entry does not apply. */
function patch(root: unknown, { op, path, value }: JsonPatchOp): { root: unknown } | undefined {
  const segments = segmentsOf(path);
  if (segments === null || (op !== 'remove' && value === undefined)) return undefined;
  const copy = value === undefined ? undefined : cloneJson(value);
  const last = segments.pop();
  if (last === undefined) return op === 'remove' ? undefined : { root: copy };
  let holder = root;
  for (const segment of segments) holder = memberOf(holder, segment);
  if (typeof holder !== 'object' || holder === null) return undefined;
  const done = Array.isArray(holder) ? patchArray(holder, last, op, copy) : patchObject(holder, last, op, copy);
  return done ? { root } : undefined;
}

/**
 * The entries of a fix in order, all or none. The value is any JSON: a document, the raw object of a file that does not
 * parse yet, or a request of operations. The input is never written to.
 */
export function applyFix(value: unknown, fix: readonly JsonPatchOp[]): ApplyFixResult {
  let index = 0;
  try {
    let root: unknown = cloneJson(value);
    for (const entry of fix) {
      const done = patch(root, entry);
      if (done === undefined) return { ok: false, failedAt: index };
      root = done.root;
      index += 1;
    }
    return { ok: true, value: root };
  } catch {
    // a value too deep to copy
    return { ok: false, failedAt: index };
  }
}

const keyOf = (finding: Finding): string => `${finding.code} ${finding.path}`;
const errorsOf = (findings: readonly Finding[]): string[] => findings.filter((f) => f.severity === 'error').map(keyOf);

/**
 * The findings with only the fixes that are proved: the fixed document parses, `check` no longer reports the finding, and it
 * reports no error that the document did not have. `before` is the whole, uncut answer of `check` for `doc`.
 */
export function certifyFixes(
  doc: LayoutDocument,
  findings: readonly Finding[],
  before: readonly Finding[],
  check: (doc: LayoutDocument) => Finding[],
): Finding[] {
  const known = new Set(errorsOf(before));
  const proved = (finding: Finding, fix: readonly JsonPatchOp[]): boolean => {
    const applied = applyFix(doc, fix);
    if (!applied.ok) return false;
    const parsed = parseLayoutValue(applied.value);
    if (!parsed.ok) return false;
    const after = check(parsed.doc);
    return !after.some((f) => keyOf(f) === keyOf(finding)) && errorsOf(after).every((error) => known.has(error));
  };
  return findings.map((finding) => {
    const { fix, ...rest } = finding;
    return fix === undefined || proved(finding, fix) ? finding : rest;
  });
}
