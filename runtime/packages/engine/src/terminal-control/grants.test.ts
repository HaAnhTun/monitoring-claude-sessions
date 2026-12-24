import { createHash } from 'node:crypto';
import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import { CONTROL_BEARER_RE, CONTROL_LIMITS, ControlledSessionSchema, GrantViewSchema } from '@mcs/shared';
import { FIXTURE_EPOCH_MS, FakeClock } from '@mcs/testkit';

import { createGrantStore, type CreateGrantInput, type GrantRevokeReason } from './grants.ts';

// FIXTURE: invented data for tests
const INPUT: CreateGrantInput = {
  label: 'nightly run',
  verbs: ['observe', 'spawn', 'prompt', 'interrupt', 'kill', 'note'],
  folders: [{ key: 'work-shop', path: '/work/shop' }],
  named: ['docs-1'],
  ttlSeconds: 3600,
  budgets: { maxChildren: 3, maxLive: 2, maxPrompts: 4, promptsPerMinute: 2 },
  allowUnpromptedChildren: false,
};
const HOUR = 3_600_000;
const ROOM = { liveTerminals: 0, maxSessions: 16 };

function setup() {
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  const control = { on: true };
  const store = createGrantStore({ clock, isOn: () => control.on });
  const revoked: { id: string; reason: GrantRevokeReason }[] = [];
  store.onRevoked((grant, reason) => revoked.push({ id: grant.id, reason }));
  return { clock, control, store, revoked };
}

const header = (bearer: string): string => `Bearer ${bearer}`;

const budget = (issue: string): unknown =>
  expect.objectContaining({ code: 'control_budget', details: [{ path: 'budget', issue }] });
const refusal = (code: string): unknown => expect.objectContaining({ code });

describe('TC-CTL-25 a script grant and its bearer', () => {
  it('creates a grant whose view is the contract and holds no secret', () => {
    const { clock, store } = setup();
    const { grant, bearer } = store.create(INPUT);
    expect(bearer).toMatch(CONTROL_BEARER_RE);
    expect(GrantViewSchema.parse(grant)).toEqual(grant);
    expect(grant).toMatchObject({ kind: 'script', subject: null, idleExpiresAt: null, lastUsedAt: null });
    expect(grant.expiresAt).toBe(new Date(clock.now() + HOUR).toISOString());
    expect(JSON.stringify(grant)).not.toContain(bearer.slice(5));
  });

  it('keeps only a hash of the bearer: nothing it holds or prints shows the secret', () => {
    const { store } = setup();
    const { bearer } = store.create(INPUT);
    const shown = `${inspect(store, { depth: 10, showHidden: true })}${JSON.stringify(store.list())}`;
    expect(shown).not.toContain(bearer);
    expect(shown).not.toContain(createHash('sha256').update(bearer).digest('hex'));
  });

  it('verifies the bearer of a grant and counts the use', () => {
    const { store } = setup();
    const { grant, bearer } = store.create(INPUT);
    expect(store.verify(header(bearer))).toEqual({
      ok: true,
      principal: { grantId: grant.id, kind: 'script', label: 'nightly run', subject: null },
    });
    expect(store.view(grant.id).used.uses).toBe(1);
    expect(store.view(grant.id).lastUsedAt).not.toBeNull();
  });

  it('refuses a missing, malformed, unknown or oversized header', () => {
    const { store } = setup();
    const { bearer } = store.create(INPUT);
    const wrong = `${bearer.slice(0, -1)}${bearer.endsWith('A') ? 'B' : 'A'}`;
    for (const value of [undefined, '', bearer, `Basic ${bearer}`, header(wrong), `${header(bearer)} extra`]) {
      expect(store.verify(value)).toEqual({ ok: false, reason: 'invalid' });
    }
  });

  it('caps the budgets and the lifetime at the constants of the contract', () => {
    const { clock, store } = setup();
    const { grant } = store.create({
      ...INPUT,
      ttlSeconds: 10_000_000,
      budgets: { maxChildren: 99, maxLive: 99, maxPrompts: 9999, promptsPerMinute: 99 },
    });
    expect(grant.budgets).toEqual({ maxChildren: 6, maxLive: 6, maxPrompts: 200, promptsPerMinute: 12 });
    expect(grant.expiresAt).toBe(new Date(clock.now() + 86_400_000).toISOString());
  });

  it(`holds ${String(CONTROL_LIMITS.maxGrants)} live grants and refuses the next one`, () => {
    const { store } = setup();
    for (let index = 0; index < CONTROL_LIMITS.maxGrants; index += 1) store.create(INPUT);
    expect(() => store.create(INPUT)).toThrow(budget('grants'));
    store.revoke(store.list()[0]!.id);
    expect(() => store.create(INPUT)).not.toThrow();
  });

  it('creates nothing while control is not on', () => {
    const { control, store } = setup();
    control.on = false;
    expect(() => store.create(INPUT)).toThrow(refusal('control_disabled'));
    expect(store.list()).toEqual([]);
  });
});

describe('TC-CTL-26 the limits on a holder and on a guesser', () => {
  it('slows a guesser after 8 wrong bearers in 60 seconds and never locks the holder out', () => {
    const { clock, store } = setup();
    const { bearer } = store.create(INPUT);
    let failures = 0;
    store.onAuthFailure(() => (failures += 1));
    const guess = header(`cawg_${'A'.repeat(43)}`);
    for (let index = 0; index < 8; index += 1) expect(store.verify(guess)).toEqual({ ok: false, reason: 'invalid' });
    expect(store.verify(guess)).toEqual({ ok: false, reason: 'rate_limited', retryAfterMs: 60_000 });
    expect(store.verify(header(bearer)).ok).toBe(true);
    expect(failures).toBe(9);
    clock.advance(60_000);
    expect(store.verify(guess)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('answers budget when the holder sends more requests than the bucket takes', () => {
    const { clock, store } = setup();
    const { bearer } = store.create(INPUT);
    for (let index = 0; index < CONTROL_LIMITS.requestsBurst; index += 1) store.verify(header(bearer));
    expect(store.verify(header(bearer))).toEqual({ ok: false, reason: 'budget' });
    clock.advance(1000);
    expect(store.verify(header(bearer)).ok).toBe(true);
  });
});

describe('TC-CTL-27 expiry and the absolute life of a grant', () => {
  it('ends a grant at its expiry, whatever its use', () => {
    const { clock, store, revoked } = setup();
    const { grant, bearer } = store.create(INPUT);
    for (let index = 0; index < 59; index += 1) {
      clock.advance(60_000);
      expect(store.verify(header(bearer)).ok).toBe(true);
    }
    clock.advance(59_999);
    expect(store.verify(header(bearer)).ok).toBe(true);
    expect(store.view(grant.id).expiresAt).toBe(grant.expiresAt);
    clock.advance(1);
    expect(store.verify(header(bearer))).toEqual({ ok: false, reason: 'invalid' });
    expect(revoked).toEqual([{ id: grant.id, reason: 'expired' }]);
    expect(store.list()).toEqual([]);
    expect(() => {
      store.authorize(grant.id, 'observe');
    }).toThrow(refusal('grant_required'));
  });

  it('remembers when the last grant ended, also when it is swept late', () => {
    const { clock, store } = setup();
    expect(store.lastLiveAt()).toBeNull();
    store.create(INPUT);
    clock.advance(1000);
    expect(store.lastLiveAt()).toBe(clock.now());
    clock.advance(10 * HOUR);
    expect(store.lastLiveAt()).toBe(FIXTURE_EPOCH_MS + HOUR);
  });

  it('ends one grant on revoke, and all of them with the reason given', () => {
    const { store, revoked } = setup();
    const first = store.create(INPUT);
    const second = store.create(INPUT);
    store.revoke(first.grant.id);
    expect(store.verify(header(first.bearer)).ok).toBe(false);
    expect(store.verify(header(second.bearer)).ok).toBe(true);
    expect(() => {
      store.revoke(first.grant.id);
    }).toThrow(refusal('grant_not_found'));
    expect(() => store.view(first.grant.id)).toThrow(refusal('grant_not_found'));
    store.revokeAll('paused');
    expect(store.verify(header(second.bearer)).ok).toBe(false);
    expect(revoked).toEqual([
      { id: first.grant.id, reason: 'revoked' },
      { id: second.grant.id, reason: 'paused' },
    ]);
  });
});

describe('TC-CTL-28 the scope of a grant: verbs, started sessions and named sessions', () => {
  it('lets a started session take every verb of the grant and a named session never kill', () => {
    const { store } = setup();
    const { grant } = store.create(INPUT);
    store.reserveSpawn(grant.id, ROOM).commit('shop-1');
    expect(store.roleOf(grant.id, 'shop-1')).toBe('child');
    expect(store.roleOf(grant.id, 'docs-1')).toBe('named');
    expect(store.roleOf(grant.id, 'shop-9')).toBe('none');
    for (const verb of INPUT.verbs)
      expect(() => {
        store.authorize(grant.id, verb, 'shop-1');
      }).not.toThrow();
    for (const verb of ['observe', 'prompt', 'interrupt', 'note'] as const) {
      expect(() => {
        store.authorize(grant.id, verb, 'docs-1');
      }).not.toThrow();
    }
    expect(() => {
      store.authorize(grant.id, 'kill', 'docs-1');
    }).toThrow(refusal('grant_scope'));
  });

  it('answers a session out of scope exactly like a session that does not exist', () => {
    const { store } = setup();
    const { grant } = store.create(INPUT);
    const other = store.create({ ...INPUT, named: [] });
    store.reserveSpawn(other.grant.id, ROOM).commit('shop-2');
    for (const name of ['shop-2', 'never-there']) {
      expect(() => {
        store.authorize(grant.id, 'prompt', name);
      }).toThrow(refusal('terminal_not_found'));
    }
  });

  it('refuses a verb the grant does not hold before it looks at the session', () => {
    const { store } = setup();
    const { grant } = store.create({ ...INPUT, verbs: ['observe'] });
    for (const name of [undefined, 'docs-1', 'never-there']) {
      expect(() => {
        store.authorize(grant.id, 'spawn', name);
      }).toThrow(refusal('grant_scope'));
    }
  });

  it('keeps its own copy of the folders and names, and drops a named session that ended', () => {
    const { store } = setup();
    const folders = [{ key: 'work-shop', path: '/work/shop' }];
    const named = ['docs-1'];
    const { grant } = store.create({ ...INPUT, folders, named });
    folders[0]!.path = '/';
    named.push('secret-1');
    expect(store.view(grant.id).folders).toEqual([{ key: 'work-shop', path: '/work/shop' }]);
    expect(store.roleOf(grant.id, 'secret-1')).toBe('none');
    store.sessionEnded('docs-1');
    expect(store.roleOf(grant.id, 'docs-1')).toBe('none');
    expect(store.view(grant.id).named).toEqual([]);
  });

  it('lists the sessions that grants control, as the contract says them', () => {
    const { clock, store } = setup();
    const { grant } = store.create(INPUT);
    store.reserveSpawn(grant.id, ROOM).commit('shop-1');
    store.reservePrompt(grant.id, 'shop-1', 10).commit();
    const rows = store.controlled();
    expect(rows).toEqual([
      { name: 'shop-1', grantId: grant.id, role: 'child', lastPromptAt: new Date(clock.now()).toISOString() },
      { name: 'docs-1', grantId: grant.id, role: 'named', lastPromptAt: null },
    ]);
    for (const row of rows) ControlledSessionSchema.parse(row);
    store.sessionEnded('shop-1');
    expect(store.controlled().map((row) => row.name)).toEqual(['docs-1']);
    // The ended child stays in the scope, so that a wait on it can still be answered.
    expect(store.roleOf(grant.id, 'shop-1')).toBe('child');
  });
});

describe('TC-CTL-29 a person takes a session back', () => {
  it('ends the use of the session by every grant that holds it, and nothing else', () => {
    const { store } = setup();
    const first = store.create(INPUT);
    const second = store.create(INPUT);
    store.reserveSpawn(first.grant.id, ROOM).commit('shop-1');
    const taken: string[] = [];
    store.onTakenOver((name) => taken.push(name));
    expect(store.takeOver('docs-1')).toBe(2);
    expect(store.roleOf(first.grant.id, 'docs-1')).toBe('taken_over');
    expect(() => {
      store.authorize(second.grant.id, 'observe', 'docs-1');
    }).toThrow(refusal('taken_over'));
    expect(store.roleOf(first.grant.id, 'shop-1')).toBe('child');
    expect(store.takeOver('shop-1')).toBe(1);
    expect(store.takeOver('shop-1')).toBe(0);
    expect(store.takenOver()).toEqual(['docs-1', 'shop-1']);
    expect(store.controlled()).toEqual([]);
    expect(taken).toEqual(['docs-1', 'shop-1']);
  });

  it('holds for a session that is taken back while its start is still being recorded', () => {
    const { store } = setup();
    const { grant } = store.create(INPUT);
    const spawn = store.reserveSpawn(grant.id, ROOM);
    store.takeOver('shop-1');
    spawn.commit('shop-1');
    expect(store.roleOf(grant.id, 'shop-1')).toBe('taken_over');
  });

  it('lets a person name the session again in a new grant', () => {
    const { store } = setup();
    const first = store.create(INPUT);
    store.takeOver('docs-1');
    expect(store.takenOver()).toEqual(['docs-1']);
    const { grant } = store.create(INPUT);
    expect(store.roleOf(grant.id, 'docs-1')).toBe('named');
    expect(store.roleOf(first.grant.id, 'docs-1')).toBe('taken_over');
    // A grant can use it, so the view must not say that none can.
    expect(store.takenOver()).toEqual([]);
    expect(store.controlled().map((row) => [row.name, row.grantId])).toEqual([['docs-1', grant.id]]);
    // Taken back from the new grant too: no grant can use it again.
    expect(store.takeOver('docs-1')).toBe(1);
    expect(store.takenOver()).toEqual(['docs-1']);
  });
});

describe('TC-CTL-30 budgets are taken at once and given back when nothing happened', () => {
  it('counts a spawn that is under way and gives it back when it fails', () => {
    const { store } = setup();
    const { grant } = store.create(INPUT);
    const first = store.reserveSpawn(grant.id, ROOM);
    const second = store.reserveSpawn(grant.id, ROOM);
    // maxLive is 2: two starts under way are two live children.
    expect(() => store.reserveSpawn(grant.id, ROOM)).toThrow(budget('live'));
    expect(store.view(grant.id).used).toMatchObject({ children: 2, live: 2 });
    second.release();
    second.release();
    expect(store.view(grant.id).used).toMatchObject({ children: 1, live: 1 });
    first.commit('shop-1');
    first.release();
    expect(store.view(grant.id).used).toMatchObject({ children: 1, live: 1 });
    store.sessionEnded('shop-1');
    expect(store.view(grant.id).used).toMatchObject({ children: 1, live: 0 });
    store.reserveSpawn(grant.id, ROOM).commit('shop-2');
    store.sessionEnded('shop-2');
    store.reserveSpawn(grant.id, ROOM).commit('shop-3');
    store.sessionEnded('shop-3');
    // Three in the life of the grant.
    expect(() => store.reserveSpawn(grant.id, ROOM)).toThrow(budget('children'));
  });

  it('keeps one terminal slot for a person, counting the starts of every grant', () => {
    const { store } = setup();
    const first = store.create(INPUT);
    const second = store.create(INPUT);
    const room = { liveTerminals: 2, maxSessions: 4 };
    store.reserveSpawn(first.grant.id, room);
    expect(() => store.reserveSpawn(second.grant.id, room)).toThrow(budget('slots'));
  });

  it('gives a prompt back to the count and to the rate when nothing was typed', () => {
    const { store } = setup();
    const { grant } = store.create(INPUT);
    const first = store.reservePrompt(grant.id, 'docs-1', 5);
    store.reservePrompt(grant.id, 'docs-1', 5).commit();
    expect(() => store.reservePrompt(grant.id, 'docs-1', 5)).toThrow(budget('rate'));
    first.release();
    first.release();
    expect(store.view(grant.id).used.prompts).toBe(1);
    expect(() => store.reservePrompt(grant.id, 'docs-1', 5)).not.toThrow();
  });

  it('counts waits per grant and per instance and frees them', () => {
    const { store } = setup();
    const grants = [INPUT, INPUT, INPUT, INPUT, INPUT].map((input) => store.create(input).grant.id);
    const held = grants.slice(0, 4).flatMap((id) => [0, 1, 2, 3].map(() => store.reserveWait(id)));
    expect(() => store.reserveWait(grants[0]!)).toThrow(budget('waits'));
    expect(() => store.reserveWait(grants[4]!)).toThrow(budget('waits'));
    held[0]!.release();
    held[0]!.release();
    store.reserveWait(grants[4]!);
    expect(() => store.reserveWait(grants[4]!)).toThrow(budget('waits'));
    // The waits of a revoked grant are still freed by their holders.
    store.revoke(grants[1]!);
    held[4]!.release();
    expect(() => store.reserveWait(grants[4]!)).not.toThrow();
  });

  it('remembers a prompt by its key for 10 minutes, at most 64 keys per grant', () => {
    const { clock, store } = setup();
    const { grant } = store.create({ ...INPUT, ttlSeconds: 86_400 });
    store.rememberPrompt(grant.id, 'docs-1', 'k1', 'first');
    expect(store.recallPrompt(grant.id, 'docs-1', 'k1')).toBe('first');
    expect(store.recallPrompt(grant.id, 'shop-1', 'k1')).toBeUndefined();
    for (let index = 0; index < 64; index += 1) store.rememberPrompt(grant.id, 'docs-1', `n${String(index)}`, index);
    expect(store.recallPrompt(grant.id, 'docs-1', 'k1')).toBeUndefined();
    expect(store.recallPrompt(grant.id, 'docs-1', 'n63')).toBe(63);
    clock.advance(600_000);
    expect(store.recallPrompt(grant.id, 'docs-1', 'n63')).toBeUndefined();
  });

  it('gives nothing to a grant that was revoked while its operation ran', () => {
    const { store } = setup();
    const { grant } = store.create(INPUT);
    const spawn = store.reserveSpawn(grant.id, ROOM);
    store.revoke(grant.id);
    expect(spawn.commit('shop-1')).toBe(false);
    expect(() => store.reservePrompt(grant.id, 'docs-1', 1)).toThrow(refusal('grant_required'));
    expect(store.controlled()).toEqual([]);
  });
});
