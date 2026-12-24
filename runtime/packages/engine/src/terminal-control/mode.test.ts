import { describe, expect, it } from 'vitest';

import { FIXTURE_EPOCH_MS, FakeClock } from '@mcs/testkit';

import type { AuditEvent } from './audit.ts';
import { createGrantStore, type CreateGrantInput } from './grants.ts';
import { IDLE_OFF_MS, createControlMode } from './mode.ts';

// FIXTURE: invented data for tests
const INPUT: CreateGrantInput = {
  label: 'run',
  verbs: ['observe'],
  folders: [],
  named: ['docs-1'],
  ttlSeconds: 3600,
  budgets: { maxChildren: 0, maxLive: 0, maxPrompts: 0, promptsPerMinute: 1 },
  allowUnpromptedChildren: false,
};

/** An audit that records the events; `fail()` makes it report a failed append from then on, as the real one does. */
function fakeAudit() {
  const events: AuditEvent[] = [];
  const listeners: (() => void)[] = [];
  const state = { broken: false, gate: null as Promise<void> | null };
  return {
    state,
    events,
    said: (): string[] => events.map((event) => `${event.verb}:${event.outcome}`),
    record: async (event: AuditEvent): Promise<boolean> => {
      events.push(event);
      if (state.gate !== null) await state.gate;
      if (state.broken) for (const listener of listeners) listener();
      return !state.broken;
    },
    onFailure: (listener: () => void) => {
      listeners.push(listener);
      return () => undefined;
    },
  };
}

function setup() {
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  const audit = fakeAudit();
  const grants = createGrantStore({ clock, isOn: () => mode.state().mode === 'on' });
  const revoked: string[] = [];
  grants.onRevoked((_grant, reason) => revoked.push(reason));
  let changes = 0;
  const mode = createControlMode({ clock, audit, grants, onChange: () => (changes += 1) });
  return { clock, audit, grants, mode, revoked, changes: () => changes };
}

const disabled: unknown = expect.objectContaining({ code: 'control_disabled' });

describe('TC-CTL-31 the switch of agent control', () => {
  it('is off at every start and refuses grants until a person turns it on', async () => {
    const { mode, grants, audit, changes } = setup();
    expect(mode.state()).toEqual({ mode: 'off', pausedReason: null });
    expect(() => {
      mode.assertOn();
    }).toThrow(disabled);
    expect(() => grants.create(INPUT)).toThrow(disabled);
    await mode.setMode('on');
    expect(mode.state()).toEqual({ mode: 'on', pausedReason: null });
    expect(() => {
      mode.assertOn();
    }).not.toThrow();
    expect(audit.said()).toEqual(['mode:on']);
    expect(changes()).toBe(1);
  });

  it('revokes every grant when it goes off', async () => {
    const { mode, grants, revoked, audit } = setup();
    await mode.setMode('on');
    grants.create(INPUT);
    await mode.setMode('off');
    expect(mode.state().mode).toBe('off');
    expect(revoked).toEqual(['mode_off']);
    expect(grants.list()).toEqual([]);
    expect(audit.said()).toEqual(['mode:on', 'mode:off']);
    await mode.setMode('off');
    expect(audit.said()).toHaveLength(2);
  });

  it('pauses from on only, revokes every grant and restores nothing on resume', async () => {
    const { mode, grants, revoked, audit } = setup();
    mode.pause();
    expect(mode.state().mode).toBe('off');
    await mode.setMode('on');
    grants.create(INPUT);
    mode.pause();
    mode.pause();
    expect(mode.state()).toEqual({ mode: 'paused', pausedReason: 'human' });
    expect(revoked).toEqual(['paused']);
    expect(() => grants.create(INPUT)).toThrow(disabled);
    // Turning it on is not the way out of a pause.
    await mode.setMode('on');
    expect(mode.state().mode).toBe('paused');
    await mode.resume();
    expect(mode.state()).toEqual({ mode: 'on', pausedReason: null });
    expect(grants.list()).toEqual([]);
    expect(audit.said()).toEqual(['mode:on', 'pause:ok', 'resume:ok']);
  });

  it('clears a pause when it goes off, and resumes nothing from off', async () => {
    const { mode } = setup();
    await expect(mode.resume()).rejects.toThrow(disabled);
    await mode.setMode('on');
    await mode.resume();
    mode.pause();
    await mode.setMode('off');
    expect(mode.state()).toEqual({ mode: 'off', pausedReason: null });
    await expect(mode.resume()).rejects.toThrow(disabled);
  });

  it('pauses and says so when the audit cannot be written', async () => {
    const { mode, grants, audit, revoked } = setup();
    await mode.setMode('on');
    grants.create(INPUT);
    audit.state.broken = true;
    await audit.record({ verb: 'kill', outcome: 'ok' });
    expect(mode.state()).toEqual({ mode: 'paused', pausedReason: 'audit_failed' });
    expect(revoked).toEqual(['audit_failed']);
    await expect(mode.resume()).rejects.toThrow(disabled);
    expect(mode.state()).toEqual({ mode: 'paused', pausedReason: 'audit_failed' });
    audit.state.broken = false;
    await mode.resume();
    expect(mode.state().mode).toBe('on');
  });

  it('stays off when the line of turning it on cannot be written', async () => {
    const { mode, audit } = setup();
    audit.state.broken = true;
    await expect(mode.setMode('on')).rejects.toThrow(disabled);
    expect(mode.state()).toEqual({ mode: 'off', pausedReason: null });
  });

  it('lets a later off or pause win over a switch that is still being written', async () => {
    const { mode, audit } = setup();
    let open = (): void => undefined;
    const hold = (): void => {
      audit.state.gate = new Promise<void>((resolve) => (open = resolve));
    };
    hold();
    const turningOn = mode.setMode('on');
    void mode.setMode('off');
    open();
    await turningOn;
    expect(mode.state().mode).toBe('off');

    audit.state.gate = null;
    await mode.setMode('on');
    mode.pause();
    hold();
    const resuming = mode.resume();
    void mode.setMode('off');
    open();
    await resuming;
    expect(mode.state().mode).toBe('off');
  });
});

describe('TC-CTL-32 a switch that nobody uses goes off', () => {
  it('falls back to off 8 hours after it was turned on without a grant', async () => {
    const { clock, mode, audit, changes } = setup();
    expect(IDLE_OFF_MS).toBe(8 * 3_600_000);
    await mode.setMode('on');
    clock.advance(IDLE_OFF_MS - 1);
    expect(mode.state().mode).toBe('on');
    clock.advance(1);
    expect(mode.state().mode).toBe('off');
    expect(audit.said()).toEqual(['mode:on', 'mode:idle']);
    expect(changes()).toBe(2);
  });

  it('counts the 8 hours from the end of the last live grant, however late it looks', async () => {
    const { clock, mode, grants } = setup();
    await mode.setMode('on');
    clock.advance(IDLE_OFF_MS - 1000);
    grants.create(INPUT);
    // The grant lives for one hour; nobody looks until 7 hours after it ended.
    clock.advance(3_600_000 + IDLE_OFF_MS - 1);
    expect(mode.state().mode).toBe('on');
    clock.advance(1);
    mode.sweep();
    expect(mode.state().mode).toBe('off');
  });

  it('restarts the 8 hours on resume', async () => {
    const { clock, mode } = setup();
    await mode.setMode('on');
    mode.pause();
    clock.advance(IDLE_OFF_MS * 2);
    expect(mode.state().mode).toBe('paused');
    await mode.resume();
    clock.advance(IDLE_OFF_MS - 1);
    expect(mode.state().mode).toBe('on');
  });
});
