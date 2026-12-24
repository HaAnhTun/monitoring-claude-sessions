import { describe, expect, it } from 'vitest';

import { iso, makeControlled, makeControlView, makeGrant } from '../test/fixtures/index.ts';
import { chipOf, controlledBy, delegatedNames, grantRows, noteOf } from './control-view.ts';

describe('the view model of agent control', () => {
  it('TC-UI-70 names the state of the chip, with the grants counted only while the switch is on', () => {
    const grants = [makeGrant(1), makeGrant(2)];
    expect(chipOf(makeControlView())).toEqual({ key: 'control.chip.off' });
    expect(chipOf(makeControlView({ mode: 'on' }))).toEqual({ key: 'control.chip.on' });
    expect(chipOf(makeControlView({ mode: 'on', grants }))).toEqual({
      key: 'control.chip.onGrants',
      args: { count: 2 },
    });
    expect(chipOf(makeControlView({ mode: 'paused', pausedReason: 'human' }))).toEqual({ key: 'control.chip.paused' });
  });

  it('TC-UI-70 makes one row per grant: who holds it, what was used of which budget, and when it ends', () => {
    const view = makeControlView({
      mode: 'on',
      grants: [makeGrant(1), makeGrant(2, { kind: 'script', lastUsedAt: null, verbs: ['kill'] })],
    });
    expect(grantRows(view)).toEqual([
      {
        id: makeGrant(1).id,
        label: 'fixture-grant-1',
        holder: null,
        verbs: ['observe', 'prompt'],
        prompts: { used: 3, max: 50 },
        sessions: { used: 1, max: 3 },
        expiresAt: iso(3600),
        lastUsedAt: iso(-30),
      },
      expect.objectContaining({ id: makeGrant(2).id, verbs: ['kill'], lastUsedAt: null }),
    ]);
  });

  it('TC-UI-70 tells which grant controls a session, which sessions are delegated and what note one carries', () => {
    const grant = makeGrant(1);
    const view = makeControlView({
      mode: 'on',
      grants: [grant],
      controlled: [
        makeControlled({ name: 'a-1', role: 'child' }),
        makeControlled({ name: 'b-1', role: 'named' }),
        makeControlled({ name: 'c-1', grantId: 'g_ffffffffffff' }),
      ],
      notes: [{ name: 'a-1', text: 'running the tests', expiresAt: iso(60) }],
    });
    expect(controlledBy(view, 'a-1')).toEqual({ grant, session: view.controlled[0] });
    // a row whose grant is not listed any more controls nothing
    expect(controlledBy(view, 'c-1')).toBeNull();
    expect(controlledBy(view, 'nobody')).toBeNull();
    expect([...delegatedNames(view)]).toEqual(['a-1']);
    expect(noteOf(view, 'a-1')).toBe('running the tests');
    expect(noteOf(view, 'b-1')).toBeNull();
  });
});
