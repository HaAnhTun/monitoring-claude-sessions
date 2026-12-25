// The short note an agent puts on a session row: one per session, sanitized, short lived and never past its grant. Memory
// only; a note is never typed into a terminal. The page shows it as untrusted text.
import { CONTROL_LIMITS, toIsoTime, type Clock, type ControlNote } from '@mcs/shared';

import { budgetError, recentStamps } from './budgets.ts';
import { sanitizeUntrusted } from './sanitize.ts';

export const NOTES_PER_MINUTE = 6;

export function sanitizeNote(text: string): string {
  return sanitizeUntrusted(text, { keepLines: false, maxChars: CONTROL_LIMITS.noteMaxChars }).text;
}

export interface NoteInput {
  readonly name: string;
  readonly text: string;
  readonly ttlSeconds?: number | undefined;
  readonly grantId: string;
  /** When the grant ends: the note ends then at the latest. */
  readonly grantExpiresAt: number;
}

export interface NoteStore {
  /** Sets the note of a session; a text with nothing visible removes it. Throws `control_budget` (`rate`). */
  set(input: NoteInput): { name: string; expiresAt: number };
  /** The live notes, as the view shows them. */
  list(): ControlNote[];
  textOf(name: string): string | null;
  /** A person took the session back: what an agent wrote on its row goes. */
  removeBySession(name: string): void;
  removeByGrant(grantId: string): void;
  clear(): void;
}

interface Note {
  readonly text: string;
  readonly expiresAt: number;
  readonly grantId: string;
}

export function createNoteStore(o: { readonly clock: Clock }): NoteStore {
  const { clock } = o;
  const notes = new Map<string, Note>();
  const stamps = new Map<string, number[]>();

  const sweep = (): void => {
    const now = clock.now();
    for (const [name, note] of notes) if (note.expiresAt <= now) notes.delete(name);
  };

  return {
    set(input) {
      sweep();
      const now = clock.now();
      const recent = recentStamps(stamps.get(input.grantId) ?? [], now);
      if (recent.length >= NOTES_PER_MINUTE) throw budgetError('rate');
      stamps.set(input.grantId, [...recent, now]);
      const text = sanitizeNote(input.text);
      if (text === '') {
        notes.delete(input.name);
        return { name: input.name, expiresAt: now };
      }
      const ttl = Math.min(
        input.ttlSeconds ?? CONTROL_LIMITS.noteTtlSeconds.default,
        CONTROL_LIMITS.noteTtlSeconds.max,
      );
      const expiresAt = Math.min(now + ttl * 1000, input.grantExpiresAt);
      notes.set(input.name, { text, expiresAt, grantId: input.grantId });
      return { name: input.name, expiresAt };
    },
    list() {
      sweep();
      return [...notes].map(([name, note]) => ({ name, text: note.text, expiresAt: toIsoTime(note.expiresAt) }));
    },
    textOf(name) {
      sweep();
      return notes.get(name)?.text ?? null;
    },
    removeBySession(name) {
      notes.delete(name);
    },
    removeByGrant(grantId) {
      for (const [name, note] of notes) if (note.grantId === grantId) notes.delete(name);
      stamps.delete(grantId);
    },
    clear() {
      notes.clear();
      stamps.clear();
    },
  };
}
