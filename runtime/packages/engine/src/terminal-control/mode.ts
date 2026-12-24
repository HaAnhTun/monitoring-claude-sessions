// The switch of agent control (ADR 0118): `off` at every start, `on` by a person, `paused` by a person or by an audit that
// cannot be written. Nothing writes it to disk. Leaving `on` revokes every grant, and resuming restores none. `on` goes back
// to `off` after 8 hours without a live grant, so that a forgotten switch does not stay on. The switch that gives power
// (on, resume) waits for its audit line; the switch that takes power away does not wait.
import type { Clock, ControlMode, ControlPausedReason } from '@mcs/shared';

import type { ControlAudit } from './audit.ts';
import { ControlError } from './errors.ts';
import type { GrantStore } from './grants.ts';

export const IDLE_OFF_MS = 8 * 60 * 60 * 1000;

export interface ControlModeMachine {
  state(): { mode: ControlMode; pausedReason: ControlPausedReason | null };
  /**
   * The switch of a person. `on` leaves a pause alone (`resume` ends one) and throws `control_disabled` when the audit cannot
   * be written.
   */
  setMode(target: 'on' | 'off'): Promise<void>;
  /** Only from `on`; it can only take power away. */
  pause(reason?: ControlPausedReason): void;
  /** From `paused` to `on`, once the audit took the line. Throws `control_disabled` from `off` and on a failed audit. */
  resume(): Promise<void>;
  /** Throws `control_disabled` unless the switch is `on`. */
  assertOn(): void;
  /** Applies the fall-back of a switch that nobody uses; a timer calls it between requests. */
  sweep(): void;
}

export function createControlMode(o: {
  readonly clock: Clock;
  readonly audit: Pick<ControlAudit, 'record' | 'onFailure'>;
  readonly grants: Pick<GrantStore, 'revokeAll' | 'lastLiveAt'>;
  /** Called after every change of the mode or of the reason of a pause. */
  readonly onChange?: () => void;
}): ControlModeMachine {
  const { clock, audit, grants } = o;
  let mode: ControlMode = 'off';
  let pausedReason: ControlPausedReason | null = null;
  let onSince = 0;
  /** Counts the calls of the switch: a later call wins over one that still waits for its audit line. */
  let calls = 0;
  let switchingOn = 0;

  const enter = (next: ControlMode, reason: ControlPausedReason | null = null): void => {
    mode = next;
    pausedReason = reason;
    if (next === 'on') onSince = clock.now();
    o.onChange?.();
  };

  const applyIdle = (): void => {
    if (mode !== 'on') return;
    const used = Math.max(onSince, grants.lastLiveAt() ?? onSince);
    if (clock.now() - used < IDLE_OFF_MS) return;
    calls += 1;
    enter('off');
    grants.revokeAll('mode_off');
    void audit.record({ verb: 'mode', outcome: 'idle' });
  };

  const pause = (reason: ControlPausedReason = 'human'): void => {
    applyIdle();
    calls += 1;
    if (mode === 'paused') {
      if (reason === 'audit_failed' && pausedReason !== reason) enter('paused', reason);
      return;
    }
    const line = { verb: 'pause', outcome: reason === 'human' ? 'ok' : 'audit_failed' } as const;
    if (mode === 'off') {
      // A pause also stops a switch to `on` that is under way. (Not for a failed audit: its line would fail again.)
      if (switchingOn > 0 && reason === 'human') void audit.record(line);
      return;
    }
    enter('paused', reason);
    grants.revokeAll(reason === 'human' ? 'paused' : 'audit_failed');
    void audit.record(line);
  };

  // Fail closed: a line that cannot be written pauses control.
  audit.onFailure(() => {
    pause('audit_failed');
  });

  return {
    state() {
      applyIdle();
      return { mode, pausedReason };
    },
    async setMode(target) {
      applyIdle();
      calls += 1;
      const call = calls;
      if (target === 'off') {
        if (mode === 'off' && switchingOn === 0) return;
        enter('off');
        grants.revokeAll('mode_off');
        await audit.record({ verb: 'mode', outcome: 'off' });
        return;
      }
      if (mode !== 'off') return;
      switchingOn += 1;
      try {
        if (!(await audit.record({ verb: 'mode', outcome: 'on' }))) throw new ControlError('control_disabled');
        if (call === calls) enter('on');
      } finally {
        switchingOn -= 1;
      }
    },
    pause,
    async resume() {
      applyIdle();
      if (mode === 'on') return;
      if (mode === 'off') throw new ControlError('control_disabled');
      calls += 1;
      const call = calls;
      if (!(await audit.record({ verb: 'resume', outcome: 'ok' }))) throw new ControlError('control_disabled');
      if (call === calls) enter('on');
    },
    assertOn() {
      applyIdle();
      if (mode !== 'on') throw new ControlError('control_disabled');
    },
    sweep: applyIdle,
  };
}
