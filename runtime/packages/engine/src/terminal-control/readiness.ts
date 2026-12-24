// Whether a session can take a prompt, as a pure decision table (design 5.9, ADR 0116). It keeps no table of lifecycle rules:
// what a monitored session asks of the person is `attentionOf`, and a terminal that has no monitor row yet is
// `attentionOfLink` (ADR 0107). On top of that posture it asks for what typing needs: the registry of the process says `idle`
// (a CR at a dialog answers it, spike B), a settle time, and the verified prompt profile. `ready` means "the monitor saw the
// turn end, or the registry says idle, and the session is at its prompt"; it never says that anything was completed. No screen
// is read.
import {
  attentionOf,
  attentionOfLink,
  type AttentionClass,
  type ControlReadiness,
  type ControlReadinessReason,
  type ControlStateBrief,
  type StateAssessment,
  type TerminalLink,
} from '@mcs/shared';

import type { PromptProfile } from './prompt-profile.ts';

/** The registry can say `busy` this long after the monitor saw the turn end; after it the two sources disagree. */
export const REGISTRY_LAG_MS = 2000;

/** What a `ready` rests on: the monitor saw the turn end or the session start, or only the registry says so. */
export type ReadyVia = 'turn_ended' | 'session_start' | 'registry_only';

export type Readiness =
  | { readonly readiness: 'ready'; readonly reason: null; readonly via: ReadyVia }
  | {
      readonly readiness: Exclude<ControlReadiness, 'ready'>;
      readonly reason: ControlReadinessReason | null;
      readonly via: null;
    };

export interface ReadinessInput {
  /** The terminal is live. */
  readonly live: boolean;
  readonly link: TerminalLink | null;
  /** The assessment of the monitor's row of the linked session; null when there is no row. */
  readonly monitor: StateAssessment | null;
  /** The time of the newest record or hook event of that row; null when there is no row. */
  readonly lastActivityAt: string | null;
  readonly nowMs: number;
  readonly profile: Pick<PromptProfile, 'readySettleMs' | 'readyFromRegistryOnly'>;
}

const not = (
  readiness: Exclude<ControlReadiness, 'ready'>,
  reason: ControlReadinessReason | null = null,
): Readiness => ({ readiness, reason, via: null });

const epoch = (iso: string | null): number | null => {
  const ms = iso === null ? Number.NaN : Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
};

/** A turn is over for the monitor: it ended (well, interrupted or in an error) and the session is at its prompt. */
const turnOver = (cls: AttentionClass): boolean =>
  cls.reason === 'turn_done' || cls.reason === 'interrupted' || cls.reason === 'turn_failed';

function blockedBy(link: TerminalLink, cls: AttentionClass, monitor: StateAssessment | null): ControlReadinessReason {
  const waitReason = monitor?.waitReason;
  if (link.waitingFor?.includes('permission') === true || cls.reason === 'permission') return 'permission';
  if (waitReason === 'permission' || waitReason === 'elicitation' || waitReason === 'agent_input') return waitReason;
  return 'dialog';
}

/**
 * `ready` counts only after the settle time since the later of the link and the monitor state. The `since` of S-8b is not the
 * age of that state: it is the time the registry was last observed, which every repeat renews, so a session that rests would
 * settle again once a minute. The last record counts for that rule (a deviation from design 5.9, "monitor since").
 */
function settled(
  via: ReadyVia,
  link: TerminalLink,
  monitor: StateAssessment | null,
  { nowMs, profile, lastActivityAt }: ReadinessInput,
): Readiness {
  const monitorSince = monitor?.rule === 'S-8b' ? lastActivityAt : (monitor?.since ?? null);
  const stamps = [epoch(link.since), epoch(monitorSince)].filter((stamp) => stamp !== null);
  if (stamps.length === 0) return not('not_observable', 'no_evidence');
  if (nowMs - Math.max(...stamps) < profile.readySettleMs) return not('busy', 'settling');
  return { readiness: 'ready', reason: null, via };
}

/** The first row that matches decides. */
export function decideReadiness(input: ReadinessInput): Readiness {
  const { link, monitor } = input;
  if (!input.live) return not('ended');
  if (link?.status !== 'linked') return not('not_observable', 'not_linked');
  const cls = monitor === null ? attentionOfLink(link) : attentionOf(monitor);
  if (link.registryStatus === 'waiting' || cls.posture === 'needs_you') {
    return not('blocked', blockedBy(link, cls, monitor));
  }
  if (cls.posture === 'ended' || monitor?.state === 'completed' || monitor?.state === 'failed') return not('ended');
  if (cls.posture === 'working' || link.registryStatus === 'busy') {
    if (link.registryStatus !== 'busy' || monitor === null || !turnOver(cls)) return not('busy');
    const since = epoch(monitor.since);
    return since !== null && input.nowMs - since < REGISTRY_LAG_MS
      ? not('busy', 'settling')
      : not('not_observable', 'sources_disagree');
  }
  if (link.registryStatus === null) return not('not_observable', 'no_registry');
  if (monitor !== null && (cls.posture === 'ready' || cls.reason === 'turn_failed')) {
    return settled(cls.reason === 'first_prompt' ? 'session_start' : 'turn_ended', link, monitor, input);
  }
  // A fresh child: no transcript, so no monitor row. Only the registry can say that it waits for its first prompt.
  if (monitor === null && cls.reason === 'first_prompt' && input.profile.readyFromRegistryOnly) {
    return settled('registry_only', link, null, input);
  }
  return not('not_observable', monitor?.state === 'stale' ? 'stale' : 'no_evidence');
}

/** The verdict with the evidence class of the monitor row, as the API says it. */
export function briefOf(verdict: Readiness, monitor: StateAssessment | null): ControlStateBrief {
  return {
    readiness: verdict.readiness,
    reason: verdict.reason,
    lifecycle: monitor?.state ?? null,
    rule: monitor?.rule ?? null,
    basis: monitor?.basis ?? null,
    confidence: monitor?.confidence ?? null,
  };
}
