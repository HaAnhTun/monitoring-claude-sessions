// The refusals of the agent control plane in the engine (ADR 0116): one error class with a code of the API catalogue. The
// message holds the code and nothing else: never a prompt, a name, a folder or a bearer. `details` names what was wrong
// (`{ path, issue }`, both fixed words), never a value. One exception: a `spawn` whose first prompt stalled adds
// `{ path: 'session', issue: <name> }`, the session it started, for the caller that would not learn it otherwise.
import type { ErrorCode } from '@mcs/shared';

/** The codes of the catalogue that the plane can answer. `terminal_not_found` is the answer for a session out of scope too. */
export const CONTROL_REFUSAL_CODES = [
  'prompt_invalid',
  'grant_required',
  'control_disabled',
  'grant_scope',
  'grant_not_found',
  'session_busy',
  'session_blocked',
  'not_observable',
  'human_active',
  'session_replaced',
  'taken_over',
  'spawn_launch_unsafe',
  'control_budget',
  'prompt_unverified',
  'prompt_stalled',
  'interrupt_stalled',
  'terminal_not_found',
] as const satisfies readonly ErrorCode[];

export type ControlRefusalCode = (typeof CONTROL_REFUSAL_CODES)[number];

export interface ControlErrorDetail {
  readonly path: string;
  readonly issue: string;
}

export class ControlError extends Error {
  readonly code: ControlRefusalCode;
  readonly details: readonly ControlErrorDetail[] | undefined;

  constructor(code: ControlRefusalCode, details?: readonly ControlErrorDetail[]) {
    super(`Agent control refused the request (${code}).`);
    this.name = 'ControlError';
    this.code = code;
    this.details = details;
  }
}
