// The JSON Schemas of the layout system for agents (ADR 0122): a table and a pure function. The generator writes the files
// under `schemas/layout/` from the table, and a command that prints a schema calls the same function.
import { z } from 'zod';

import { LayoutDocumentSchema } from './document.ts';
import { ActivePointerSchema, CustomizeSettingsSchema, ProposalSchema, RevisionSchema } from './files.ts';
import { FindingSchema } from './findings.ts';
import { isPlainObject, NOTE_KEY_PREFIX } from './json.ts';
import { LayoutOpsRequestSchema } from './ops.ts';
import { RenderReportSchema } from './report.ts';

export type LayoutJsonSchemaName =
  'layout' | 'layout-ops' | 'finding' | 'proposal' | 'revision' | 'active' | 'settings' | 'render-report';

export interface LayoutJsonSchemaEntry {
  readonly name: LayoutJsonSchemaName;
  /** The path under `schemas/`. */
  readonly file: string;
  readonly schema: z.ZodType;
  /** `input`: what may be written (defaults may be left out). `output`: what the app writes. */
  readonly io: 'input' | 'output';
  readonly title: string;
  readonly description: string;
}

const entry = (
  name: LayoutJsonSchemaName,
  schema: z.ZodType,
  io: LayoutJsonSchemaEntry['io'],
  title: string,
  description: string,
): LayoutJsonSchemaEntry => ({ name, file: `layout/${name}.v1.schema.json`, schema, io, title, description });

export const LAYOUT_JSON_SCHEMAS: readonly LayoutJsonSchemaEntry[] = [
  entry('layout', LayoutDocumentSchema, 'input', 'Layout document', 'A layout of the Workspace page (caw.layout/1).'),
  entry('layout-ops', LayoutOpsRequestSchema, 'input', 'Layout operations', 'Changes to a layout, by panel id.'),
  entry('finding', FindingSchema, 'output', 'Finding', 'One problem of a layout or of a request.'),
  entry('proposal', ProposalSchema, 'output', 'Proposal', 'A change that waits for the person (caw.proposal/1).'),
  entry('revision', RevisionSchema, 'output', 'Revision', 'One applied layout (caw.revision/1).'),
  entry('active', ActivePointerSchema, 'output', 'Active pointer', 'The applied revision, active.json (caw.active/1).'),
  entry('settings', CustomizeSettingsSchema, 'input', 'Customization settings', 'settings.json (caw.customize/1).'),
  entry('render-report', RenderReportSchema, 'input', 'Render report', 'What a browser says it rendered.'),
];

const NOTES_MARKER = 'x-caw-notes';

/**
 * An object that keeps notes takes `x-` keys and no other key, which the validator checks and zod cannot say: the marker of
 * a JSON Schema that zod printed becomes that rule, at every depth.
 */
export function withNoteProperties(object: Record<string, unknown>): Record<string, unknown> {
  const { [NOTES_MARKER]: marker, ...rest } = Object.fromEntries(
    Object.entries(object).map(([key, value]) => [key, rewritten(value)]),
  );
  if (marker !== true) return rest;
  return { ...rest, patternProperties: { [`^${NOTE_KEY_PREFIX}`]: {} }, additionalProperties: false };
}

function rewritten(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(rewritten);
  return isPlainObject(value) ? withNoteProperties(value) : value;
}

export function layoutJsonSchema(name: LayoutJsonSchemaName): Record<string, unknown> {
  const found = LAYOUT_JSON_SCHEMAS.find((one) => one.name === name);
  if (found === undefined) throw new RangeError('not a layout schema');
  return withNoteProperties(z.toJSONSchema(found.schema, { target: 'draft-2020-12', io: found.io }));
}
