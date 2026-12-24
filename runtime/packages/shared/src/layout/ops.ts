// The closed vocabulary of changes (ADR 0120): seven operations that name panels by instance id, never by tree position. Like
// the document, no operation has a process, session or path field.
import { z } from 'zod';

import {
  LayoutSizeSchema,
  LocalizedTextSchema,
  PanelConfigKeySchema,
  PanelConfigSchema,
  PxSizeSchema,
} from './document.ts';
import { jsonPointer, makeFinding, safePointer, sortFindings, type Finding } from './findings.ts';
import { HashPrefixSchema, PanelInstanceIdSchema, PanelTypeIdSchema } from './ids.ts';
import { jsonShapeFindings } from './json-shape.ts';
import { JsonValueSchema } from './json.ts';
import { FINDINGS_MAX, MAX_OPS_PER_BATCH, PATH_SEGMENT_MAX } from './limits.ts';
import { sanitizeCellText } from './safe-text.ts';

export const LAYOUT_OP_NAMES = ['add', 'remove', 'move', 'resize', 'hide', 'show', 'set'] as const;
export type LayoutOpName = (typeof LAYOUT_OP_NAMES)[number];

export const LAYOUT_SIDES = ['left', 'right', 'top', 'bottom'] as const;
export type LayoutSide = (typeof LAYOUT_SIDES)[number];

/** `into` a tab group, or `side` of the panel `beside`, or `side` alone for the edge of the window. */
const place = {
  beside: PanelInstanceIdSchema.optional(),
  side: z.enum(LAYOUT_SIDES).optional(),
  into: PanelInstanceIdSchema.optional(),
};

const AddOpSchema = z.strictObject({
  op: z.literal('add'),
  use: PanelTypeIdSchema,
  id: PanelInstanceIdSchema.optional(),
  ...place,
  size: LayoutSizeSchema.optional(),
  config: PanelConfigSchema.optional(),
  title: LocalizedTextSchema.optional(),
});
const RemoveOpSchema = z.strictObject({ op: z.literal('remove'), panel: PanelInstanceIdSchema });
const MoveOpSchema = z.strictObject({ op: z.literal('move'), panel: PanelInstanceIdSchema, ...place });
const ResizeOpSchema = z.strictObject({
  op: z.literal('resize'),
  panel: PanelInstanceIdSchema,
  size: LayoutSizeSchema,
  min: PxSizeSchema.optional(),
  /** 0 (the default) is the node of the panel, 1 the split that holds it, and so on. */
  up: z.int().min(0).optional(),
});
const HideOpSchema = z.strictObject({ op: z.literal('hide'), panel: PanelInstanceIdSchema });
const ShowOpSchema = z.strictObject({
  op: z.literal('show'),
  panel: PanelInstanceIdSchema,
  ...place,
  size: LayoutSizeSchema.optional(),
});
const SetOpSchema = z.strictObject({
  op: z.literal('set'),
  panel: PanelInstanceIdSchema,
  /** A top-level merge: a value replaces the old value of its key, `null` removes the key. */
  config: z.record(PanelConfigKeySchema, JsonValueSchema).optional(),
  title: LocalizedTextSchema.nullable().optional(),
});

interface Placed {
  op: string;
  beside?: string | undefined;
  side?: LayoutSide | undefined;
  into?: string | undefined;
}

/** `add` and `move` need a place; `show` without one goes to the right edge. */
function checkPlacement(op: Placed, ctx: z.RefinementCtx): void {
  if (op.op !== 'add' && op.op !== 'move' && op.op !== 'show') return;
  const refuse = (path: string[], message: string): void => {
    ctx.addIssue({ code: 'custom', path, message, params: { finding: 'op_position_invalid' } });
  };
  if (op.into !== undefined) {
    if (op.beside !== undefined || op.side !== undefined) refuse(['into'], 'into goes without beside and side');
  } else if (op.side === undefined) {
    if (op.beside !== undefined) refuse(['side'], 'beside needs a side');
    else if (op.op !== 'show') refuse([], 'give into, or side with an optional beside');
  }
}

export const LayoutOpSchema = z
  .discriminatedUnion('op', [
    AddOpSchema,
    RemoveOpSchema,
    MoveOpSchema,
    ResizeOpSchema,
    HideOpSchema,
    ShowOpSchema,
    SetOpSchema,
  ])
  .superRefine(checkPlacement)
  .meta({ id: 'LayoutOp' });
export type LayoutOp = z.infer<typeof LayoutOpSchema>;

export const LayoutOpsRequestSchema = z
  .strictObject({ baseHash: HashPrefixSchema.optional(), ops: z.array(LayoutOpSchema).min(1).max(MAX_OPS_PER_BATCH) })
  .meta({ id: 'LayoutOpsRequest' });
export type LayoutOpsRequest = z.infer<typeof LayoutOpsRequestSchema>;

type Parsed<T> = { ok: true; value: T } | { ok: false; findings: Finding[] };

/** The findings of one zod issue; `prefix` leads to the value that was parsed. */
function findingsOf(issue: z.core.$ZodIssue, prefix: readonly PropertyKey[]): Finding[] {
  const path = [...prefix, ...issue.path];
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map((key) =>
      makeFinding('field_unknown', safePointer([...path, key]), {
        message: `unknown key "${sanitizeCellText(key, PATH_SEGMENT_MAX)}"`,
      }),
    );
  }
  const message = sanitizeCellText(issue.message);
  if (issue.code === 'custom' && issue.params?.['finding'] === 'op_position_invalid') {
    return [makeFinding('op_position_invalid', safePointer(path), { message })];
  }
  if (issue.code === 'custom' && issue.params?.['finding'] === 'config_too_large') {
    return [makeFinding('config_too_large', safePointer(path), { message })];
  }
  // `size` or `min` of an op, with or without `ops/<index>` in front of it
  const field = path[0] === 'ops' ? 2 : 0;
  if (path[field] === 'size' || path[field] === 'min') {
    return [makeFinding('size_invalid', safePointer(path.slice(0, field + 1)))];
  }
  return [makeFinding('op_invalid', safePointer(path), { message })];
}

function failure(findings: readonly Finding[]): { ok: false; findings: Finding[] } {
  return { ok: false, findings: sortFindings(findings).slice(0, FINDINGS_MAX) };
}

/** The shape guard, then the schema. Nothing throws: the engine that calls this holds every terminal. */
function parseGuarded<T>(schema: z.ZodType<T>, raw: unknown, prefix: readonly PropertyKey[]): Parsed<T> {
  try {
    const shape = jsonShapeFindings(raw);
    if (shape.length > 0) {
      const base = jsonPointer(prefix);
      return failure(shape.map((finding) => ({ ...finding, path: `${base}${finding.path}` })));
    }
    const parsed = schema.safeParse(raw);
    if (parsed.success) return { ok: true, value: parsed.data };
    return failure(parsed.error.issues.flatMap((issue) => findingsOf(issue, prefix)));
  } catch (error) {
    return failure([makeFinding(error instanceof RangeError ? 'json_too_deep' : 'op_invalid', jsonPointer(prefix))]);
  }
}

/** One operation of a batch; `index` is its place in the request, for the paths. */
export function parseLayoutOp(raw: unknown, index: number): Parsed<LayoutOp> {
  return parseGuarded(LayoutOpSchema, raw, ['ops', index]);
}

export type ParseOpsRequestResult = { ok: true; request: LayoutOpsRequest } | { ok: false; findings: Finding[] };

/** The body of an ops request, or the operations of a file or a command line wrapped as one. */
export function parseOpsRequest(raw: unknown): ParseOpsRequestResult {
  const parsed = parseGuarded(LayoutOpsRequestSchema, raw, []);
  return parsed.ok ? { ok: true, request: parsed.value } : parsed;
}
