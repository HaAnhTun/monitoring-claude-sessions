// The one validator of a `caw.data` config (ADR 0131), for the engine, the command line and the page. The source is judged
// first, then the shape of the whole config, then, for a known source, its query and the fields of its view. Nothing throws:
// the engine that calls this holds every terminal.
import { z } from 'zod';

import { makeFinding, safePointer, sortFindings, type Finding, type JsonPatchOp } from '../findings.ts';
import { certifyFixes } from '../fixes.ts';
import { jsonShapeFindings } from '../json-shape.ts';
import { isPlainObject, utf8ByteLength } from '../json.ts';
import { CONFIG_MAX_BYTES } from '../limits.ts';
import { LocalTextSchema } from '../local-text.ts';
import { UNSAFE_TEXT_ISSUE } from '../safe-text.ts';
import { DataPanelConfigSchema, DataViewSchema, type DataPanelConfig, type DataViewKind } from './config.ts';
import { keyRepairs, replaceFix, shortToken, suggest, type Segments } from './fixes.ts';
import { DATA_SOURCE_IDS } from './source-types.ts';
import { checkQuery } from './validate-query.ts';
import { checkView } from './validate-view.ts';

/** The most findings of one config; the last one then says that there are more. */
export const DATA_FINDINGS_MAX = 50;

export interface DataPanelValidation {
  /** Errors first; paths are relative to the config object. */
  readonly findings: Finding[];
  /** The config with its defaults, when there is no error. */
  readonly config: DataPanelConfig | null;
}

// The config without what depends on the source: the query values and the source itself have their own checks.
const ShapeSchema = z.strictObject({
  source: z.unknown(),
  query: z.record(z.string(), z.unknown()).optional(),
  refreshSeconds: DataPanelConfigSchema.shape.refreshSeconds,
  view: DataViewSchema,
  empty: LocalTextSchema.optional(),
});

const CELL_KEYS = ['field', 'render', 'maxChars', 'link'];
const VIEW_KEYS: Readonly<Record<DataViewKind, readonly string[]>> = {
  table: ['kind', 'rowKey', 'columns'],
  list: ['kind', 'rowKey', 'primary', 'secondary', 'meta', 'badge'],
  stats: ['kind', 'tiles'],
};
/** The keys of each object of a config, by its path without the positions. */
const OBJECT_KEYS: ReadonlyMap<string, readonly string[]> = new Map([
  ['', Object.keys(ShapeSchema.shape)],
  ['view.columns', [...CELL_KEYS, 'title']],
  ['view.primary', CELL_KEYS],
  ['view.secondary', CELL_KEYS],
  ['view.meta', CELL_KEYS],
  ['view.badge', CELL_KEYS],
  ['view.tiles', ['label', 'value', 'render', 'where']],
  ['view.tiles.value', ['agg', 'field']],
  ['view.tiles.where', ['field', 'equals']],
]);
/** A key whose value is a text in one or both languages. */
const TEXT_KEYS: readonly PropertyKey[] = ['title', 'label', 'empty'];

type Issue = z.core.$ZodIssue;

function valueAt(raw: unknown, path: Segments): unknown {
  let at = raw;
  for (const part of path) {
    if (typeof at !== 'object' || at === null || !Object.hasOwn(at, part)) return undefined;
    at = Reflect.get(at, part);
  }
  return at;
}

function knownKeys(raw: unknown, path: Segments): readonly string[] {
  const names = path.filter((part) => typeof part === 'string');
  const last = names.at(-1);
  if (last === 'link') return ['session'];
  if (last !== undefined && TEXT_KEYS.includes(last)) return ['en', 'vi'];
  if (names.length === 1 && last === 'view') {
    const kind = valueAt(raw, ['view', 'kind']);
    const found = Object.entries(VIEW_KEYS).find(([name]) => name === kind);
    return found?.[1] ?? [];
  }
  return OBJECT_KEYS.get(names.join('.')) ?? [];
}

function unknownKeyFindings(raw: unknown, path: Segments, keys: readonly string[]): Finding[] {
  const holder = valueAt(raw, path);
  if (!isPlainObject(holder)) return [];
  return keyRepairs(holder, path, keys, knownKeys(raw, path)).map(({ key, near, fix }) =>
    makeFinding('field_unknown', safePointer([...path, key]), {
      message: `unknown key "${shortToken(key)}"`,
      hint: near.length === 0 ? undefined : { didYouMean: near },
      fix,
    }),
  );
}

/** The values an issue of a closed list or of a discriminator names; empty for every other issue. */
function choicesOf(issue: Issue): string[] {
  const options: unknown =
    issue.code === 'invalid_value' ? issue.values : issue.code === 'invalid_union' ? valueAt(issue, ['options']) : [];
  return Array.isArray(options) ? options.filter((option) => typeof option === 'string') : [];
}

function shapeFinding(raw: unknown, issue: Issue, path: Segments): Finding {
  const code = path[0] === 'view' ? 'view_invalid' : 'config_invalid';
  const written = valueAt(raw, path);
  const name = shortToken(path.filter((part) => typeof part === 'string').at(-1) ?? 'config');
  const unsafe = issue.code === 'custom' && valueAt(issue.params, ['issue']) === UNSAFE_TEXT_ISSUE;
  const kind = written === undefined ? 'required' : unsafe ? UNSAFE_TEXT_ISSUE : issue.code;
  const allowed = choicesOf(issue);
  const { near, only } = typeof written === 'string' ? suggest(written, allowed) : { near: [], only: undefined };
  const limit = issue.code === 'too_big' ? issue.maximum : issue.code === 'too_small' ? issue.minimum : undefined;
  const fix: JsonPatchOp[] | undefined = only === undefined ? undefined : replaceFix(path, only);
  return makeFinding(code, safePointer(path), {
    message: written === undefined ? `"${name}" is required` : `the value of "${name}" is not valid`,
    hint: {
      issue: kind,
      ...(allowed.length === 0 ? {} : { allowed }),
      ...(near.length === 0 ? {} : { didYouMean: near }),
      ...(limit === undefined ? {} : { limit: Number(limit) }),
    },
    fix,
  });
}

function shapeFindings(raw: unknown, issue: Issue, base: Segments): Finding[] {
  const path = [...base, ...issue.path];
  if (issue.code === 'unrecognized_keys') return unknownKeyFindings(raw, path, issue.keys);
  const last = path.at(-1);
  if (issue.code === 'invalid_union' && last !== undefined && TEXT_KEYS.includes(last)) {
    // report the branch of the type that was written
    const written = valueAt(raw, path);
    const inner = issue.errors[typeof written === 'string' ? 0 : 1];
    if (written !== undefined && inner !== undefined) return inner.flatMap((one) => shapeFindings(raw, one, path));
  }
  return [shapeFinding(raw, issue, path)];
}

/** Of a value that is no source id. */
function sourceFindings(source: unknown): Finding[] {
  const allowed = [...DATA_SOURCE_IDS];
  if (typeof source !== 'string') {
    const issue = source === undefined ? 'required' : 'invalid_type';
    return [makeFinding('config_invalid', '/source', { message: 'name a source', hint: { issue, allowed } })];
  }
  const { near, only } = suggest(source, allowed);
  return [
    makeFinding('source_unknown', '/source', {
      message: `"${shortToken(source)}" is not a source of a data panel`,
      hint: { allowed, ...(near.length === 0 ? {} : { didYouMean: near }) },
      fix: only === undefined ? undefined : replaceFix(['source'], only),
    }),
  ];
}

/** What keeps a value from being read at all: its depth and size, or that it is no object. */
function unreadable(value: unknown): Finding[] {
  const shape = jsonShapeFindings(value);
  if (shape.length > 0) return shape;
  if (!isPlainObject(value)) {
    return [makeFinding('config_invalid', '', { hint: { issue: 'not_an_object' } })];
  }
  if (utf8ByteLength(JSON.stringify(value)) > CONFIG_MAX_BYTES) {
    return [makeFinding('config_too_large', '', { hint: { maxBytes: CONFIG_MAX_BYTES } })];
  }
  return [];
}

/** Every finding of a value, uncut and unsorted, with the fixes still to be proved. */
function collect(value: unknown): DataPanelValidation {
  const refused = unreadable(value);
  if (refused.length > 0 || !isPlainObject(value)) return { findings: refused, config: null };
  const source: unknown = Object.hasOwn(value, 'source') ? value['source'] : undefined;
  const id = DATA_SOURCE_IDS.find((candidate) => candidate === source);
  const findings = id === undefined ? sourceFindings(source) : [];
  const shape = ShapeSchema.safeParse(value);
  findings.push(...(shape.error?.issues ?? []).flatMap((issue) => shapeFindings(value, issue, [])));
  if (id !== undefined) {
    const { query, view } = value;
    if (isPlainObject(query)) findings.push(...checkQuery(id, query));
    if (isPlainObject(view)) findings.push(...checkView(id, view));
  }
  const unique = [...new Map(findings.map((finding) => [`${finding.code} ${finding.path}`, finding])).values()];
  if (unique.some((finding) => finding.severity === 'error')) return { findings: unique, config: null };
  const parsed = DataPanelConfigSchema.safeParse(value);
  if (parsed.success) return { findings: unique, config: parsed.data };
  // the schema is what the panel is drawn from, so it has the last word
  const path = safePointer(parsed.error.issues[0]?.path ?? []);
  return { findings: [...unique, makeFinding('config_invalid', path)], config: null };
}

/** The errors first, at most `DATA_FINDINGS_MAX`, the last of them saying that there were more. */
function capped(findings: readonly Finding[]): Finding[] {
  const sorted = sortFindings(findings);
  if (sorted.length <= DATA_FINDINGS_MAX) return sorted;
  const shown = sorted.slice(0, DATA_FINDINGS_MAX - 1);
  return [...shown, makeFinding('findings_truncated', '', { hint: { shown: shown.length } })];
}

function guarded(run: () => DataPanelValidation): DataPanelValidation {
  try {
    return run();
  } catch {
    return { findings: [makeFinding('config_invalid', '', { hint: { issue: 'check_failed' } })], config: null };
  }
}

/**
 * The findings with their fixes not yet proved: for the panel catalogue, whose caller (`validateLayout`) proves each fix
 * against the whole document and would otherwise pay for the proof twice on every check.
 */
export function examineDataPanelConfig(value: unknown): DataPanelValidation {
  return guarded(() => {
    const { findings, config } = collect(value);
    return { findings: capped(findings), config };
  });
}

/** A fix is in the answer only when applying it removes its finding and adds no error. */
export function validateDataPanelConfig(value: unknown): DataPanelValidation {
  return guarded(() => {
    const { findings, config } = collect(value);
    const proved = certifyFixes(value, capped(findings), findings, (fixed) => collect(fixed).findings);
    return { findings: proved, config };
  });
}
