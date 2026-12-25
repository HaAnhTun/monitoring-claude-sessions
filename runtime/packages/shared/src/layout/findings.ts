// The one error shape of the layout system and its closed code table (ADR 0120).
import { z } from 'zod';

import { FINDING_MESSAGE_MAX, FIX_MAX_OPS, PATH_SEGMENT_MAX } from './limits.ts';
import { JsonValueSchema, type JsonValue } from './json.ts';
import { isSafeText } from './safe-text.ts';

export const FINDING_SEVERITIES = ['error', 'warning', 'info'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const FINDING_CODE_NAMES = [
  'layout_syntax',
  'layout_too_large',
  'layout_schema',
  'field_unknown',
  'schema_unknown',
  'schema_newer',
  'id_invalid',
  'id_mismatch',
  'notes_too_large',
  'json_too_deep',
  'config_too_large',
  'panel_ref_missing',
  'panel_id_duplicate',
  'panel_unplaced',
  'panel_limit',
  'layout_depth',
  'tabs_active_invalid',
  'size_invalid',
  'size_below_min',
  'root_empty',
  'panel_type_unknown',
  'panel_type_unavailable',
  'config_invalid',
  'instances_single',
  'terminals_visible_limit',
  'terminal_bind_duplicate',
  'slot_duplicate',
  'min_width_overflow',
  'no_session_entry',
  'i18n_missing',
  'source_unknown',
  'collection_unknown',
  'query_key_not_allowed',
  'query_invalid',
  'field_excluded',
  'render_mismatch',
  'link_invalid',
  'agg_invalid',
  'view_invalid',
  'findings_truncated',
  'op_invalid',
  'op_target_missing',
  'op_target_parked',
  'op_id_taken',
  'op_last_panel',
  'op_position_invalid',
  'op_size_no_slot',
  'layout_stale',
  'proposal_stale',
  'layout_exists',
] as const;
export type FindingCode = (typeof FINDING_CODE_NAMES)[number];

export interface FindingInfo {
  readonly severity: FindingSeverity;
  readonly meaning: string;
  /** A finding of this code may carry a fix. */
  readonly fixable: boolean;
}

const error = (meaning: string, fixable = false): FindingInfo => ({ severity: 'error', meaning, fixable });
const warning = (meaning: string, fixable = false): FindingInfo => ({ severity: 'warning', meaning, fixable });
const info = (meaning: string): FindingInfo => ({ severity: 'info', meaning, fixable: false });

export const FINDING_CODES: Readonly<Record<FindingCode, FindingInfo>> = {
  layout_syntax: error('The document is not valid JSON.'),
  layout_too_large: error('The document is larger than the byte limit.'),
  layout_schema: error('A value has the wrong type or shape.'),
  field_unknown: error('A key is not part of the format; only keys that start with x- are free.', true),
  schema_unknown: error('The schema field names no layout format.'),
  schema_newer: error('The document was written by a newer version; it is neither read nor overwritten.'),
  id_invalid: error('An id does not match its pattern or is a reserved device name.'),
  id_mismatch: error('The id of the document differs from the name of its file.', true),
  notes_too_large: error('The x- notes of the document are larger than the byte limit.'),
  json_too_deep: error('The JSON is nested too deeply or holds too many values.'),
  config_too_large: error('The config of a panel is larger than the byte limit.'),
  panel_ref_missing: error('The tree names a panel that the panels map does not hold.'),
  panel_id_duplicate: error('A panel id is placed more than once.'),
  panel_unplaced: info('A panel is parked: it is kept but not placed in the tree.'),
  panel_limit: error('The layout holds too many panels.'),
  layout_depth: error('The tree is nested too deeply.'),
  tabs_active_invalid: error('The active panel of a tab group is not one of its items.', true),
  size_invalid: error('A size is not a positive weight or a pixel value within bounds.', true),
  size_below_min: warning('A fixed size is smaller than the minimum of the same child.', true),
  root_empty: error('The layout places no panel.'),
  panel_type_unknown: error('The panel type is not in the catalogue.', true),
  panel_type_unavailable: warning('The panel type cannot run here; a placeholder keeps its config.'),
  config_invalid: error('The config of a panel is not valid for its type.'),
  instances_single: error('The panel type allows one instance only.'),
  terminals_visible_limit: error('Too many terminals are visible at the same time.'),
  terminal_bind_duplicate: error('Two terminals follow the selected session.'),
  slot_duplicate: error('Two terminals use the same slot.'),
  min_width_overflow: error('The minimum widths of a row do not fit the reference width.'),
  no_session_entry: warning('A terminal follows the selected session but no visible panel can start or resume one.'),
  i18n_missing: info('A title has no text for one of the languages.'),
  source_unknown: error('A data panel names a source that is not allowed.', true),
  collection_unknown: error('A view of a data panel needs rows and its source has none.'),
  query_key_not_allowed: error('A data panel sends a query key that its source does not take.', true),
  query_invalid: error('A query value of a data panel is not valid.', true),
  field_excluded: error('A view names a field that a data panel may not read.'),
  render_mismatch: error('The render of a cell does not fit the kind of its field.', true),
  link_invalid: error('A cell links a session through a field that is not a session id.', true),
  agg_invalid: error('A tile counts over, or compares with, a value of the wrong kind.', true),
  view_invalid: error('The view of a data panel has a wrong shape.', true),
  findings_truncated: info('There are more findings than the ones listed.'),
  op_invalid: error('An operation is not valid.'),
  op_target_missing: error('An operation names a panel that the layout does not hold.', true),
  op_target_parked: error('An operation needs a placed panel, and the panel is parked.'),
  op_id_taken: error('An operation adds a panel under an id that is already used.', true),
  op_last_panel: error('An operation would leave the layout without a placed panel.'),
  op_position_invalid: error('The position of an operation is not valid.'),
  op_size_no_slot: error('The panel fills the layout, so it has no size to change.'),
  layout_stale: error('The layout changed after the client read it.'),
  proposal_stale: error('The layout changed after the proposal was staged.'),
  layout_exists: error('A layout with that id already exists.'),
};

export function describeFindingCodes(): (FindingInfo & { code: FindingCode })[] {
  return FINDING_CODE_NAMES.map((code) => ({ code, ...FINDING_CODES[code] }));
}

/** An RFC 6902 subset. */
export const JsonPatchOpSchema = z
  .strictObject({ op: z.enum(['add', 'replace', 'remove']), path: z.string(), value: JsonValueSchema.optional() })
  .meta({ id: 'JsonPatchOp' });
export type JsonPatchOp = z.infer<typeof JsonPatchOpSchema>;

export const FindingSchema = z
  .strictObject({
    severity: z.enum(FINDING_SEVERITIES),
    code: z.enum(FINDING_CODE_NAMES),
    /** JSON Pointer into the document or the request. */
    path: z.string(),
    /** English. */
    message: z.string().max(FINDING_MESSAGE_MAX),
    hint: z.record(z.string(), JsonValueSchema).optional(),
    fix: z.array(JsonPatchOpSchema).max(FIX_MAX_OPS).optional(),
  })
  .meta({ id: 'Finding' });
export type Finding = z.infer<typeof FindingSchema>;

export interface FindingOptions {
  message?: string;
  severity?: FindingSeverity;
  hint?: Record<string, JsonValue> | undefined;
  fix?: JsonPatchOp[] | undefined;
}

export function makeFinding(code: FindingCode, path: string, options: FindingOptions = {}): Finding {
  const { severity, meaning } = FINDING_CODES[code];
  const { hint, fix } = options;
  return {
    severity: options.severity ?? severity,
    code,
    path,
    message: (options.message ?? meaning).slice(0, FINDING_MESSAGE_MAX),
    ...(hint === undefined ? {} : { hint }),
    ...(fix === undefined ? {} : { fix }),
  };
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const rank = (finding: Finding): number => FINDING_SEVERITIES.indexOf(finding.severity);

/** Errors first, then by path, then by code. */
export function sortFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort((a, b) => rank(a) - rank(b) || compare(a.path, b.path) || compare(a.code, b.code));
}

export function jsonPointer(segments: readonly PropertyKey[]): string {
  return segments.map((segment) => `/${String(segment).replaceAll('~', '~0').replaceAll('/', '~1')}`).join('');
}

/**
 * The pointer for a path that holds keys of an untrusted document: a key that is long or holds unsafe code points never
 * reaches a path, which ends at its object. A cut path names another value, so no fix may use one.
 */
export function safePointer(segments: readonly PropertyKey[]): string {
  const bad = segments.findIndex((segment) => {
    const text = String(segment);
    return text.length > PATH_SEGMENT_MAX || !isSafeText(text);
  });
  return jsonPointer(bad === -1 ? segments : segments.slice(0, bad));
}
