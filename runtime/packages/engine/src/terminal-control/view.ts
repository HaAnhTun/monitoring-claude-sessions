// What the page and the `control` frame of the event feed show of agent control: the mode, the grants without any secret,
// the sessions they control, the notes, and when a sign-in link was last made. It reads the stores; it changes nothing but
// what their own expiry changes.
import { toIsoTime, type Clock, type ControlView } from '@mcs/shared';

import type { ControlAudit } from './audit.ts';
import type { GrantStore } from './grants.ts';
import type { ControlModeMachine } from './mode.ts';
import type { NoteStore } from './notes.ts';

/** The most rows the contract takes of a list of sessions or notes. */
const MAX_LISTED = 64;

export function buildControlView(o: {
  readonly clock: Clock;
  readonly mode: Pick<ControlModeMachine, 'state'>;
  readonly grants: Pick<GrantStore, 'list' | 'controlled' | 'takenOver'>;
  readonly notes: Pick<NoteStore, 'list'>;
  readonly audit: Pick<ControlAudit, 'healthy' | 'accessCodes'>;
  /** New sessions would start without permission prompts, or with hooks off (ADR 0137). */
  readonly launchUnprompted: boolean;
}): ControlView {
  // The mode first: its fall-back to `off` revokes the grants that the lists below would show.
  const { mode, pausedReason } = o.mode.state();
  const codes = o.audit.accessCodes();
  return {
    mode,
    pausedReason,
    grants: o.grants.list(),
    controlled: o.grants.controlled().slice(0, MAX_LISTED),
    takenOver: o.grants.takenOver().slice(0, MAX_LISTED),
    notes: o.notes.list().slice(0, MAX_LISTED),
    launchUnprompted: o.launchUnprompted,
    auditHealthy: o.audit.healthy(),
    accessCodes: { lastAt: codes.lastAt === null ? null : toIsoTime(codes.lastAt), count: codes.count },
    generatedAt: toIsoTime(o.clock.now()),
  };
}
