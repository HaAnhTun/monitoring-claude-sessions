// The bodies and responses of the layout routes (ADR 0122). All strict. A session name appears only in the two slot
// responses and the bind body, which the session tier alone reaches; the snapshot says that a slot is bound, no more.
// There is no body that lets the CLI apply.
import { z } from 'zod';

import { intString } from '../api/ids.ts';
import { TerminalNameSchema } from '../api/terminal.ts';
import { IsoTimeSchema } from '../api/time.ts';
import { PanelUnavailableReasonSchema } from './catalogue.ts';
import { LayoutChangeSchema } from './diff.ts';
import { LayoutDocumentSchema, LocalizedTextSchema } from './document.ts';
import { ProposalSchema } from './files.ts';
import { FindingSchema } from './findings.ts';
import {
  HashPrefixSchema,
  LayoutHashSchema,
  LayoutIdSchema,
  PanelInstanceIdSchema,
  ProposalIdSchema,
  SlotIdSchema,
} from './ids.ts';
import { FINDINGS_MAX, MAX_LAYOUT_FILES, MAX_OPS_PER_BATCH, MAX_SLOTS, PROPOSALS_KEEP } from './limits.ts';
import { LayoutOpSchema } from './ops.ts';
import { ReportSummarySchema } from './report.ts';
import { RequestTextSchema } from './safe-text.ts';

/** Changes a pending summary shows; the proposal itself holds all of them. */
export const PENDING_CHANGES_MAX = 12;
/** The built-ins beside the files. */
const LAYOUT_LIST_MAX = MAX_LAYOUT_FILES + 8;

/** A proposal in a list, and the one that waits in the snapshot: no document and no operation. */
export const PendingSummarySchema = z.strictObject({
  id: ProposalIdSchema,
  source: ProposalSchema.shape.source,
  createdAt: IsoTimeSchema,
  request: RequestTextSchema,
  changes: z.array(LayoutChangeSchema).max(PENDING_CHANGES_MAX),
  findings: z.strictObject({ errors: z.int().min(0), warnings: z.int().min(0) }),
  /** `null` for an edited file that cannot be used: there is nothing to apply. */
  candidateHash: LayoutHashSchema.nullable(),
});
export type PendingSummary = z.infer<typeof PendingSummarySchema>;

/** What `GET /layout` serves. */
export const LayoutGetResponseSchema = z.strictObject({
  enabled: z.boolean(),
  /** Grows with every visible change; a part of the ETag. */
  revision: z.int().min(0),
  hash: LayoutHashSchema,
  seq: z.int().min(0),
  source: z.enum(['builtin', 'user', 'fallback']),
  document: LayoutDocumentSchema,
  panels: z.record(
    PanelInstanceIdSchema,
    z.strictObject({ available: z.boolean(), reason: PanelUnavailableReasonSchema.optional() }),
  ),
  /** The newest proposal that waits. */
  pending: PendingSummarySchema.nullable(),
  pendingCount: z.int().min(0),
  /** An edit of the file of the applied layout waits for Apply. */
  driftOnDisk: z.boolean(),
  slots: z.record(SlotIdSchema, z.strictObject({ bound: z.literal(true) })),
  status: z.strictObject({ state: z.enum(['ok', 'degraded']), code: z.string().nullable() }),
  canUndo: z.boolean(),
});
export type LayoutGetResponse = z.infer<typeof LayoutGetResponseSchema>;

export const MutationResponseSchema = z.strictObject({
  applied: z.boolean(),
  unchanged: z.boolean().optional(),
  snapshot: LayoutGetResponseSchema,
  findings: z.array(FindingSchema).max(FINDINGS_MAX),
});
export type MutationResponse = z.infer<typeof MutationResponseSchema>;

/** For a change that is no change of the layout: rejecting a proposal and the switch. */
export const SnapshotResponseSchema = z.strictObject({ snapshot: LayoutGetResponseSchema });
export type SnapshotResponse = z.infer<typeof SnapshotResponseSchema>;

export const LayoutListResponseSchema = z.strictObject({
  layouts: z
    .array(
      z.strictObject({
        id: LayoutIdSchema,
        builtin: z.boolean(),
        file: z.boolean(),
        active: z.boolean(),
        state: z.enum(['ok', 'invalid', 'newer']),
        title: LocalizedTextSchema.nullable(),
        findings: z.array(FindingSchema).max(FINDINGS_MAX),
      }),
    )
    .max(LAYOUT_LIST_MAX),
});
export type LayoutListResponse = z.infer<typeof LayoutListResponseSchema>;

export const ProposalsQuerySchema = z.strictObject({
  status: z.enum(['pending', 'all']).optional(),
  limit: intString(1, PROPOSALS_KEEP).optional(),
});
export type ProposalsQuery = z.infer<typeof ProposalsQuerySchema>;

export const ProposalsResponseSchema = z.strictObject({
  proposals: z.array(PendingSummarySchema).max(PROPOSALS_KEEP),
});
export type ProposalsResponse = z.infer<typeof ProposalsResponseSchema>;

export const ProposalParamsSchema = z.strictObject({ pid: ProposalIdSchema });
export const ProposalResponseSchema = z.strictObject({ proposal: ProposalSchema });
export type ProposalResponse = z.infer<typeof ProposalResponseSchema>;

/** Apply what you saw: the hash of the candidate the person previewed. */
export const ProposalApplyBodySchema = z.strictObject({ candidateHash: LayoutHashSchema });
export const ProposalRejectBodySchema = z.strictObject({ restoreFile: z.boolean().optional() });

/** The person's own gesture names the layout it was made on. */
export const LayoutOpsBodySchema = z.strictObject({
  baseHash: HashPrefixSchema,
  ops: z.array(LayoutOpSchema).min(1).max(MAX_OPS_PER_BATCH),
});
export type LayoutOpsBody = z.infer<typeof LayoutOpsBodySchema>;

export const LayoutSwitchBodySchema = z.strictObject({ id: LayoutIdSchema });
/** `to`: an earlier revision; without it the one before. `baseHash`: of the layout the undo takes a change back from. */
export const LayoutUndoBodySchema = z.strictObject({
  to: z.int().min(1).optional(),
  baseHash: HashPrefixSchema.optional(),
});
export const LayoutResetBodySchema = z.strictObject({ id: LayoutIdSchema });
export const LayoutSettingsBodySchema = z.strictObject({ enabled: z.boolean() });

export const SlotParamsSchema = z.strictObject({ slot: SlotIdSchema });
export const SlotBindBodySchema = z.strictObject({ session: TerminalNameSchema });

const slotBindings = z
  .record(SlotIdSchema, z.strictObject({ session: TerminalNameSchema, boundAt: IsoTimeSchema }))
  .refine((slots) => Object.keys(slots).length <= MAX_SLOTS, { message: 'too many slots' });

export const SlotsResponseSchema = z.strictObject({ slots: slotBindings });
export type SlotsResponse = z.infer<typeof SlotsResponseSchema>;

export const SlotBindResponseSchema = z.strictObject({
  slots: slotBindings,
  /** The slot the session left; a session is in one slot at most. */
  movedFrom: SlotIdSchema.nullable(),
});
export type SlotBindResponse = z.infer<typeof SlotBindResponseSchema>;

export const ReportQuerySchema = z.strictObject({ hash: HashPrefixSchema.optional() });
export const ReportPostResponseSchema = z.strictObject({ accepted: z.literal(true), rolledBack: z.boolean() });
export type ReportPostResponse = z.infer<typeof ReportPostResponseSchema>;

export const ReportGetResponseSchema = z.strictObject({
  /** The hash of the applied layout. */
  hash: LayoutHashSchema,
  clients: ReportSummarySchema.shape.clients,
});
export type ReportGetResponse = z.infer<typeof ReportGetResponseSchema>;
