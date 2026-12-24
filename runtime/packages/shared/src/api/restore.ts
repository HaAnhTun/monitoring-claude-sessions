// The wire contract of the restore list (ADR 0113): the conversations that were open in the workspace and can be offered for
// `claude --resume` after a restart. Ids, a folder and times only: never output, a prompt, a title, a token or an argument.
// The routes that answer with these shapes belong to the server; the engine writes the same vocabulary to its file.
import { z } from 'zod';

import { TERMINAL_RESTORE_POLICIES } from '../config/runtime/terminal.ts';
import { ResumeReasonSchema } from './folders.ts';
import { CountSchema, ProjectIdSchema, SessionIdSchema } from './ids.ts';
import { FolderPathSchema } from './terminal.ts';
import { IsoTimeSchema } from './time.ts';

/** Entries kept at most: the largest `terminal.maxSessions`. */
export const RESTORE_MAX_ENTRIES = 64;
/** An entry that no terminal was seen with for this long is dropped. */
export const RESTORE_ENTRY_TTL_DAYS = 14;
export const RESTORE_ENTRY_ID_RE = /^r_[0-9a-f]{12}$/;
export const RestoreEntryIdSchema = z.string().regex(RESTORE_ENTRY_ID_RE);

/** How a run of the app ended: the reasons of the control channel, or `unclean` when nothing recorded an end. */
export const RESTORE_REASONS = ['stop', 'restart', 'upgrade', 'signal', 'unclean'] as const;
export const RestoreReasonSchema = z.enum(RESTORE_REASONS);
export type RestoreReason = z.infer<typeof RestoreReasonSchema>;

export const RESTORE_STATUSES = ['restorable', 'checking', 'blocked'] as const;
/** `previous`: carried from the last run. `ended`: kept after an abnormal end in this run. */
export const RESTORE_ORIGINS = ['previous', 'ended'] as const;

/** Why an entry cannot be resumed. An entry that a live terminal owns is never listed. */
export const RestoreBlockReasonSchema = ResumeReasonSchema.exclude(['live_in_terminal']);

export const RestoreLastRunSchema = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{12}$/),
  endedAt: IsoTimeSchema,
  reason: RestoreReasonSchema,
  forced: z.boolean(),
  /** Terminals that were open when the run ended. */
  terminals: CountSchema,
});
export type RestoreLastRunInfo = z.infer<typeof RestoreLastRunSchema>;

export const RestorableEntrySchema = z
  .strictObject({
    id: RestoreEntryIdSchema,
    sessionId: SessionIdSchema,
    /** The last segment of the path, for display only. */
    name: z.string().min(1).max(255),
    path: FolderPathSchema,
    folderKey: ProjectIdSchema.nullable(),
    startedAt: IsoTimeSchema,
    lastSeenAt: IsoTimeSchema,
    origin: z.enum(RESTORE_ORIGINS),
    status: z.enum(RESTORE_STATUSES),
    blocked: RestoreBlockReasonSchema.nullable(),
    forkAllowed: z.boolean(),
  })
  .refine((entry) => (entry.status === 'blocked') === (entry.blocked !== null), {
    error: 'blocked names the reason of a blocked entry only',
  });
export type RestorableEntry = z.infer<typeof RestorableEntrySchema>;

export const TerminalRestorableResponseSchema = z.strictObject({
  available: z.boolean(),
  policy: z.enum(TERMINAL_RESTORE_POLICIES),
  lastRun: RestoreLastRunSchema.nullable(),
  entries: z.array(RestorableEntrySchema).max(RESTORE_MAX_ENTRIES),
  /** The pause between two restores of one run (`terminal.restoreSpacingMs`). */
  spacingMs: z.number().int().min(0).max(5000),
  maxSessions: CountSchema,
  generatedAt: IsoTimeSchema,
});
export type TerminalRestorableResponse = z.infer<typeof TerminalRestorableResponseSchema>;
/** What the engine service and the server port answer: the server adds `generatedAt`. */
export type TerminalRestorable = Omit<TerminalRestorableResponse, 'generatedAt'>;

export const RestoreForgetBodySchema = z.strictObject({
  ids: z.array(RestoreEntryIdSchema).min(1).max(RESTORE_MAX_ENTRIES),
});
export type RestoreForgetBody = z.infer<typeof RestoreForgetBodySchema>;
export const RestoreForgetResponseSchema = z.strictObject({ forgotten: CountSchema });
export type RestoreForgetResponse = z.infer<typeof RestoreForgetResponseSchema>;
