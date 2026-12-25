// The one place where the customization code reads the layout contracts (ADR 0120, 0128): a rename or a move there changes
// this file only.
export { LAYOUT_SCHEMA_ID } from '../layout/document.ts';
export { DEFAULT_LAYOUT } from '../layout/builtin.ts';
export {
  FINDING_CODE_NAMES,
  FINDING_CODES,
  FindingSchema,
  type FindingCode,
  type FindingSeverity,
} from '../layout/findings.ts';
export { utf8ByteLength, type JsonValue } from '../layout/json.ts';
export { layoutJsonSchema, withNoteProperties, type LayoutJsonSchemaName } from '../layout/json-schema.ts';
export * as LAYOUT_LIMITS from '../layout/limits.ts';
export { OP_CATALOGUE, type OpCatalogueEntry } from '../layout/ops-catalogue.ts';
export { LAYOUT_OP_NAMES, LayoutOpSchema, type LayoutOp } from '../layout/ops.ts';
export { nearNames } from '../layout/parse.ts';
export type { PanelCatalogue } from '../layout/catalogue.ts';
export { matchHash } from '../layout/ids.ts';
export { REPORT_TTL_MS } from '../layout/limits.ts';
export {
  behindTab,
  evaluateReport,
  type ClientReport,
  type PanelReport,
  type ReportVerdict,
} from '../layout/report.ts';
