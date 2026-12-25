// CLI error codes and `McsError` (01 section 6.2, registry 7.2, C19). The name `ErrorCode` belongs to the HTTP codes of
// 03 (`api/errors.ts`); the CLI union is `CliErrorCode`.
import { z } from 'zod';

/**
 * Every code that can appear in `CliEnvelope.error.code`. `USAGE` exits 2, `TERMINALS_LIVE` exits 3 (the stop was refused
 * because terminals are open, 06 3), the `CTL_*` codes of agent control exit 20 to 29 (ADR 0116), all others exit 1.
 */
export const CLI_ERROR_CODES = [
  'USAGE',
  'CONFIG_INVALID',
  'CONFIG_SCHEMA_MISSING',
  'CONFIG_SCHEMA_UNSUPPORTED',
  'CONFIG_UNREADABLE',
  'REGEX_UNSUPPORTED',
  'SLUG_INVALID',
  'TASK_NOT_FOUND',
  'WORKSPACE_ESCAPE',
  'WORKSPACE_SYMLINK',
  'WORKSPACE_INVALID',
  'WORKSPACE_EXISTS_CONFIG_DIFFERS',
  'WORKSPACE_BUSY',
  'INSTANCE_NOT_INITIALIZED',
  'IDENTITY_MISMATCH',
  'INSTANCE_RUNNING',
  'INSTANCE_NOT_RUNNING',
  'START_FAILED',
  'START_TIMEOUT',
  'PORT_EXHAUSTED',
  'STOP_FAILED',
  'NOT_OUR_PROCESS',
  'DB_NEWER_THAN_RUNTIME',
  'DB_UPGRADE_REQUIRED',
  'DB_ERROR',
  'DOWNGRADE_REFUSED',
  'BACKUP_NOT_FOUND',
  'BACKUP_INVALID',
  'CONFIRMATION_REQUIRED',
  'ISOLATION_VIOLATION',
  'OUTPUT_EXISTS',
  'OUTPUT_PATH_FORBIDDEN',
  'NODE_TOO_OLD',
  'HOOKS_FAILED',
  'TERMINALS_LIVE',
  'UNSUPPORTED_PLATFORM',
  'NOT_FOUND',
  'API_ERROR',
  'INTERNAL',
  'LAYOUT_INVALID',
  'LAYOUT_NOT_FOUND',
  'PROPOSAL_NOT_FOUND',
  'PROPOSAL_STALE',
  'CTL_BLOCKED',
  'CTL_REPLACED',
  'CTL_NOT_OBSERVABLE',
  'CTL_BUSY',
  'CTL_DENIED',
  'CTL_SCOPE',
  'CTL_REJECTED',
  'CTL_STALLED',
] as const;

export type CliErrorCode = (typeof CLI_ERROR_CODES)[number];

export const CliErrorCodeSchema = z.enum(CLI_ERROR_CODES);

const KNOWN: ReadonlySet<unknown> = new Set(CLI_ERROR_CODES);

export function isCliErrorCode(value: unknown): value is CliErrorCode {
  return KNOWN.has(value);
}

/** The exit codes of agent control (ADR 0116). 21 and 22 are reserved and never assigned. */
export const CONTROL_EXIT_CODES = [20, 23, 24, 25, 26, 27, 28, 29] as const;
export type ControlExitCode = (typeof CONTROL_EXIT_CODES)[number];

const CONTROL_EXIT_CODE_OF = {
  CTL_BLOCKED: 20,
  CTL_REPLACED: 23,
  CTL_NOT_OBSERVABLE: 24,
  CTL_BUSY: 25,
  CTL_DENIED: 26,
  CTL_SCOPE: 27,
  CTL_REJECTED: 28,
  CTL_STALLED: 29,
} as const satisfies Partial<Record<CliErrorCode, ControlExitCode>>;

function isControlCode(code: CliErrorCode): code is keyof typeof CONTROL_EXIT_CODE_OF {
  return Object.hasOwn(CONTROL_EXIT_CODE_OF, code);
}

/**
 * Process exit code of a failed command: 2 for a usage error, 3 when a stop or restart was refused because terminals are
 * live, the code of its `CTL_*` error for agent control, 1 for every other code (01 6.2, 06 3).
 */
export function cliExitCode(code: CliErrorCode): 1 | 2 | 3 | ControlExitCode {
  if (isControlCode(code)) return CONTROL_EXIT_CODE_OF[code];
  if (code === 'USAGE') return 2;
  return code === 'TERMINALS_LIVE' ? 3 : 1;
}

export interface McsErrorOptions {
  readonly hint?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

/** The error every engine operation throws for an expected failure. Matches `CliError` (registry 1.8, note N7). */
export class McsError extends Error {
  readonly code: CliErrorCode;
  readonly hint?: string;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(code: CliErrorCode, message: string, options: McsErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'McsError';
    this.code = code;
    if (options.hint !== undefined) this.hint = options.hint;
    if (options.details !== undefined) this.details = options.details;
  }
}
