// The configuration inspection (01 section 6.2): what `mcs config` prints and `GET /api/v3/config` serves (03 6.1, I-20). It is
// a module of its own because the route registry needs it in the browser and the other CLI result schemas of `cli/results.ts`
// do not belong in the web build (CAW-102, All JS budget).
import { z } from 'zod';

export const CONFIG_SOURCES = ['builtin', 'skill', 'config', 'runtime', 'env', 'cli'] as const;

/** Where a configuration value comes from, highest layer last: builtin < skill < config / runtime < env < cli. */
export type ConfigSource = (typeof CONFIG_SOURCES)[number];

export const ConfigSourceSchema = z.enum(CONFIG_SOURCES);

export const CONFIG_FILE_NAMES = ['defaults.json', 'runtime/defaults.json', 'config.json', 'runtime.json'] as const;

export const ConfigFileStatusSchema = z.strictObject({
  name: z.enum(CONFIG_FILE_NAMES),
  path: z.string(),
  schemaVersion: z.number().int().nullable(),
  present: z.boolean(),
  ok: z.boolean(),
});

export type ConfigFileStatus = z.infer<typeof ConfigFileStatusSchema>;

export const ConfigInspectionEntrySchema = z.strictObject({
  key: z.string(),
  value: z.unknown(),
  source: ConfigSourceSchema,
});

export type ConfigInspectionEntry = z.infer<typeof ConfigInspectionEntrySchema>;

export const ConfigInspectionSchema = z.strictObject({
  entries: z.array(ConfigInspectionEntrySchema),
  files: z.array(ConfigFileStatusSchema),
  effectivePort: z.number().int().min(1).max(65535),
  /** `null` for a workspace without `instance.json` (a pre-4.0 workspace). */
  engine: z.literal('node').nullable(),
});

export type ConfigInspection = z.infer<typeof ConfigInspectionSchema>;
