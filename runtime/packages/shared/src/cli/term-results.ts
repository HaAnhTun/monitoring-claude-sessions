// The `data` of the `term` commands for the `--json` envelope (ADR 0116), the exit codes of a wait and the CLI code of each
// refusal of the control API. No shape here has a field for the bearer of a grant: it is shown once, in the app window, and the
// command line never prints it.
import { z } from 'zod';

import {
  ControlAuditResponseSchema,
  ControlInterruptResponseSchema,
  ControlKillResponseSchema,
  ControlModeSchema,
  ControlNoteResponseSchema,
  ControlPromptResponseSchema,
  ControlResultResponseSchema,
  ControlSessionsResponseSchema,
  ControlSpawnResponseSchema,
  ControlWaitResponseSchema,
  ControlWhoamiResponseSchema,
  type ControlWaitOutcome,
} from '../api/control.ts';
import type { ErrorCode } from '../api/errors.ts';
import { CountSchema } from '../api/ids.ts';
import { TerminalNameSchema } from '../api/terminal-names.ts';
import type { CliErrorCode } from '../errors.ts';
import { WAIT_EXIT_CODES } from './watch.ts';

export const TermStatusDataSchema = z.strictObject({
  mode: ControlModeSchema,
  grants: CountSchema,
  /** What the grant of this shell may do, or `null` without one. */
  whoami: ControlWhoamiResponseSchema.nullable(),
});

export const TermListDataSchema = ControlSessionsResponseSchema;

export const TermWaitDataSchema = z.strictObject({ name: TerminalNameSchema, ...ControlWaitResponseSchema.shape });

export const TermNewDataSchema = z.strictObject({
  ...ControlSpawnResponseSchema.shape,
  /** With `--wait`. */
  wait: TermWaitDataSchema.nullable(),
});

export const TermPromptDataSchema = z.strictObject({
  name: TerminalNameSchema,
  ...ControlPromptResponseSchema.shape,
  wait: TermWaitDataSchema.nullable(),
});

export const TermResultDataSchema = z.strictObject({
  name: TerminalNameSchema,
  ...ControlResultResponseSchema.shape,
});

export const TermInterruptDataSchema = ControlInterruptResponseSchema;
export const TermKillDataSchema = ControlKillResponseSchema;
export const TermNoteDataSchema = ControlNoteResponseSchema;
/** The chain of every kept file of the audit, as `term audit` checks it (ADR 0118). */
export const AuditChainSchema = z.strictObject({
  checked: CountSchema,
  /** Lines that are unreadable or do not follow the line before them: a removed or changed line, or a cut write. */
  broken: CountSchema,
  /** The oldest of them. */
  first: z
    .strictObject({ file: z.string().regex(/^control(\.[1-9])?\.jsonl$/), line: z.number().int().min(1) })
    .nullable(),
});
export type AuditChain = z.infer<typeof AuditChainSchema>;

/** `chain` is null when the files could not be read. */
export const TermAuditDataSchema = ControlAuditResponseSchema.extend({ chain: AuditChainSchema.nullable() });
export const TermPauseDataSchema = z.strictObject({ mode: z.literal('paused') });

export type TermStatusData = z.infer<typeof TermStatusDataSchema>;
export type TermListData = z.infer<typeof TermListDataSchema>;
export type TermWaitData = z.infer<typeof TermWaitDataSchema>;
export type TermNewData = z.infer<typeof TermNewDataSchema>;
export type TermPromptData = z.infer<typeof TermPromptDataSchema>;
export type TermResultData = z.infer<typeof TermResultDataSchema>;
export type TermInterruptData = z.infer<typeof TermInterruptDataSchema>;
export type TermKillData = z.infer<typeof TermKillDataSchema>;
export type TermNoteData = z.infer<typeof TermNoteDataSchema>;
export type TermAuditData = z.infer<typeof TermAuditDataSchema>;
export type TermPauseData = z.infer<typeof TermPauseDataSchema>;

/** The `data` schema of every command, by its verb. */
export const TERM_DATA_SCHEMAS = {
  status: TermStatusDataSchema,
  ls: TermListDataSchema,
  new: TermNewDataSchema,
  prompt: TermPromptDataSchema,
  wait: TermWaitDataSchema,
  result: TermResultDataSchema,
  interrupt: TermInterruptDataSchema,
  kill: TermKillDataSchema,
  note: TermNoteDataSchema,
  audit: TermAuditDataSchema,
  pause: TermPauseDataSchema,
} as const;

/**
 * The exit code of each outcome of `term wait`. A timeout and an ended session mean what they mean for `wait`; 21 and 22 are
 * reserved and never assigned.
 */
export const TERM_WAIT_EXIT_CODES = {
  ready: 0,
  blocked: 20,
  timeout: WAIT_EXIT_CODES.timeout,
  ended: WAIT_EXIT_CODES.ended,
  replaced: 23,
} as const satisfies Readonly<Record<ControlWaitOutcome, number>>;

/** The CLI code of a refusal of the control API. A code that is not listed is an ordinary API failure (exit 1). */
export const TERM_API_ERROR_CLI_CODES = {
  session_blocked: 'CTL_BLOCKED',
  session_replaced: 'CTL_REPLACED',
  not_observable: 'CTL_NOT_OBSERVABLE',
  prompt_unverified: 'CTL_NOT_OBSERVABLE',
  session_busy: 'CTL_BUSY',
  human_active: 'CTL_BUSY',
  control_disabled: 'CTL_DENIED',
  grant_required: 'CTL_DENIED',
  taken_over: 'CTL_DENIED',
  control_budget: 'CTL_SCOPE',
  grant_scope: 'CTL_SCOPE',
  terminal_not_found: 'CTL_SCOPE',
  prompt_invalid: 'CTL_REJECTED',
  spawn_launch_unsafe: 'CTL_REJECTED',
  folder_invalid: 'CTL_REJECTED',
  validation_failed: 'CTL_REJECTED',
  prompt_stalled: 'CTL_STALLED',
  interrupt_stalled: 'CTL_STALLED',
} as const satisfies Partial<Record<ErrorCode, CliErrorCode>>;
