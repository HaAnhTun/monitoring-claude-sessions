// The one sequence that types a prompt for a program (ADR 0117): encode, look, take the input lease, paste, wait, look again,
// CR, then watch for the turn to start. Rules that hold at every step:
//   - nothing is typed unless the registry says `idle`, and no CR follows when it stops saying so (a blind CR at a startup or
//     permission dialog answers it, spike B);
//   - nothing is typed while a person typed less than 8 seconds ago, and their keys wait while the sequence runs;
//   - a second prompt for the same terminal waits for no one: it is refused until the first one is settled.
import type { Clock } from '@mcs/shared';

import type { ControlWriter, TerminalSession } from '../terminal/types.ts';
import { ControlError, type ControlRefusalCode } from './errors.ts';
import { encodePrompt } from './prompt-encoder.ts';
import type { PromptProfile } from './prompt-profile.ts';
import { STALL_POLL_MS, STALL_TIMEOUT_MS, humanIsActive } from './timing.ts';

export type SubmitTarget = Pick<TerminalSession, 'pasteMode' | 'lastHumanInputAt' | 'beginControlWrite'>;

export interface SubmitRequest {
  readonly target: SubmitTarget;
  readonly text: string;
  readonly profile: PromptProfile;
  /** The clock of the session stamps. */
  readonly clock: Clock;
  /** The status word of the session's registry entry, as fresh as the caller can read it; null when there is none. */
  readonly registryStatus: () => string | null | Promise<string | null>;
  /** True once the monitor saw the turn of this prompt start; it catches a turn that is over before the next look. */
  readonly turnStarted: () => boolean;
}

export interface SubmittedPrompt {
  /** The text with LF line breaks, for the fingerprint of the audit; never for a log. */
  readonly text: string;
  /** Its size in UTF-8 bytes. */
  readonly bytes: number;
  readonly lineCount: number;
  readonly mode: 'paste' | 'typed';
}

/** Terminals with a sequence under way, from the first look to the start of the turn. */
const inFlight = new WeakSet<SubmitTarget>();

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Why a session whose registry does not say `idle` takes no text. */
function notIdle(status: string | null): ControlRefusalCode {
  if (status === 'busy') return 'session_busy';
  return status === 'waiting' ? 'session_blocked' : 'not_observable';
}

const stalled = (issue: 'not_idle_before_submit' | 'lease_lost' | 'no_turn'): ControlError =>
  new ControlError('prompt_stalled', [{ path: 'text', issue }]);

/** The paste is the first write: when the lease ran out before it, nothing was typed and the answer must not say otherwise. */
function paste(lease: ControlWriter, bytes: Buffer): void {
  if (!lease.write(bytes)) throw new ControlError('session_busy');
}

/** A write after the paste: the text already stands in the input box. */
function send(lease: ControlWriter, key: string): void {
  if (!lease.write(key)) throw stalled('lease_lost');
}

/**
 * Types and submits one prompt, or throws: a `ControlError` that says why, or the `TerminalError` of the session (it ended,
 * or the text is larger than `terminal.maxInputBytes`). `prompt_stalled` means the text reached the terminal and may still
 * stand in its input box; every other refusal of the plane means that nothing was typed.
 */
export async function submitPrompt(request: SubmitRequest): Promise<SubmittedPrompt> {
  const { target, profile, clock, turnStarted } = request;
  // A probe that fails says nothing, and nothing is not `idle`.
  const registryStatus = async (): Promise<string | null> => {
    try {
      return await request.registryStatus();
    } catch {
      return null;
    }
  };
  if (profile.verifiedAt === null) throw new ControlError('prompt_unverified');
  const encoded = encodePrompt(request.text, { pasteMode: target.pasteMode(), profile });
  if (!encoded.ok) throw new ControlError('prompt_invalid', [{ path: 'text', issue: encoded.issue }]);
  if (inFlight.has(target)) throw new ControlError('session_busy');
  inFlight.add(target);
  try {
    // No await between this look and the lease: from here the person's keys wait.
    if (humanIsActive(target.lastHumanInputAt(), clock.now())) throw new ControlError('human_active');
    const lease = target.beginControlWrite();
    if (lease === null) throw new ControlError('session_busy');
    try {
      const before = await registryStatus();
      if (before !== 'idle') throw new ControlError(notIdle(before));
      paste(lease, encoded.bytes);
      await pause(profile.submitDelayMs);
      if ((await registryStatus()) !== 'idle') throw stalled('not_idle_before_submit');
      if (profile.extraBoundaryKey !== null) send(lease, profile.extraBoundaryKey);
      send(lease, '\r');
    } finally {
      lease.end();
    }
    for (let waited = 0; ; waited += STALL_POLL_MS) {
      const status = await registryStatus();
      if (status === 'busy' || status === 'waiting' || turnStarted()) break;
      if (waited >= STALL_TIMEOUT_MS) throw stalled('no_turn');
      await pause(STALL_POLL_MS);
    }
  } finally {
    inFlight.delete(target);
  }
  return {
    text: encoded.text,
    bytes: Buffer.byteLength(encoded.text, 'utf8'),
    lineCount: encoded.lineCount,
    mode: encoded.mode,
  };
}
