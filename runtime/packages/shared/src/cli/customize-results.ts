// The `data` of the `customize` commands (ADR 0128). `@mcs/shared/customize` exports them, so the barrel of `@mcs/shared`
// stays as it is. All strict: an unknown key is an error of the program that wrote it.
import { z } from 'zod';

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
