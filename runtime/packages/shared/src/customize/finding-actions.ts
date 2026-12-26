// What an agent does about each finding code (ADR 0128). The keys are exactly the codes of the layout contracts; `common`
// ones are printed in the guide, the rest are read in the schema.
import { FINDING_CODE_NAMES, type FindingCode } from './layout-port.ts';

export interface FindingAction {
  readonly action: string;
  readonly common?: true;
}

const common = (action: string): FindingAction => ({ action, common: true });
const rare = (action: string): FindingAction => ({ action });

export const FINDING_ACTIONS: Readonly<Record<FindingCode, FindingAction>> = {
  layout_syntax: rare('Fix the JSON and send it again.'),
  layout_too_large: rare('Send ops instead of a whole document.'),
  layout_schema: rare('Compare with: customize schema layout'),
  field_unknown: common('Remove the key, or use the one the finding names.'),
  schema_unknown: rare('Set "schema" to the value of the schema.'),
  schema_newer: rare('Tell the person: the file is from a newer version.'),
  id_invalid: rare('Use an id [a-z][a-z0-9-].'),
  id_mismatch: rare('Make the id equal the file name.'),
  notes_too_large: rare('Shorten the x- notes.'),
  json_too_deep: rare('Flatten the JSON.'),
  config_too_large: rare('Shorten the config of that panel.'),
  panel_ref_missing: rare('Add the panel to "panels", or take it out of "root".'),
  panel_id_duplicate: rare('Place each panel id once.'),
  panel_unplaced: rare('Nothing: a hidden panel is kept.'),
  panel_limit: rare('Remove panels; see customize catalog limits.'),
  layout_depth: rare('Use fewer nested splits.'),
  tabs_active_invalid: rare('Set "active" to one of the items.'),
  size_invalid: rare('Use a positive weight or px within the limits.'),
  size_below_min: rare('Raise the px.'),
  root_empty: rare('Keep at least one panel.'),
  panel_type_unknown: common('Use a type from: customize catalog panels'),
  panel_type_unavailable: common('Tell the person why; do not add it.'),
  config_invalid: common('Read the fields with: customize catalog panels TYPE'),
  instances_single: rare('Reuse the panel that is there.'),
  terminals_visible_limit: common('Put terminals in a tabs group, or hide one.'),
  terminal_bind_duplicate: common('Give the second terminal {"bind":"slot","slot":"a"}.'),
  slot_duplicate: rare('Give each slot terminal its own slot.'),
  min_width_overflow: common('Too wide for 1024 px: see hint.columns; side "top" or "bottom", or "into".'),
  no_session_entry: rare('Keep the caw.projects panel visible.'),
  i18n_missing: rare('Nothing, or add the other language.'),
  source_unknown: rare('Use a source of: customize catalog sources'),
  collection_unknown: rare('Take the rows out of the view, or use a source with rows.'),
  query_key_not_allowed: rare('Remove the query key, or use one the source takes.'),
  query_invalid: rare('Set a query value the source accepts.'),
  field_excluded: rare('Use a field that customize catalog sources ID lists.'),
  render_mismatch: rare('Use a render that fits the kind of the field.'),
  link_invalid: rare('Link a session only through a session id field.'),
  agg_invalid: rare('Count or compare a field of the matching kind.'),
  view_invalid: rare('Correct the shape of "view" at the finding path.'),
  findings_truncated: rare('Fix the listed findings, then validate again.'),
  op_invalid: common('Compare with: customize schema ops'),
  op_target_missing: common('Use a panel id from: layout show --json'),
  op_target_parked: rare('Show the panel first.'),
  op_id_taken: common('Choose another id.'),
  op_last_panel: rare('Keep one placed panel.'),
  op_position_invalid: rare('Give "into", or "side" with an optional "beside".'),
  op_size_no_slot: rare('Do not resize the only panel.'),
  layout_stale: rare('Read the layout again and propose again.'),
  proposal_stale: common('The layout moved: propose again.'),
  layout_exists: rare('Choose another layout id.'),
};

const line = (code: FindingCode): string => ` ${code.padEnd(24)} ${FINDING_ACTIONS[code].action}`;

/** `code  action` for every code flagged common, in the order of the code table. */
export function commonFindingLines(): string[] {
  return FINDING_CODE_NAMES.filter((code) => FINDING_ACTIONS[code].common === true).map(line);
}

/** The codes that only a config of a data panel has (ADR 0131); the general ones are in the core guide. */
const DATA_CONFIG_CODES: ReadonlySet<FindingCode> = new Set([
  'source_unknown',
  'collection_unknown',
  'query_key_not_allowed',
  'query_invalid',
  'field_excluded',
  'render_mismatch',
  'link_invalid',
  'agg_invalid',
  'view_invalid',
]);

/** The same lines for the codes of a data panel, for the guide section about them. */
export function dataFindingLines(): string[] {
  return FINDING_CODE_NAMES.filter((code) => DATA_CONFIG_CODES.has(code)).map(line);
}
