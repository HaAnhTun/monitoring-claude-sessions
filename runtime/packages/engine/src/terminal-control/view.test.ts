import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import { ControlViewSchema } from '@mcs/shared';
import { CANARY, FIXTURE_EPOCH_MS, FakeClock, scanFilesFor, useTempDirs } from '@mcs/testkit';

import { createControlAudit } from './audit.ts';
import { createGrantStore, type CreateGrantInput } from './grants.ts';
import { createControlMode } from './mode.ts';
import { createNoteStore } from './notes.ts';
import { buildControlView } from './view.ts';

// FIXTURE: invented data for tests
const INPUT: CreateGrantInput = {
  label: 'nightly run',
  verbs: ['observe', 'spawn', 'prompt', 'note'],
  folders: [{ key: 'work-shop', path: '/work/shop' }],
  named: ['docs-1'],
  ttlSeconds: 3600,
  budgets: { maxChildren: 6, maxLive: 6, maxPrompts: 9, promptsPerMinute: 9 },
  allowUnpromptedChildren: false,
};

const temp = useTempDirs();

function setup() {
  const dir = temp('control-view').path;
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  const audit = createControlAudit({ dir, clock });
  const grants = createGrantStore({ clock, isOn: () => mode.state().mode === 'on' });
  const mode = createControlMode({ clock, audit, grants });
  const notes = createNoteStore({ clock });
  const view = (launchUnprompted = false) => buildControlView({ clock, mode, grants, notes, audit, launchUnprompted });
  return { dir, clock, audit, grants, mode, notes, view };
}

describe('TC-CTL-38 the view of agent control', () => {
  it('shows an instance that has just started', () => {
    const { clock, view } = setup();
    expect(view(true)).toEqual({
      mode: 'off',
      pausedReason: null,
      grants: [],
      controlled: [],
      takenOver: [],
      notes: [],
      launchUnprompted: true,
      auditHealthy: true,
      accessCodes: { lastAt: null, count: 0 },
      generatedAt: new Date(clock.now()).toISOString(),
    });
  });

  it('shows grants, controlled sessions, notes and sign-in links as the contract says them', async () => {
    const { clock, audit, grants, mode, notes, view } = setup();
    await mode.setMode('on');
    const { grant } = grants.create(INPUT);
    grants.reserveSpawn(grant.id, { liveTerminals: 0, maxSessions: 16 }).commit('shop-1');
    notes.set({ name: 'shop-1', text: 'building', grantId: grant.id, grantExpiresAt: clock.now() + 3_600_000 });
    await audit.accessCodeMinted();
    grants.takeOver('docs-1');
    const built = view();
    expect(ControlViewSchema.parse(built)).toEqual(built);
    expect(built.grants.map((row) => row.id)).toEqual([grant.id]);
    expect(built.controlled.map((row) => [row.name, row.role])).toEqual([['shop-1', 'child']]);
    expect(built.takenOver).toEqual(['docs-1']);
    expect(built.notes.map((note) => note.text)).toEqual(['building']);
    expect(built.accessCodes).toEqual({ lastAt: new Date(clock.now()).toISOString(), count: 1 });
  });

  it('drops an expired grant and never lists more sessions than the contract takes', async () => {
    const { clock, grants, mode, view } = setup();
    await mode.setMode('on');
    const names = (prefix: string): string[] => Array.from({ length: 16 }, (_, index) => `${prefix}-${String(index)}`);
    for (let index = 0; index < 8; index += 1) grants.create({ ...INPUT, named: names(`g${String(index)}`) });
    const full = view();
    expect(full.controlled).toHaveLength(64);
    ControlViewSchema.parse(full);
    clock.advance(3_600_000);
    expect(view().grants).toEqual([]);
  });
});

describe('TC-CTL-39 no output of the plane holds a prompt or a bearer', () => {
  it('finds neither in the audit, the view, the state of the objects or an error', async () => {
    const { dir, clock, audit, grants, mode, notes, view } = setup();
    await mode.setMode('on');
    const { grant, bearer } = grants.create(INPUT);
    const secrets = [CANARY.prompt, bearer, bearer.slice(5)];
    grants.verify(`Bearer ${bearer}`);
    grants.verify(`Bearer cawg_${CANARY.key}`);
    const prompt = `${CANARY.prompt} do the thing`;
    const bytes = Buffer.byteLength(prompt);
    grants.reservePrompt(grant.id, 'docs-1', bytes).commit();
    const fp = audit.fingerprint(prompt);
    await audit.record({ verb: 'prompt', outcome: 'ok', grant, session: 'docs-1', bytes, fp });
    await audit.record({ verb: 'auth', outcome: 'grant_required' });
    notes.set({ name: 'docs-1', text: 'building', grantId: grant.id, grantExpiresAt: clock.now() + 1000 });
    let refused: unknown;
    try {
      grants.authorize(grant.id, 'prompt', CANARY.prompt);
    } catch (error) {
      refused = error;
    }
    await audit.flush();
    const tail = await audit.tail(200);
    expect(tail.lines.find((line) => line.verb === 'prompt')).toMatchObject({ bytes, fp });
    const shown = [
      JSON.stringify(view()),
      JSON.stringify(tail),
      inspect([audit, grants, mode, notes], { depth: 10, showHidden: true }),
      inspect(refused, { depth: 5 }),
    ].join('\n');
    for (const secret of secrets) expect(shown).not.toContain(secret);
    expect(scanFilesFor([dir], secrets)).toEqual([]);
  });
});
