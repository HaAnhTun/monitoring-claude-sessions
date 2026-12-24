// The files the customization store writes (ADR 0120). All strict; none names a process, a session or a path.
import { z } from 'zod';

import { IsoTimeSchema } from '../api/time.ts';
import { CHANGES_MAX, LayoutChangeSchema } from './diff.ts';
import { LayoutDocumentSchema } from './document.ts';
import { FindingSchema } from './findings.ts';
import { LayoutHashSchema, LayoutIdSchema, ProposalIdSchema } from './ids.ts';
import { ASSUMPTIONS_MAX, FINDINGS_MAX, MAX_OPS_PER_BATCH } from './limits.ts';
import { LayoutOpSchema } from './ops.ts';
import { AssumptionTextSchema, RequestTextSchema } from './safe-text.ts';

const PERMISSIONS_MAX = 16;
const PERMISSION_MAX_CHARS = 64;

/** Who made the change that is now applied. */
const AppliedBySchema = z.enum(['ui', 'cli', 'disk', 'system']);

/** `active.json`: the commit point. */
export const ActivePointerSchema = z.strictObject({
  schema: z.literal('caw.active/1'),
  layout: LayoutIdSchema,
  hash: LayoutHashSchema,
  seq: z.int().min(0),
  appliedAt: IsoTimeSchema,
  by: AppliedBySchema,
  proposal: ProposalIdSchema.optional(),
});
export type ActivePointer = z.infer<typeof ActivePointerSchema>;

/** `history/<seq>-<hash8>.json`: one applied document. */
export const RevisionSchema = z.strictObject({
  schema: z.literal('caw.revision/1'),
  seq: z.int().min(1),
  layout: LayoutIdSchema,
  hash: LayoutHashSchema,
  kind: z.enum(['ops', 'apply', 'switch', 'undo', 'reset', 'rollback']),
  by: AppliedBySchema,
  at: IsoTimeSchema,
  proposal: ProposalIdSchema.optional(),
  rollbackOf: z.int().min(1).optional(),
  doc: LayoutDocumentSchema,
});
export type Revision = z.infer<typeof RevisionSchema>;

/** `settings.json`: read while the app runs. */
export const CustomizeSettingsSchema = z.strictObject({
  schema: z.literal('caw.customize/1'),
  enabled: z.boolean().default(false),
});
export type CustomizeSettings = z.infer<typeof CustomizeSettingsSchema>;

/** `proposals/<id>.json`: a change that waits for the person. A stale one is proposed again, never amended. */
export const ProposalSchema = z.strictObject({
  schema: z.literal('caw.proposal/1'),
  id: ProposalIdSchema,
  status: z.enum(['pending', 'applied', 'rejected', 'stale', 'expired']),
  /** An agent through the CLI, an edited layout file, or a person. */
  source: z.enum(['agent', 'disk', 'person']),
  createdAt: IsoTimeSchema,
  expiresAt: IsoTimeSchema,
  resolvedAt: IsoTimeSchema.optional(),
  appliedSeq: z.int().min(1).optional(),
  base: z.strictObject({ id: LayoutIdSchema, hash: LayoutHashSchema }),
  /** The id of a new layout; without it the base layout is the target. */
  as: LayoutIdSchema.optional(),
  ops: z.array(LayoutOpSchema).max(MAX_OPS_PER_BATCH).nullable(),
  doc: LayoutDocumentSchema.nullable(),
  candidateHash: LayoutHashSchema.nullable(),
  request: RequestTextSchema.default(''),
  assumptions: z.array(AssumptionTextSchema).max(ASSUMPTIONS_MAX).default([]),
  changes: z.array(LayoutChangeSchema).max(CHANGES_MAX),
  permissions: z.array(z.string().max(PERMISSION_MAX_CHARS)).max(PERMISSIONS_MAX).default([]),
  findings: z.array(FindingSchema).max(FINDINGS_MAX),
  /** For a `disk` proposal: the edited file by name, and the hash of its bytes. */
  file: z
    .strictObject({ name: z.string().regex(/^[a-z][a-z0-9-]{0,39}\.json$/), bytesHash: LayoutHashSchema })
    .nullable(),
});
export type Proposal = z.infer<typeof ProposalSchema>;
