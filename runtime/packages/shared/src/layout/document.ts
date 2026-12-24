// The layout document `caw.layout/1` (ADR 0120). Invariant I2: it has no process, session or path field.
import { z } from 'zod';

import { LayoutIdSchema, PanelInstanceIdSchema, PanelTypeIdSchema } from './ids.ts';
import { JsonValueSchema, NOTE_KEY_PREFIX, isPlainObject, utf8ByteLength, withNotes, type JsonValue } from './json.ts';
import {
  CONFIG_MAX_BYTES,
  MAX_PX,
  MAX_SPLIT_CHILDREN,
  MAX_TAB_ITEMS,
  MAX_WEIGHT,
  MIN_PX,
  NOTES_MAX_BYTES,
} from './limits.ts';
import { safeText } from './safe-text.ts';

export const LAYOUT_SCHEMA_ID = 'caw.layout/1';
const TITLE_MAX = 80;

export interface WeightSize {
  weight: number;
}
export interface PxSize {
  px: number;
}
export type LayoutSize = WeightSize | PxSize;
export interface PanelNode {
  type: 'panel';
  id: string;
}
export interface TabsNode {
  type: 'tabs';
  active: string;
  items: string[];
}
export interface SplitChild {
  size: LayoutSize;
  min?: PxSize | undefined;
  node: LayoutNode;
}
export interface SplitNode {
  type: 'split';
  dir: 'row' | 'column';
  children: SplitChild[];
}
export type LayoutNode = PanelNode | TabsNode | SplitNode;

const WeightSizeSchema = z.strictObject({ weight: z.number().positive().max(MAX_WEIGHT) });
export const PxSizeSchema = z.strictObject({ px: z.int().min(MIN_PX).max(MAX_PX) });
export const LayoutSizeSchema = z.union([WeightSizeSchema, PxSizeSchema]).meta({ id: 'LayoutSize' });

const TitleText = safeText(z.string().min(1).max(TITLE_MAX));
export const LocalizedTextSchema = z
  .union([TitleText, z.strictObject({ en: TitleText, vi: TitleText.optional() })])
  .meta({ id: 'LocalizedText' });
export type LocalizedText = z.infer<typeof LocalizedTextSchema>;

export const PanelConfigKeySchema = z.string().regex(/^[a-z][A-Za-z0-9]{0,31}$/);
export const PanelConfigSchema = z
  .record(PanelConfigKeySchema, JsonValueSchema)
  .refine((config) => utf8ByteLength(JSON.stringify(config)) <= CONFIG_MAX_BYTES, {
    message: `the config is larger than ${String(CONFIG_MAX_BYTES)} bytes`,
    params: { finding: 'config_too_large' },
  });
export type PanelConfig = Record<string, JsonValue>;

export const PanelInstanceSchema = withNotes(
  { use: PanelTypeIdSchema, title: LocalizedTextSchema.optional(), config: PanelConfigSchema.default({}) },
  'PanelInstance',
);
export type PanelInstance = z.infer<typeof PanelInstanceSchema>;

const PanelNodeSchema = z.strictObject({ type: z.literal('panel'), id: PanelInstanceIdSchema });
const TabsNodeSchema = z.strictObject({
  type: z.literal('tabs'),
  active: PanelInstanceIdSchema,
  items: z.array(PanelInstanceIdSchema).min(2).max(MAX_TAB_ITEMS),
});
const SplitChildSchema = z.strictObject({
  size: LayoutSizeSchema,
  min: PxSizeSchema.optional(),
  get node(): z.ZodType<LayoutNode> {
    return LayoutNodeSchema;
  },
});
const SplitNodeSchema = z.strictObject({
  type: z.literal('split'),
  dir: z.enum(['row', 'column']),
  children: z.array(SplitChildSchema).min(2).max(MAX_SPLIT_CHILDREN),
});
export const LayoutNodeSchema = z
  .discriminatedUnion('type', [PanelNodeSchema, TabsNodeSchema, SplitNodeSchema])
  .meta({ id: 'LayoutNode' });

/** The size of the x- notes of one object, each as its own compact JSON object. */
function noteBytes(value: unknown): number {
  if (!isPlainObject(value)) return 0;
  return Object.entries(value)
    .filter(([key]) => key.startsWith(NOTE_KEY_PREFIX))
    .reduce((sum, [key, note]) => sum + utf8ByteLength(JSON.stringify({ [key]: note })), 0);
}

/** The notes of the document and of its panel instances count together. */
function checkNotesSize(doc: Record<string, unknown>, ctx: z.RefinementCtx): void {
  const panels = isPlainObject(doc['panels']) ? Object.values(doc['panels']) : [];
  const bytes = [doc, ...panels].reduce<number>((sum, value) => sum + noteBytes(value), 0);
  if (bytes <= NOTES_MAX_BYTES) return;
  ctx.addIssue({
    code: 'custom',
    message: `the x- notes are larger than ${String(NOTES_MAX_BYTES)} bytes`,
    params: { finding: 'notes_too_large' },
  });
}

export const LayoutDocumentSchema = withNotes(
  {
    schema: z.literal(LAYOUT_SCHEMA_ID),
    id: LayoutIdSchema,
    title: LocalizedTextSchema,
    description: LocalizedTextSchema.optional(),
    narrow: z.literal('tabs').default('tabs'),
    root: LayoutNodeSchema,
    panels: z.record(PanelInstanceIdSchema, PanelInstanceSchema),
  },
  'LayoutDocument',
  checkNotesSize,
);
export type LayoutDocument = z.infer<typeof LayoutDocumentSchema>;
