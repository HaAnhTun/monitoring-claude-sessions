// The readiness table, row by row (design 5.9). The one property that protects a person: nothing is ever `ready` unless the
// registry of the process says `idle` (a CR at a dialog answers it, spike B).
import { ATTENTION_RULES, LIFECYCLE_STATES, type StateAssessment, type TerminalLink } from '@mcs/shared';
import { FIXTURE_EPOCH_MS } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { VERIFIED_PROMPT_PROFILE, type PromptProfile } from './prompt-profile.ts';
import { REGISTRY_LAG_MS, briefOf, decideReadiness, type Readiness, type ReadinessInput } from './readiness.ts';
import { fakeAssessment } from './testing.ts';

const NOW = FIXTURE_EPOCH_MS + 60_000;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

function link(over: Partial<TerminalLink> = {}): TerminalLink {
  return {
    status: 'linked',
    sessionId: '11111111-1111-4111-8111-111111111111',
    previousSessionIds: [],
    basis: 'registry-pid',
    confidence: 'high',
    since: ago(30_000),
    claudePid: 42,
    transcript: 'tracked',
    registryStatus: 'idle',
    waitingFor: null,
    reason: null,
    shared: false,
    ...over,
  };
}

const row = (rule: string, state: StateAssessment['state'], over: Partial<StateAssessment> = {}): StateAssessment =>
  fakeAssessment({ rule, state, since: ago(10_000), ...over });

const turnDone = row('S-8b', 'waiting_input', { waitReason: 'user' });

function decide(over: Partial<ReadinessInput> = {}): Readiness {
  return decideReadiness({
    live: true,
    link: link(),
    monitor: turnDone,
    lastActivityAt: ago(10_000),
    nowMs: NOW,
    profile: VERIFIED_PROMPT_PROFILE,
    ...over,
  });
}

/** A fresh child: the process is in the registry, no transcript and so no monitor row. */
const fresh = (over: Partial<TerminalLink> = {}): Partial<ReadinessInput> => ({
  link: link({ transcript: 'none', ...over }),
  monitor: null,
});

describe('TC-CTL-40 the readiness table', () => {
  it('row 1: a terminal that is not live is ended', () => {
    expect(decide({ live: false })).toEqual({ readiness: 'ended', reason: null, via: null });
  });

  it('row 2: a link that is not linked is not observable, the trust dialog (pending) among them', () => {
    for (const status of ['pending', 'ambiguous'] as const) {
      expect(decide({ link: link({ status }) })).toEqual({
        readiness: 'not_observable',
        reason: 'not_linked',
        via: null,
      });
    }
    expect(decide({ link: null }).reason).toBe('not_linked');
  });

  it('row 3: a registry that waits or a monitor that needs a person blocks', () => {
    expect(decide({ link: link({ registryStatus: 'waiting', waitingFor: 'permission prompt' }) })).toEqual({
      readiness: 'blocked',
      reason: 'permission',
      via: null,
    });
    expect(decide({ link: link({ registryStatus: 'waiting', waitingFor: 'dialog open' }) }).reason).toBe('dialog');
    const elicits = row('S-6b', 'waiting_input', { waitReason: 'elicitation' });
    expect(decide({ monitor: elicits }).reason).toBe('elicitation');
    const agent = row('S-6b', 'waiting_input', { waitReason: 'agent_input' });
    expect(decide({ monitor: agent }).reason).toBe('agent_input');
    const asks = row('S-6a', 'waiting_input', { waitReason: 'permission' });
    expect(decide({ monitor: asks })).toEqual({ readiness: 'blocked', reason: 'permission', via: null });
    const question = row('S-6b', 'waiting_input', { waitReason: 'user' });
    expect(decide({ monitor: question })).toEqual({ readiness: 'blocked', reason: 'dialog', via: null });
  });

  it('row 4: a session that the monitor says is over is ended, also while the terminal is live', () => {
    for (const monitor of [row('S-3b', 'completed'), row('S-4b', 'failed'), row('S-1', 'completed')]) {
      expect(decide({ monitor }), monitor.rule).toEqual({ readiness: 'ended', reason: null, via: null });
    }
  });

  it('row 5: a running turn is busy', () => {
    expect(decide({ monitor: row('S-7e', 'working'), link: link({ registryStatus: 'busy' }) })).toEqual({
      readiness: 'busy',
      reason: null,
      via: null,
    });
    expect(decide({ ...fresh({ registryStatus: 'busy' }) }).readiness).toBe('busy');
  });

  it('row 6: an idle registry and a turn that ended is ready, and so is a turn that ended in an error', () => {
    expect(decide()).toEqual({ readiness: 'ready', reason: null, via: 'turn_ended' });
    for (const turnOutcome of ['ok', 'interrupted', 'error'] as const) {
      const monitor = row('S-8e', 'turn_ended', { turnOutcome });
      expect(decide({ monitor }), turnOutcome).toEqual({ readiness: 'ready', reason: null, via: 'turn_ended' });
    }
    expect(decide({ monitor: row('S-8c', 'waiting_input', { waitReason: 'idle_prompt' }) }).readiness).toBe('ready');
    expect(decide({ monitor: row('S-8f', 'waiting_input', { waitReason: 'user' }) })).toEqual({
      readiness: 'ready',
      reason: null,
      via: 'session_start',
    });
  });

  it('row 8: without a registry word nothing is observable (also the word `shell`, which is read as none)', () => {
    expect(decide({ link: link({ registryStatus: null }) })).toEqual({
      readiness: 'not_observable',
      reason: 'no_registry',
      via: null,
    });
    expect(decide({ ...fresh({ registryStatus: null }) }).reason).toBe('no_registry');
  });

  it('row 9: unknown and stale are never ready', () => {
    expect(decide({ monitor: row('S-10', 'unknown') })).toEqual({
      readiness: 'not_observable',
      reason: 'no_evidence',
      via: null,
    });
    expect(decide({ monitor: row('S-8d', 'stale', { staleKind: 'abandoned' }) }).reason).toBe('stale');
    // the monitor has a row but the link says the transcript is tracked and the query gave nothing
    expect(decide({ monitor: null }).reason).toBe('no_evidence');
  });

  it('is never ready unless the registry says idle, whatever rule, state, transcript and word', () => {
    const rules = [...Object.keys(ATTENTION_RULES), 'S-99'];
    for (const registryStatus of [null, 'busy', 'waiting'] as const) {
      for (const transcript of ['none', 'tracked'] as const) {
        const links = link({ registryStatus, transcript });
        expect(decide({ link: links, monitor: null }).readiness).not.toBe('ready');
        for (const rule of rules) {
          for (const state of LIFECYCLE_STATES) {
            for (const turnOutcome of [null, 'ok', 'error', 'interrupted'] as const) {
              const monitor = row(rule, state, { turnOutcome });
              const verdict = decide({ link: links, monitor });
              expect(verdict.readiness, `${rule} ${state} ${String(registryStatus)}`).not.toBe('ready');
            }
          }
        }
      }
    }
  });
});

describe('TC-CTL-41 the fresh child (the link only)', () => {
  it('row 7: a linked process with no transcript and an idle registry is ready', () => {
    expect(decide(fresh())).toEqual({ readiness: 'ready', reason: null, via: 'registry_only' });
  });

  it('is not ready when the profile does not allow the registry alone', () => {
    const profile: PromptProfile = { ...VERIFIED_PROMPT_PROFILE, readyFromRegistryOnly: false };
    expect(decide({ ...fresh(), profile })).toEqual({
      readiness: 'not_observable',
      reason: 'no_evidence',
      via: null,
    });
  });

  it('is not ready before the settle time of the link, and is ready from it on', () => {
    const settle = VERIFIED_PROMPT_PROFILE.readySettleMs;
    expect(decide(fresh({ since: ago(settle - 1) }))).toEqual({ readiness: 'busy', reason: 'settling', via: null });
    expect(decide(fresh({ since: ago(settle) })).readiness).toBe('ready');
  });
});

describe('TC-CTL-42 the sources disagree', () => {
  it('registry idle while the monitor still sees a running turn: busy', () => {
    expect(decide({ monitor: row('S-7e', 'working') })).toEqual({ readiness: 'busy', reason: null, via: null });
  });

  it('registry busy just after a turn ended: busy while the registry may lag, then not observable', () => {
    const busy = link({ registryStatus: 'busy' });
    for (const rule of [
      row('S-8e', 'turn_ended', { turnOutcome: 'ok', since: ago(REGISTRY_LAG_MS - 1) }),
      row('S-8e', 'turn_ended', { turnOutcome: 'error', since: ago(REGISTRY_LAG_MS - 1) }),
      row('S-8b', 'waiting_input', { since: ago(0) }),
    ]) {
      expect(decide({ link: busy, monitor: rule })).toEqual({ readiness: 'busy', reason: 'settling', via: null });
    }
    for (const since of [ago(REGISTRY_LAG_MS), null]) {
      const monitor = row('S-8e', 'turn_ended', { turnOutcome: 'ok', since });
      expect(decide({ link: busy, monitor })).toEqual({
        readiness: 'not_observable',
        reason: 'sources_disagree',
        via: null,
      });
    }
  });

  it('registry waiting while the monitor says the turn ended: blocked', () => {
    expect(decide({ link: link({ registryStatus: 'waiting' }) }).readiness).toBe('blocked');
  });
});

describe('TC-CTL-43 the settle time', () => {
  it('counts from the later of the link and the monitor state', () => {
    const settling = { readiness: 'busy', reason: 'settling', via: null };
    const turnEnded = (since: string | null): StateAssessment =>
      row('S-8e', 'turn_ended', { turnOutcome: 'ok', since });
    expect(decide({ monitor: turnEnded(ago(10)) })).toEqual(settling);
    expect(decide({ link: link({ since: ago(10) }) })).toEqual(settling);
    expect(decide({ monitor: turnEnded(null) }).readiness).toBe('ready');
  });

  it('does not count the `since` of S-8b, a registry stamp that every repeat renews: the last record counts', () => {
    const observed = row('S-8b', 'waiting_input', { waitReason: 'user', since: ago(10) });
    expect(decide({ monitor: observed, lastActivityAt: ago(60_000) })).toEqual({
      readiness: 'ready',
      reason: null,
      via: 'turn_ended',
    });
    expect(decide({ monitor: observed, lastActivityAt: ago(10) })).toEqual({
      readiness: 'busy',
      reason: 'settling',
      via: null,
    });
  });

  it('is not observable when neither says since when', () => {
    const verdict = decide({ link: link({ since: null }), lastActivityAt: null });
    expect(verdict).toEqual({ readiness: 'not_observable', reason: 'no_evidence', via: null });
  });
});

describe('TC-CTL-44 the brief of a verdict', () => {
  it('carries the rule and the evidence class of the monitor, and nothing without a row', () => {
    expect(briefOf(decide(), turnDone)).toEqual({
      readiness: 'ready',
      reason: null,
      lifecycle: 'waiting_input',
      rule: 'S-8b',
      basis: 'observed',
      confidence: 'high',
    });
    expect(briefOf(decide(fresh()), null)).toEqual({
      readiness: 'ready',
      reason: null,
      lifecycle: null,
      rule: null,
      basis: null,
      confidence: null,
    });
  });
});
