import { describe, expect, it } from 'vitest';

import { CONTROL_LIMITS, ControlNoteSchema } from '@mcs/shared';
import { FIXTURE_EPOCH_MS, FakeClock } from '@mcs/testkit';

import { NOTES_PER_MINUTE, createNoteStore, sanitizeNote } from './notes.ts';

// FIXTURE: invented data for tests
const GRANT = { grantId: 'g_000000000001', grantExpiresAt: FIXTURE_EPOCH_MS + 3_600_000 };

function setup() {
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  return { clock, notes: createNoteStore({ clock }) };
}

describe('TC-CTL-21 notes on a session row', () => {
  it('sanitizes a note to 80 code points of visible text', () => {
    expect(sanitizeNote(`  waiting\nfor ${String.fromCodePoint(0x1b)} review  `)).toBe('waiting for review');
    expect(Array.from(sanitizeNote('x'.repeat(200)))).toHaveLength(CONTROL_LIMITS.noteMaxChars);
  });

  it('keeps one note per session and answers a view row of the contract', () => {
    const { clock, notes } = setup();
    notes.set({ name: 'shop-1', text: 'first', ...GRANT });
    const answer = notes.set({ name: 'shop-1', text: 'second', ...GRANT });
    expect(answer).toEqual({ name: 'shop-1', expiresAt: clock.now() + 1800_000 });
    expect(notes.list()).toHaveLength(1);
    expect(notes.textOf('shop-1')).toBe('second');
    expect(ControlNoteSchema.parse(notes.list()[0])).toEqual(notes.list()[0]);
  });

  it('removes the note of a session when the new text holds nothing', () => {
    const { clock, notes } = setup();
    notes.set({ name: 'shop-1', text: 'first', ...GRANT });
    const answer = notes.set({ name: 'shop-1', text: String.fromCodePoint(0x200b), ...GRANT });
    expect(answer.expiresAt).toBe(clock.now());
    expect(notes.list()).toEqual([]);
  });

  it('lets a note live 30 minutes by default, 4 hours at most and never past its grant', () => {
    const { clock, notes } = setup();
    const long = { grantId: GRANT.grantId, grantExpiresAt: clock.now() + 86_400_000 };
    expect(notes.set({ name: 'a', text: 't', ...long }).expiresAt).toBe(clock.now() + 1800_000);
    expect(notes.set({ name: 'b', text: 't', ttlSeconds: 999_999, ...long }).expiresAt).toBe(clock.now() + 14_400_000);
    const short = { grantId: GRANT.grantId, grantExpiresAt: clock.now() + 60_000 };
    expect(notes.set({ name: 'c', text: 't', ttlSeconds: 3600, ...short }).expiresAt).toBe(clock.now() + 60_000);
    clock.advance(60_000);
    expect(notes.list().map((note) => note.name)).toEqual(['a', 'b']);
    expect(notes.textOf('c')).toBeNull();
    clock.advance(14_400_000);
    expect(notes.list()).toEqual([]);
  });

  it('drops the notes of a grant that ended, and all of them on clear', () => {
    const { notes } = setup();
    notes.set({ name: 'a', text: 't', ...GRANT });
    notes.set({ name: 'b', text: 't', grantId: 'g_000000000002', grantExpiresAt: GRANT.grantExpiresAt });
    notes.removeByGrant(GRANT.grantId);
    expect(notes.list().map((note) => note.name)).toEqual(['b']);
    notes.clear();
    expect(notes.list()).toEqual([]);
  });
});

describe('TC-CTL-22 the rate of notes', () => {
  it(`takes ${String(NOTES_PER_MINUTE)} notes per grant and minute, then answers control_budget`, () => {
    const { clock, notes } = setup();
    for (let index = 0; index < NOTES_PER_MINUTE; index += 1)
      notes.set({ name: `s-${String(index)}`, text: 't', ...GRANT });
    expect(() => notes.set({ name: 'one-more', text: 't', ...GRANT })).toThrow(
      expect.objectContaining({ code: 'control_budget', details: [{ path: 'budget', issue: 'rate' }] }),
    );
    expect(notes.textOf('one-more')).toBeNull();
    // Another grant has its own rate.
    notes.set({ name: 'other', text: 't', grantId: 'g_000000000002', grantExpiresAt: GRANT.grantExpiresAt });
    clock.advance(60_000);
    expect(() => notes.set({ name: 'one-more', text: 't', ...GRANT })).not.toThrow();
  });
});
