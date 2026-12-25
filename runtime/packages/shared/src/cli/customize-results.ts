// The `data` of the `customize` and `layout` commands (ADR 0128, 0129). `@mcs/shared/customize` exports them, so the barrel
// of `@mcs/shared` stays as it is. All strict: an unknown key is an error of the program that wrote it.
import { z } from 'zod';

import { LayoutDocumentSchema } from '../layout/document.ts';
import { FindingSchema } from '../layout/findings.ts';

const Count = z.int().min(0);
const Json = z.json();

export const CustomizeManifestSchema = z.strictObject({
  contract: z.strictObject({ customize: z.literal(1), layout: z.string(), runtime: z.string() }),
  instance: z.strictObject({
    initialized: z.boolean(),
    running: z.boolean(),
    /** The plain loopback address, never one with a code. */
    url: z.string().nullable(),
    viewers: Count.nullable(),
  }),
  home: z.string().nullable(),
  active: z.strictObject({
    layout: z.string(),
    builtin: z.boolean(),
    hash: z
      .string()
      .regex(/^sha256:[0-9a-f]{12,64}$/)
      .nullable(),
    appliedAt: z.string().nullable(),
  }),
  pending: z.strictObject({ proposals: Count, driftOnDisk: z.boolean() }),
  health: z.enum(['ok', 'degraded']),
  counts: z.strictObject({
    layouts: z.strictObject({ builtin: Count, user: Count }),
    panels: z.strictObject({ available: Count, unavailable: Count }),
    sources: Count,
  }),
  capabilities: z.array(z.string()),
  notAvailable: z.array(z.strictObject({ id: z.string(), why: z.string().max(80) })),
  limits: z.strictObject({ panels: Count, depth: Count, visibleTerminals: Count, layoutBytes: Count }),
  next: z.array(z.string()).max(3),
});
export type CustomizeManifest = z.infer<typeof CustomizeManifestSchema>;

export const PanelListEntrySchema = z.strictObject({
  id: z.string(),
  category: z.string(),
  available: z.boolean(),
  reason: z.string().nullable(),
  instances: z.enum(['many', 'single']),
  summary: z.string(),
});
export type PanelListEntry = z.infer<typeof PanelListEntrySchema>;

export const PanelConfigFieldSchema = z.strictObject({
  key: z.string(),
  type: z.string(),
  options: z.array(z.string()).nullable(),
  min: z.number().nullable(),
  max: z.number().nullable(),
  default: Json.nullable(),
  required: z.boolean(),
  showWhen: z.strictObject({ key: z.string(), equals: Json }).nullable(),
});
export type PanelConfigField = z.infer<typeof PanelConfigFieldSchema>;

export const PanelCatalogEntrySchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  category: z.string(),
  available: z.boolean(),
  reason: z.string().nullable(),
  instances: z.enum(['many', 'single']),
  description: z.string(),
  size: z.strictObject({ minWidth: Count, minHeight: Count, compactBelow: Count }).nullable(),
  reads: z.array(z.string()),
  fields: z.array(PanelConfigFieldSchema),
  /** An op that adds the panel, and one that changes a setting; `null` for a panel that cannot run. */
  add: z.record(z.string(), Json).nullable(),
  set: z.record(z.string(), Json).nullable(),
});
export type PanelCatalogEntry = z.infer<typeof PanelCatalogEntrySchema>;

export const SourceCatalogSchema = z.strictObject({
  installed: z.boolean(),
  sources: z.array(z.strictObject({ id: z.string(), summary: z.string() })),
});
export type SourceCatalog = z.infer<typeof SourceCatalogSchema>;

export const LimitsCatalogSchema = z.strictObject({
  panels: Count,
  depth: Count,
  visibleTerminals: Count,
  splitChildren: Count,
  tabItems: Count,
  px: z.strictObject({ min: Count, max: Count }),
  weightMax: Count,
  layoutBytes: Count,
  panelConfigBytes: Count,
  notesBytes: Count,
  layoutFiles: Count,
  requestChars: Count,
  assumptions: Count,
  assumptionChars: Count,
  opsPerRequest: Count,
  opsBytes: Count,
  pendingProposals: Count,
  proposalTtlHours: Count,
});
export type LimitsCatalog = z.infer<typeof LimitsCatalogSchema>;

export const ExampleCatalogEntrySchema = z.strictObject({
  id: z.string(),
  kind: z.string(),
  covers: z.array(z.string()),
  summary: z.string(),
});
export type ExampleCatalogEntry = z.infer<typeof ExampleCatalogEntrySchema>;

export const SchemaListSchema = z.strictObject({
  names: z.array(z.strictObject({ name: z.string(), bytes: Count, summary: z.string() })),
});
export type SchemaList = z.infer<typeof SchemaListSchema>;

export const SchemaDataSchema = z.strictObject({
  name: z.string(),
  bytes: Count,
  schema: z.record(z.string(), Json),
});
export type SchemaData = z.infer<typeof SchemaDataSchema>;

// ---- layout ------------------------------------------------------------------------------------------------------------

const LayoutHashText = z.string().regex(/^sha256:[0-9a-f]{12,64}$/);

/** `unknown`: the app runs and did not say. A binding lives in the memory of the app, so a stopped app has none. */
export const SlotStateSchema = z.enum(['bound', 'not bound', 'unknown']);
export type SlotState = z.infer<typeof SlotStateSchema>;

export const PanelStateSchema = z.strictObject({
  id: z.string(),
  use: z.string(),
  available: z.boolean(),
  reason: z.string().nullable(),
  /** The slot a terminal panel shows; never a session name. */
  slot: z.strictObject({ name: z.string(), state: SlotStateSchema }).nullable(),
});
export type PanelState = z.infer<typeof PanelStateSchema>;

export const LAYOUT_VIEWPORTS = ['1440x900', '1024x768', '800x600'] as const;

export const LayoutListDataSchema = z.strictObject({
  layouts: z.array(
    z.strictObject({
      id: z.string(),
      builtin: z.boolean(),
      /** A file of the layouts folder; with `builtin` it is a shadow of the built-in. */
      file: z.boolean(),
      active: z.boolean(),
      state: z.enum(['ok', 'invalid', 'newer']),
      title: z.string().nullable(),
      errors: Count,
      warnings: Count,
    }),
  ),
});
export type LayoutListData = z.infer<typeof LayoutListDataSchema>;

export const LayoutShowDataSchema = z.strictObject({
  id: z.string(),
  builtin: z.boolean(),
  active: z.boolean(),
  /** `applied`: what the app shows. `file`: a layout file. `builtin`: the built-in document. */
  origin: z.enum(['applied', 'file', 'builtin']),
  hash: LayoutHashText,
  viewport: z.enum(LAYOUT_VIEWPORTS),
  /** Without the `x-` notes unless they were asked for. */
  document: LayoutDocumentSchema,
  wireframe: z.string(),
  resolved: z.strictObject({ panels: z.array(PanelStateSchema) }).nullable(),
});
export type LayoutShowData = z.infer<typeof LayoutShowDataSchema>;

export const LayoutValidateDataSchema = z.strictObject({
  source: z.strictObject({ kind: z.enum(['file', 'user', 'builtin']), id: z.string().nullable() }),
  valid: z.boolean(),
  counts: z.strictObject({ error: Count, warning: Count, info: Count }),
  findings: z.array(FindingSchema),
  /** With `--resolved`, when the document could be read. */
  panels: z.array(PanelStateSchema).nullable(),
});
export type LayoutValidateData = z.infer<typeof LayoutValidateDataSchema>;

export const LayoutStatusDataSchema = z.strictObject({
  instance: z.strictObject({
    initialized: z.boolean(),
    running: z.boolean(),
    url: z.string().nullable(),
    viewers: Count.nullable(),
  }),
  active: z.strictObject({
    id: z.string(),
    builtin: z.boolean(),
    hash: LayoutHashText,
    appliedAt: z.string().nullable(),
    /** Who applied it: `ui`, `disk`, `system` or `builtin` when nothing was applied yet. */
    by: z.string(),
  }),
  /** The switch that turns layout customization on. */
  enabled: z.boolean(),
  lastLoad: z.strictObject({ ok: z.boolean(), code: z.string().nullable() }),
  /** An earlier revision or the built-in is served because the files could not be used. */
  fallback: z.boolean(),
  driftOnDisk: z.boolean(),
  /** The proposals that wait for the person. */
  pending: z.array(z.string()),
  slots: z.array(z.strictObject({ slot: z.string(), state: SlotStateSchema })),
});
export type LayoutStatusData = z.infer<typeof LayoutStatusDataSchema>;
