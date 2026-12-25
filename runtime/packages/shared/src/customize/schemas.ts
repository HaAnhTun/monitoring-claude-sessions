// The registry of `customize schema [NAME]` (ADR 0128): the JSON Schemas an agent reads, since an installed skill has no
// `schemas/` folder. Printed as compact JSON on one line.
import { z } from 'zod';

import {
  CustomizeManifestSchema,
  PanelCatalogEntrySchema,
  type SchemaData,
  type SchemaList,
} from '../cli/customize-results.ts';
import { utf8ByteLength } from './bytes.ts';
import { layoutJsonSchema, nearNames, withNoteProperties } from './layout-port.ts';
import {
  FIELD_RANGES,
  LIFECYCLE_STATES,
  ProjectIdSchema,
  SessionBindingSchema,
  localize,
  registryPanels,
  type PanelDefinition,
  type PanelField,
} from './registry-port.ts';

type Schema = Record<string, unknown>;

const STRING_MAX = 200;
const LIST_MAX = 16;

const zodSchema = (schema: z.ZodType): Schema =>
  withNoteProperties(z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input' }));

const fragment = (schema: z.ZodType): Schema => {
  return Object.fromEntries(Object.entries(zodSchema(schema)).filter(([key]) => key !== '$schema'));
};

const bounded = (min: number | undefined, max: number | undefined): Schema => ({
  ...(min === undefined ? {} : { minimum: min }),
  ...(max === undefined ? {} : { maximum: max }),
});

const choices = (values: readonly string[]): Schema => ({ type: 'string', enum: [...values] });

const list = (items: Schema): Schema => ({ type: 'array', items, uniqueItems: true });

function fieldShape(field: PanelField): Schema {
  switch (field.type) {
    case 'boolean':
      return { type: 'boolean' };
    case 'int':
      return { type: 'integer', ...bounded(field.min, field.max) };
    case 'number':
      return { type: 'number', ...bounded(field.min, field.max) };
    case 'duration':
      return { type: 'integer', ...bounded(field.min ?? 1, field.max) };
    case 'string':
      return {
        type: 'string',
        maxLength: field.maxLength ?? STRING_MAX,
        ...(field.pattern === undefined ? {} : { pattern: field.pattern }),
      };
    case 'enum':
      return choices(field.options.map((option) => option.value));
    case 'multi-enum':
      return list(choices(field.options.map((option) => option.value)));
    case 'state-filter':
      return { ...list(choices(LIFECYCLE_STATES)), minItems: 1 };
    case 'range':
      return choices(FIELD_RANGES);
    case 'string-list':
      return { ...list({ type: 'string', maxLength: field.maxLength ?? STRING_MAX }), maxItems: LIST_MAX };
    case 'session':
      return fragment(SessionBindingSchema);
    case 'folder':
      return fragment(ProjectIdSchema.nullable());
  }
}

function fieldSchema(field: PanelField): Schema {
  const when =
    field.showWhen === undefined ? '' : ` Only with ${field.showWhen.key} = ${JSON.stringify(field.showWhen.equals)}.`;
  return {
    ...fieldShape(field),
    description: `${localize(field.label, 'en')}.${when}`,
    ...(field.default === undefined ? {} : { default: field.default }),
  };
}

/** The `config` object of one panel type, from its field descriptors. */
export function configSchema(definition: PanelDefinition): Schema {
  const required = definition.fields
    .filter((field) => field.required === true && field.default === undefined && field.showWhen === undefined)
    .map((field) => field.key);
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: Object.fromEntries(definition.fields.map((field) => [field.key, fieldSchema(field)])),
    additionalProperties: false,
    ...(required.length === 0 ? {} : { required }),
  };
}

/** What a proposal holds of other schemas: named, not repeated. */
const ELSEWHERE: Readonly<Record<string, string>> = {
  LayoutDocument: 'a layout document: schema layout',
  LayoutNode: 'a node of a layout: schema layout',
  PanelInstance: 'a panel of a layout: schema layout',
  LayoutOp: 'an op: schema ops',
};

function proposalSchema(): Schema {
  const schema = layoutJsonSchema('proposal');
  const own = z.record(z.string(), z.unknown()).parse(schema['$defs'] ?? {});
  const defs = Object.entries(own).map(([name, def]) => {
    const note = ELSEWHERE[name];
    return [name, note === undefined ? def : { description: note }];
  });
  return { ...schema, $defs: Object.fromEntries(defs) };
}

interface Entry {
  readonly summary: string;
  readonly build: () => Schema;
}

const FIXED: Readonly<Record<string, Entry>> = {
  layout: { summary: 'a layout document (--doc)', build: () => layoutJsonSchema('layout') },
  ops: { summary: 'the ops of a proposal (--op, --ops-file)', build: () => layoutJsonSchema('layout-ops') },
  proposal: { summary: 'a staged proposal', build: proposalSchema },
  report: { summary: 'what a browser says it rendered', build: () => layoutJsonSchema('render-report') },
  findings: { summary: 'a finding, with every code', build: () => layoutJsonSchema('finding') },
  panel: { summary: 'customize catalog panels ID --json', build: () => zodSchema(PanelCatalogEntrySchema) },
  manifest: { summary: 'customize --json', build: () => zodSchema(CustomizeManifestSchema) },
};

const CONFIG_PREFIX = 'config:';

export function schemaNames(): string[] {
  return [...Object.keys(FIXED), ...registryPanels().map((panel) => `${CONFIG_PREFIX}${panel.type}`)];
}

function entryOf(name: string): Entry | null {
  if (Object.hasOwn(FIXED, name)) return FIXED[name] ?? null;
  const panel = registryPanels().find((candidate) => `${CONFIG_PREFIX}${candidate.type}` === name);
  return panel === undefined
    ? null
    : { summary: `the config of ${panel.type}`, build: () => configSchema(panel.definition) };
}

export function customizeSchema(name: string): SchemaData | null {
  const entry = entryOf(name);
  if (entry === null) return null;
  const text = JSON.stringify(entry.build());
  return { name, bytes: utf8ByteLength(text), schema: z.record(z.string(), z.json()).parse(JSON.parse(text)) };
}

export function listSchemas(): SchemaList {
  return {
    names: schemaNames().flatMap((name) => {
      const found = customizeSchema(name);
      const entry = entryOf(name);
      return found === null || entry === null ? [] : [{ name, bytes: found.bytes, summary: entry.summary }];
    }),
  };
}

/** The names a mistyped one may stand for. */
export function didYouMean(given: string, known: readonly string[] = schemaNames()): string[] {
  return nearNames(given, known);
}
