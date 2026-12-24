// Text or value to a layout document, or findings (ADR 0120). Nothing throws out of this module: the engine that calls it
// holds every terminal.
import type { z } from 'zod';

import { LayoutDocumentSchema, type LayoutDocument } from './document.ts';
import { jsonPointer, makeFinding, safePointer, sortFindings, type Finding, type JsonPatchOp } from './findings.ts';
import { certifyFixes } from './fixes.ts';
import { jsonShapeFindings } from './json-shape.ts';
import { JsonValueSchema, isPlainObject, utf8ByteLength, type JsonValue } from './json.ts';
import { FINDINGS_MAX, LAYOUT_MAX_BYTES, PATH_SEGMENT_MAX } from './limits.ts';
import { migrateLayout } from './migrate.ts';
import { UNSAFE_TEXT_ISSUE, sanitizeCellText } from './safe-text.ts';

export type ParseLayoutResult = { ok: true; doc: LayoutDocument } | { ok: false; findings: Finding[] };

type Path = readonly PropertyKey[];
type Issue = z.core.$ZodIssue;

const fail = (...findings: Finding[]): ParseLayoutResult => ({
  ok: false,
  findings: sortFindings(findings).slice(0, FINDINGS_MAX),
});

function valueAt(raw: unknown, path: Path): unknown {
  let at = raw;
  for (const part of path) {
    if (typeof at !== 'object' || at === null || !Object.hasOwn(at, part)) return undefined;
    at = Reflect.get(at, part);
  }
  return at;
}

/** What kind of place a path of the document is. */
type Place = 'document' | 'panel' | 'node' | 'child' | 'size' | 'text' | 'id' | 'other';

function placeOf(path: Path): Place {
  const [head, second, third] = path;
  if (head === undefined) return 'document';
  if (head === 'id' && path.length === 1) return 'id';
  if (head === 'title' || head === 'description') return 'text';
  if (head === 'panels') {
    if (second === undefined) return 'other';
    if (path.length === 2) return 'panel';
    if (third === 'title') return 'text';
    return third === 'use' ? 'id' : 'other';
  }
  if (head !== 'root') return 'other';
  // root, then any number of `children`, index, `node`
  let at = 1;
  while (path[at] === 'children' && path[at + 2] === 'node') at += 3;
  const rest = path.slice(at);
  if (rest.length === 0) return 'node';
  if (rest[0] === 'active' || (rest[0] === 'items' && rest.length === 2)) return 'id';
  if (rest[0] === 'id') return 'id';
  if (rest[0] !== 'children' || rest.length < 2) return 'other';
  if (rest.length === 2) return 'child';
  return rest[2] === 'size' || rest[2] === 'min' ? 'size' : 'other';
}

const NODE_KEYS: Readonly<Record<string, readonly string[]>> = {
  panel: ['type', 'id'],
  tabs: ['type', 'active', 'items'],
  split: ['type', 'dir', 'children'],
};

/** The keys the format knows at this place, for `didYouMean`. */
function knownKeys(raw: unknown, path: Path): readonly string[] {
  switch (placeOf(path)) {
    case 'document':
      return ['schema', 'id', 'title', 'description', 'narrow', 'root', 'panels'];
    case 'panel':
      return ['use', 'title', 'config'];
    case 'child':
      return ['size', 'min', 'node'];
    case 'text':
      return ['en', 'vi'];
    case 'node': {
      const type = valueAt(raw, [...path, 'type']);
      return typeof type === 'string' && Object.hasOwn(NODE_KEYS, type) ? (NODE_KEYS[type] ?? []) : [];
    }
    case 'id':
    case 'size':
    case 'other':
      return [];
  }
}

const NEAR = 2;

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const change = (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(change, (row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

/** The known names a mistyped one may stand for. A fix is certain only when there is exactly one. */
export function nearNames(given: string, known: readonly string[]): string[] {
  if (given.length > PATH_SEGMENT_MAX) return [];
  return known.filter((name) => {
    const distance = editDistance(given, name);
    return distance <= NEAR && distance < name.length;
  });
}

function unknownKey(
  raw: unknown,
  objectPath: Path,
  key: string,
  near: string[],
  claimed: ReadonlyMap<string, number>,
): Finding {
  const keyPath = [...objectPath, key];
  const path = safePointer(keyPath);
  // a cut path names the object or one of its ancestors: a `remove` of it would delete far more than the key
  const whole = path === jsonPointer(keyPath);
  const message = `unknown key "${sanitizeCellText(key, PATH_SEGMENT_MAX)}"`;
  if (near.length === 0) return makeFinding('field_unknown', path, { message });
  const [only, more] = near;
  const holder = valueAt(raw, objectPath);
  let fix: JsonPatchOp[] | undefined;
  const certain = whole && only !== undefined && more === undefined && claimed.get(only) === 1;
  if (certain && isPlainObject(holder) && !Object.hasOwn(holder, only)) {
    const value = JsonValueSchema.safeParse(holder[key]);
    if (value.success) {
      fix = [
        { op: 'add', path: safePointer([...objectPath, only]), value: value.data },
        { op: 'remove', path },
      ];
    }
  }
  return makeFinding('field_unknown', path, { message, hint: { didYouMean: near }, fix });
}

/** The unknown keys of one object. Two keys that stand for one name get no fix: the second would overwrite the first. */
function unknownKeys(raw: unknown, objectPath: Path, keys: readonly string[]): Finding[] {
  const known = knownKeys(raw, objectPath);
  const read = keys.map((key) => ({ key, near: nearNames(key, known) }));
  const claimed = new Map<string, number>();
  for (const { near } of read) {
    const [only, more] = near;
    if (only !== undefined && more === undefined) claimed.set(only, (claimed.get(only) ?? 0) + 1);
  }
  return read.map(({ key, near }) => unknownKey(raw, objectPath, key, near, claimed));
}

/** A missing root, or a root that is a split or a tab group of nothing. */
function isEmptyRoot(raw: unknown, path: Path): boolean {
  if (path[0] !== 'root') return false;
  const value = valueAt(raw, path);
  if (path.length === 1) return value === undefined || value === null;
  return path.length === 2 && (path[1] === 'children' || path[1] === 'items') && Array.isArray(value) && !value.length;
}

const customKind = (issue: Issue, name: string): unknown =>
  issue.code === 'custom' ? valueAt(issue.params, [name]) : undefined;

function findingsOf(raw: unknown, issue: Issue, base: Path): Finding[] {
  const path = [...base, ...issue.path];
  const at = safePointer(path);
  const place = placeOf(path);
  const message = sanitizeCellText(issue.message);
  if (isEmptyRoot(raw, path)) return [makeFinding('root_empty', at)];
  if (place === 'size') {
    const size = path.findIndex((part, i) => i > 0 && (part === 'size' || part === 'min'));
    return [makeFinding('size_invalid', safePointer(path.slice(0, size + 1)))];
  }
  if (issue.code === 'unrecognized_keys') return unknownKeys(raw, path, issue.keys);
  if (issue.code === 'invalid_key') {
    const inPanels = path.length === 2 && path[0] === 'panels';
    return [makeFinding(inPanels ? 'id_invalid' : 'layout_schema', at, { message })];
  }
  if (customKind(issue, 'finding') === 'config_too_large') return [makeFinding('config_too_large', at, { message })];
  if (customKind(issue, 'finding') === 'notes_too_large') return [makeFinding('notes_too_large', at, { message })];
  if (customKind(issue, 'issue') === UNSAFE_TEXT_ISSUE) {
    return [makeFinding('layout_schema', at, { message, hint: { issue: UNSAFE_TEXT_ISSUE } })];
  }
  if (issue.code === 'invalid_union' && place === 'text') {
    // report the branch of the type that was written
    const written = typeof valueAt(raw, path) === 'string' ? 0 : 1;
    const inner = issue.errors[written];
    if (inner !== undefined) return inner.flatMap((one) => findingsOf(raw, one, path));
  }
  if (place === 'id' && typeof valueAt(raw, path) === 'string') {
    const reserved = issue.message === 'reserved';
    const hint: Record<string, JsonValue> | undefined = reserved ? { issue: 'reserved' } : undefined;
    return [makeFinding('id_invalid', at, { hint })];
  }
  return [makeFinding('layout_schema', at, { message })];
}

function unique(findings: readonly Finding[]): Finding[] {
  return [...new Map(findings.map((finding) => [`${finding.code} ${finding.path}`, finding])).values()];
}

/** Each proof reads the whole document again, so a document with more findings than this is offered no fix. */
const PROVABLE_FINDINGS_MAX = 4 * FINDINGS_MAX;

/** Every finding of a value, uncut, with the fixes still to be proved. */
function examine(raw: unknown): ParseLayoutResult {
  const shape = jsonShapeFindings(raw);
  if (shape.length > 0) return { ok: false, findings: shape };
  const migrated = migrateLayout(raw);
  if (!migrated.ok) return { ok: false, findings: [migrated.finding] };
  const parsed = LayoutDocumentSchema.safeParse(migrated.value);
  if (parsed.success) return { ok: true, doc: parsed.data };
  const found = parsed.error.issues.flatMap((issue) => findingsOf(migrated.value, issue, []));
  return { ok: false, findings: unique(found) };
}

function checkValue(raw: unknown): ParseLayoutResult {
  const result = examine(raw);
  if (result.ok) return result;
  const shown = sortFindings(result.findings).slice(0, FINDINGS_MAX);
  const provable = result.findings.length <= PROVABLE_FINDINGS_MAX;
  const findings = certifyFixes(raw, shown, result.findings, (fixed) => {
    if (!provable) return undefined;
    const after = examine(fixed);
    return after.ok ? [] : after.findings;
  });
  return { ok: false, findings };
}

/** `json_too_deep` for a stack overflow; anything else says no more than that the document could not be read. */
function thrown(error: unknown): ParseLayoutResult {
  return fail(makeFinding(error instanceof RangeError ? 'json_too_deep' : 'layout_schema', ''));
}

/** A value that is already parsed (a proposal, a request). Structure and catalogue rules are separate checks. */
export function parseLayoutValue(raw: unknown): ParseLayoutResult {
  try {
    return checkValue(raw);
  } catch (error) {
    return thrown(error);
  }
}

const BOM = 0xfeff;

/** The line and column of a `SyntaxError` of `JSON.parse`, when its message gives a position. */
function positionOf(text: string, message: string): Record<string, JsonValue> | undefined {
  const at = /at position (\d+)(?: \(line \d+ column \d+\))?$/.exec(message)?.[1];
  const position = at !== undefined ? Number(at) : message === 'Unexpected end of JSON input' ? text.length : null;
  if (position === null) return undefined;
  const before = text.slice(0, position).split('\n');
  return { line: before.length, column: (before.at(-1)?.length ?? 0) + 1 };
}

/** A layout file: an optional BOM, then JSON of at most `LAYOUT_MAX_BYTES`. */
export function parseLayoutText(text: string): ParseLayoutResult {
  const body = text.charCodeAt(0) === BOM ? text.slice(1) : text;
  if (body.length > LAYOUT_MAX_BYTES || utf8ByteLength(body) > LAYOUT_MAX_BYTES) {
    return fail(makeFinding('layout_too_large', '', { hint: { maxBytes: LAYOUT_MAX_BYTES } }));
  }
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch (error) {
    if (!(error instanceof SyntaxError)) return thrown(error);
    // the message may quote the file, so only the position is taken from it
    return fail(makeFinding('layout_syntax', '', { hint: positionOf(body, error.message) }));
  }
  return parseLayoutValue(raw);
}
