// What a panel type is (ADR 0124): pure data that a built-in registry folder declares, the generated catalogue carries and the
// validator reads through the catalogue port of ADR 0120. Nothing here throws on input.
import { z } from 'zod';

import { createStaticCatalogue, type PanelBinding, type PanelCatalogue, type PanelTypeFacts } from './catalogue.ts';
import { examineDataPanelConfig } from './data/validate.ts';
import {
  PanelFieldSchema,
  SessionBindingSchema,
  copyJson,
  fieldValueIssue,
  type FieldIssue,
  type PanelField,
} from './fields.ts';
import { jsonPointer, makeFinding, safePointer, sortFindings, type Finding, type FindingCode } from './findings.ts';
import { JsonValueSchema, type JsonValue } from './json.ts';
import { FINDINGS_MAX, MAX_PX, MIN_PX } from './limits.ts';
import { LocalTextSchema } from './local-text.ts';

export const PANEL_TYPE_NAMESPACE = 'caw';

export const PANEL_CATEGORIES = [
  'sessions',
  'terminal',
  'monitoring',
  'analytics',
  'tools',
  'system',
  'custom',
] as const;

/** A part of the icon set of the web app (`components/icons.ts`); a test of the registry keeps it a part. */
export const PANEL_ICON_NAMES = [
  'activity',
  'alert',
  'analytics',
  'bell',
  'bot',
  'clock',
  'columns',
  'cpu',
  'database',
  'file-text',
  'folder',
  'git-branch',
  'hard-drive',
  'info',
  'layers',
  'overview',
  'sessions',
  'settings',
  'tasks',
  'terminal',
  'tool',
] as const;

/** What a panel may read. There is no terminal entry on purpose: a panel is not granted a terminal by a list. */
export const PANEL_PERMISSIONS = [
  'monitor.read.sessions',
  'monitor.read.events',
  'monitor.read.usage',
  'monitor.read.health',
  'monitor.read.work-items',
] as const;

export const PANEL_REQUIREMENTS = ['terminal', 'hooks'] as const;
export const PANEL_INSTANCE_KINDS = ['user', 'task'] as const;
const FIELDS_MAX = 16;

const ConfigObjectSchema = z.record(z.string(), JsonValueSchema);
const Px = z.int().min(MIN_PX).max(MAX_PX);
const Box = z.strictObject({ w: Px, h: Px });
export const PanelSizeSchema = z.strictObject({ min: Box, preferred: Box, compactBelow: Px });

export const PanelDefinitionSchema = z.strictObject({
  /** The type without its namespace: `monitor`, `tokens.usage`. */
  id: z.string().regex(/^[a-z][a-z0-9-]{0,31}(\.[a-z][a-z0-9-]{0,31})?$/),
  name: LocalTextSchema,
  description: LocalTextSchema,
  category: z.enum(PANEL_CATEGORIES),
  icon: z.enum(PANEL_ICON_NAMES),
  kind: z.enum(['builtin']),
  scope: z.enum(['instance', 'session', 'folder']).default('instance'),
  instances: z.enum(['many', 'single']).default('many'),
  /** Shows a session: counts toward the visible terminals, and its config says which session. */
  sessionClass: z.boolean().default(false),
  /** Can start or resume a session. */
  sessionEntry: z.boolean().default(false),
  size: PanelSizeSchema.optional(),
  fields: z.array(PanelFieldSchema).max(FIELDS_MAX).default([]),
  /** `data`: the config is the spec of a data panel (ADR 0131), not the values of `fields`, so it has none. */
  configKind: z.enum(['data']).optional(),
  permissions: z.array(z.enum(PANEL_PERMISSIONS)),
  availability: z
    .strictObject({
      kinds: z.array(z.enum(PANEL_INSTANCE_KINDS)).min(1),
      requires: z.array(z.enum(PANEL_REQUIREMENTS)).default([]),
    })
    .default(() => ({ kinds: [...PANEL_INSTANCE_KINDS], requires: [] })),
  api: z.literal(1),
  since: z.string().regex(/^\d{1,4}\.\d{1,5}\.\d{1,5}$/),
});
export type PanelDefinition = z.infer<typeof PanelDefinitionSchema>;

type DeepReadonly<T> = T extends readonly (infer Item)[]
  ? readonly DeepReadonly<Item>[]
  : T extends object
    ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
    : T;

/** What a `definition.ts` writes, `as const`. */
export type PanelDefinitionInput = DeepReadonly<z.input<typeof PanelDefinitionSchema>>;

export type ParsedPanelDefinition =
  { readonly ok: true; readonly definition: PanelDefinition } | { readonly ok: false; readonly findings: Finding[] };

function shapeFindings(error: z.ZodError): Finding[] {
  return error.issues.flatMap((found) =>
    found.code === 'unrecognized_keys'
      ? found.keys.map((key) => makeFinding('field_unknown', safePointer([...found.path, key])))
      : [makeFinding('layout_schema', safePointer(found.path), { hint: { issue: found.code } })],
  );
}

function compiles(pattern: string): boolean {
  try {
    new RegExp(pattern, 'u');
    return true;
  } catch {
    return false;
  }
}

/** What the shape of one field cannot say: bounds that cross, a pattern or options that make no sense, a bad default. */
function fieldProblem(field: PanelField): [at: string, issue: string] | null {
  if ('min' in field && field.min !== undefined && field.max !== undefined && field.min > field.max) {
    return ['max', 'below_min'];
  }
  if (field.type === 'string' && field.pattern !== undefined && !compiles(field.pattern)) return ['pattern', 'regex'];
  if ('options' in field && new Set(field.options.map((option) => option.value)).size !== field.options.length) {
    return ['options', 'duplicate'];
  }
  if (field.default === undefined) return null;
  const bad = fieldValueIssue(field, field.default);
  return bad === null ? null : ['default', bad.issue];
}

function crossFindings(definition: PanelDefinition): Finding[] {
  const findings: Finding[] = [];
  const add = (code: FindingCode, path: PropertyKey[], name: string): void => {
    findings.push(makeFinding(code, jsonPointer(path), { hint: { issue: name } }));
  };
  if (definition.configKind === 'data' && definition.fields.length > 0) {
    add('config_invalid', ['fields'], 'not_with_data_config');
  }
  const seen = new Set<string>();
  for (const [index, field] of definition.fields.entries()) {
    const at = (key: string): PropertyKey[] => ['fields', index, key];
    if (seen.has(field.key)) add('config_invalid', at('key'), 'duplicate');
    if (field.showWhen !== undefined && !seen.has(field.showWhen.key)) {
      add('config_invalid', ['fields', index, 'showWhen', 'key'], 'not_an_earlier_field');
    }
    seen.add(field.key);
    const bad = fieldProblem(field);
    if (bad !== null) add('config_invalid', at(bad[0]), bad[1]);
  }
  const { size } = definition;
  for (const side of ['w', 'h'] as const) {
    if (size !== undefined && size.preferred[side] < size.min[side]) {
      add('size_invalid', ['size', 'preferred', side], 'below_min');
    }
  }
  return findings;
}

/** The definition with its defaults filled, or what is wrong with it. */
export function parsePanelDefinition(input: unknown): ParsedPanelDefinition {
  const shape = PanelDefinitionSchema.safeParse(input);
  const findings = shape.success ? crossFindings(shape.data) : shapeFindings(shape.error);
  if (shape.success && findings.length === 0) return { ok: true, definition: shape.data };
  return { ok: false, findings: sortFindings(findings).slice(0, FINDINGS_MAX) };
}

export interface PanelConfigResult {
  /** The valid values of the config and the defaults of the fields that apply. A refused value is not in it. */
  readonly config: Record<string, JsonValue>;
  /** Paths are relative to the config object. */
  readonly findings: Finding[];
}

/**
 * A data config is taken whole or not at all: a panel with a part of its spec would show something nobody approved. The
 * fixes are not proved here; `validateLayout` proves each one against the whole document.
 */
function dataConfigResult(given: Readonly<Record<string, JsonValue>>): PanelConfigResult {
  const { findings, config } = examineDataPanelConfig(given);
  // `null` for a config with an error; the parse gives the type of the schema the type of a panel config
  const taken = ConfigObjectSchema.safeParse(config);
  return { config: taken.success ? taken.data : {}, findings };
}

export function validatePanelConfig(
  definition: PanelDefinition,
  config: Readonly<Record<string, JsonValue>>,
): PanelConfigResult {
  if (definition.configKind === 'data') return dataConfigResult(config);
  const keys = definition.fields.map((field) => field.key);
  const findings: Finding[] = [];
  const refuse = (key: string, { issue, allowed, limit }: FieldIssue): void => {
    const hint = {
      issue,
      ...(allowed === undefined ? {} : { allowed: [...allowed] }),
      ...(limit === undefined ? {} : { limit }),
    };
    findings.push(makeFinding('config_invalid', safePointer([key]), { hint }));
  };
  for (const key of Object.keys(config)) {
    if (!keys.includes(key)) refuse(key, { issue: 'unknown_key', allowed: keys });
  }

  const values = new Map<string, JsonValue>();
  /** Fields that are wrong, and those that depend on one: nothing more is said about their dependents. */
  const unsettled = new Set<string>();
  for (const field of definition.fields) {
    const { key, showWhen } = field;
    const given = Object.hasOwn(config, key) ? config[key] : undefined;
    const fallback = field.default;
    if (showWhen !== undefined) {
      if (unsettled.has(showWhen.key)) {
        unsettled.add(key);
        continue;
      }
      if (values.get(showWhen.key) !== showWhen.equals) {
        if (given !== undefined) refuse(key, { issue: 'not_applicable' });
        continue;
      }
    }
    const bad = given === undefined ? null : fieldValueIssue(field, given);
    if (bad !== null) {
      refuse(key, bad);
      unsettled.add(key);
    }
    const value = given !== undefined && bad === null ? given : fallback;
    if (value !== undefined) values.set(key, copyJson(value));
    else if (given === undefined && field.required === true) {
      refuse(key, { issue: 'required' });
      unsettled.add(key);
    }
  }
  return { config: Object.fromEntries(values), findings: sortFindings(findings).slice(0, FINDINGS_MAX) };
}

/** `caw.tokens.usage` for the definition with the id `tokens.usage`. */
export function panelTypeId(definition: Pick<PanelDefinition, 'id'>): string {
  return `${PANEL_TYPE_NAMESPACE}.${definition.id}`;
}

/** The registry folder of a definition: its id with the dots written as hyphens. */
export function panelFolderName(definition: Pick<PanelDefinition, 'id'>): string {
  return definition.id.replaceAll('.', '-');
}

/** What decides whether a type can run on this instance. */
export interface PanelEnvironment {
  readonly kind: (typeof PANEL_INSTANCE_KINDS)[number];
  readonly terminalAvailable: boolean;
  readonly hooks: boolean;
}

function unavailable(definition: PanelDefinition, env: PanelEnvironment): 'kind_task' | 'requires' | null {
  const { kinds, requires } = definition.availability;
  if (!kinds.includes(env.kind)) return env.kind === 'task' ? 'kind_task' : 'requires';
  const met = { terminal: env.terminalAvailable, hooks: env.hooks };
  return requires.every((requirement) => met[requirement]) ? null : 'requires';
}

/**
 * The session a valid config shows. A `session` field says it itself: a slot, the selected session (`context`) or, for
 * `newest` and for no value, none that a second panel could collide with. A definition without one says it with `bind` and `slot`.
 */
function bindingIn(definition: PanelDefinition, config: PanelConfigResult['config']): PanelBinding | null {
  const sessionKeys = definition.fields.filter((field) => field.type === 'session').map((field) => field.key);
  if (sessionKeys.length === 0) {
    const slot = config['slot'];
    return typeof slot === 'string' ? { kind: 'slot', slot } : { kind: 'selected' };
  }
  const key = sessionKeys.find((candidate) => Object.hasOwn(config, candidate));
  const shown = SessionBindingSchema.safeParse(key === undefined ? undefined : config[key]).data;
  if (shown?.source === 'slot') return { kind: 'slot', slot: shown.slot };
  return shown?.source === 'context' ? { kind: 'selected' } : null;
}

/**
 * What a new instance starts with. A field with `showWhen` is left out: `validatePanelConfig` fills it while it applies, and
 * written beside a config that switches the controlling field it would be refused.
 */
function startConfig(definition: PanelDefinition): Record<string, JsonValue> {
  return Object.fromEntries(
    definition.fields.flatMap((field) =>
      field.showWhen === undefined && field.default !== undefined ? [[field.key, copyJson(field.default)]] : [],
    ),
  );
}

/** Without `env` every type is available: the caller that knows the instance passes it. */
function factsOf(definition: PanelDefinition, env: PanelEnvironment | undefined): PanelTypeFacts {
  const reason = env === undefined ? null : unavailable(definition, env);
  return {
    id: panelTypeId(definition),
    available: reason === null,
    ...(reason === null ? {} : { reason }),
    single: definition.instances === 'single',
    sessionClass: definition.sessionClass,
    sessionEntry: definition.sessionEntry,
    minWidthPx: definition.size?.min.w ?? null,
    permissions: definition.permissions,
    bindingOf: (given) => {
      if (!definition.sessionClass) return null;
      const { config, findings } = validatePanelConfig(definition, given);
      return findings.length > 0 ? null : bindingIn(definition, config);
    },
    checkConfig: (given) => validatePanelConfig(definition, given).findings,
    defaultConfig: () => startConfig(definition),
  };
}

/** The catalogue port over definitions, such as `BUILTIN_PANELS`. */
export function catalogueFromDefinitions(
  definitions: readonly PanelDefinition[],
  env?: PanelEnvironment,
): PanelCatalogue {
  return createStaticCatalogue(definitions.map((definition) => factsOf(definition, env)));
}
