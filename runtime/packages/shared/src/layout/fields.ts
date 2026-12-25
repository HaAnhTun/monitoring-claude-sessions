// The closed vocabulary of the config fields of a panel (ADR 0124): twelve types. One descriptor gives the validator and the
// default of a config key. A panel whose settings do not fit is split, it does not get a settings component of its own.
import { z } from 'zod';

import { LIFECYCLE_STATES, LifecycleStateSchema } from '../api/entities.ts';
import { ProjectIdSchema } from '../api/ids.ts';
import { PanelConfigKeySchema } from './document.ts';
import { SlotIdSchema } from './ids.ts';
import type { JsonValue } from './json.ts';
import { LocalTextSchema } from './local-text.ts';
import { isSafeText } from './safe-text.ts';

export const PANEL_FIELD_TYPES = [
  'boolean',
  'int',
  'number',
  'string',
  'enum',
  'multi-enum',
  'duration',
  'session',
  'folder',
  'state-filter',
  'range',
  'string-list',
] as const;
export type PanelFieldType = (typeof PANEL_FIELD_TYPES)[number];

export const FIELD_RANGES = ['24h', '7d', '30d', 'all'] as const;
/** Longest string of a `string` or `string-list` field that names no limit of its own. */
export const STRING_VALUE_MAX = 200;
export const STRING_LIST_MAX = 16;
const OPTIONS_MAX = 32;

/** Which session a panel shows. It names no session: a slot is bound by the person at run time. */
export const SessionBindingSchema = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('context') }),
  z.strictObject({ source: z.literal('slot'), slot: SlotIdSchema }),
  z.strictObject({ source: z.literal('newest'), folder: ProjectIdSchema }),
]);

const FieldOptionSchema = z.strictObject({ value: z.string().min(1).max(64), label: LocalTextSchema.optional() });

const common = {
  key: PanelConfigKeySchema,
  label: LocalTextSchema,
  help: LocalTextSchema.optional(),
  advanced: z.boolean().optional(),
  /** A field with no default that must be set while it applies. */
  required: z.boolean().optional(),
  /** The field applies only while an earlier field has this value. */
  showWhen: z
    .strictObject({ key: PanelConfigKeySchema, equals: z.union([z.string(), z.number(), z.boolean()]) })
    .optional(),
};

const numeric = { min: z.number().optional(), max: z.number().optional(), default: z.number().optional() };
const text = { maxLength: z.int().min(1).max(STRING_VALUE_MAX).optional() };
const options = z.array(FieldOptionSchema).min(1).max(OPTIONS_MAX);

export const PanelFieldSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...common, type: z.literal('boolean'), default: z.boolean().optional() }),
  z.strictObject({ ...common, ...numeric, type: z.literal('int') }),
  z.strictObject({ ...common, ...numeric, type: z.literal('number') }),
  z.strictObject({
    ...common,
    ...text,
    type: z.literal('string'),
    pattern: z.string().max(200).optional(),
    default: z.string().optional(),
  }),
  z.strictObject({ ...common, type: z.literal('enum'), options, default: z.string().optional() }),
  z.strictObject({ ...common, type: z.literal('multi-enum'), options, default: z.array(z.string()).optional() }),
  // whole seconds
  z.strictObject({ ...common, ...numeric, type: z.literal('duration') }),
  z.strictObject({ ...common, type: z.literal('session'), default: SessionBindingSchema.optional() }),
  z.strictObject({ ...common, type: z.literal('folder'), default: ProjectIdSchema.nullable().optional() }),
  z.strictObject({
    ...common,
    type: z.literal('state-filter'),
    default: z.array(LifecycleStateSchema).optional(),
  }),
  z.strictObject({ ...common, type: z.literal('range'), default: z.enum(FIELD_RANGES).optional() }),
  z.strictObject({ ...common, ...text, type: z.literal('string-list'), default: z.array(z.string()).optional() }),
]);
export type PanelField = z.infer<typeof PanelFieldSchema>;

export interface FieldIssue {
  readonly issue: string;
  readonly allowed?: readonly string[];
  /** The bound a number broke. */
  readonly limit?: number;
}

const issue = (name: string, allowed?: readonly string[]): FieldIssue => ({
  issue: name,
  ...(allowed === undefined ? {} : { allowed }),
});

function numberIssue(value: unknown, integer: boolean, min?: number, max?: number): FieldIssue | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return issue('not_a_number');
  if (integer && !Number.isSafeInteger(value)) return issue('not_an_integer');
  if (min !== undefined && value < min) return { issue: 'too_small', limit: min };
  return max !== undefined && value > max ? { issue: 'too_big', limit: max } : null;
}

function stringIssue(value: unknown, maxLength: number = STRING_VALUE_MAX): FieldIssue | null {
  if (typeof value !== 'string') return issue('not_a_string');
  if (value.length > maxLength) return issue('too_long');
  return isSafeText(value) ? null : issue('unsafe_text');
}

/** A list whose items are all of `allowed`, each once. */
function choiceIssue(value: unknown, allowed: readonly string[]): FieldIssue | null {
  if (!Array.isArray(value)) return issue('not_a_list');
  const items: readonly unknown[] = value;
  if (!items.every((item) => typeof item === 'string' && allowed.includes(item))) return issue('not_allowed', allowed);
  return new Set(items).size === items.length ? null : issue('duplicate');
}

/** Why `value` is not a value of the field, or `null`. */
export function fieldValueIssue(field: PanelField, value: unknown): FieldIssue | null {
  switch (field.type) {
    case 'boolean':
      return typeof value === 'boolean' ? null : issue('not_a_boolean');
    case 'int':
      return numberIssue(value, true, field.min, field.max);
    case 'number':
      return numberIssue(value, false, field.min, field.max);
    case 'duration':
      return numberIssue(value, true, field.min ?? 1, field.max);
    case 'string': {
      const found = stringIssue(value, field.maxLength);
      if (found !== null || field.pattern === undefined) return found;
      return new RegExp(field.pattern, 'u').test(String(value)) ? null : issue('pattern');
    }
    case 'enum': {
      const allowed = field.options.map((option) => option.value);
      return typeof value === 'string' && allowed.includes(value) ? null : issue('not_allowed', allowed);
    }
    case 'multi-enum':
      return choiceIssue(
        value,
        field.options.map((option) => option.value),
      );
    case 'session':
      return SessionBindingSchema.safeParse(value).success ? null : issue('not_a_session_binding');
    case 'folder':
      return value === null || ProjectIdSchema.safeParse(value).success ? null : issue('not_a_folder');
    case 'state-filter':
      if (Array.isArray(value) && value.length === 0) return issue('empty_list');
      return choiceIssue(value, LIFECYCLE_STATES);
    case 'range':
      return FIELD_RANGES.some((range) => range === value) ? null : issue('not_allowed', FIELD_RANGES);
    case 'string-list': {
      if (!Array.isArray(value)) return issue('not_a_list');
      if (value.length > STRING_LIST_MAX) return issue('too_many');
      const items: readonly unknown[] = value;
      for (const item of items) {
        const found = stringIssue(item, field.maxLength);
        if (found !== null) return found;
      }
      return null;
    }
  }
}

/** A copy of a JSON value, so a caller that changes a config cannot change a default. */
export function copyJson(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(copyJson);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyJson(item)]));
}
