// The slot table (ADR 0122): which terminal session fills which slot of the layout, at run time. It is memory only: a
// document names slots and no session (invariant I2), and no change of a layout calls anything here (invariant I4).
import { isoMsZ, TerminalNameSchema, type Clock } from '@mcs/shared';
import { MAX_SLOTS, SlotIdSchema } from '@mcs/shared/layout';

import { CustomizeError } from './files-io.ts';

export interface SlotBinding {
  readonly session: string;
  readonly boundAt: string;
}

export interface SlotTable {
  /** Grows with every change of a binding. */
  readonly version: number;
  /** A session is in one slot at most: binding it elsewhere moves it. `slots_full` at `MAX_SLOTS`. */
  bind(slot: string, session: string): { readonly movedFrom: string | null };
  /** False when the slot held nothing. */
  clear(slot: string): boolean;
  /** Drops the bindings of sessions that are not live any more; returns their slots. */
  sweep(liveSessions: Iterable<string>): string[];
  snapshot(): Readonly<Record<string, SlotBinding>>;
}

export function createSlotTable(clock: Clock): SlotTable {
  const bindings = new Map<string, SlotBinding>();
  let version = 0;

  const slotOf = (session: string): string | null =>
    [...bindings].find(([, binding]) => binding.session === session)?.[0] ?? null;

  return {
    get version() {
      return version;
    },
    bind(slot, session) {
      // the routes check both; neither error repeats the value
      if (!SlotIdSchema.safeParse(slot).success) throw new RangeError('not a slot id');
      if (!TerminalNameSchema.safeParse(session).success) throw new RangeError('not a session name');
      if (bindings.get(slot)?.session === session) return { movedFrom: null };
      const movedFrom = slotOf(session);
      if (movedFrom === null && !bindings.has(slot) && bindings.size >= MAX_SLOTS) {
        throw new CustomizeError('slots_full');
      }
      if (movedFrom !== null) bindings.delete(movedFrom);
      bindings.set(slot, { session, boundAt: isoMsZ(clock.now()) });
      version += 1;
      return { movedFrom };
    },
    clear(slot) {
      if (!bindings.delete(slot)) return false;
      version += 1;
      return true;
    },
    sweep(liveSessions) {
      const live = new Set(liveSessions);
      const gone = [...bindings].filter(([, binding]) => !live.has(binding.session)).map(([slot]) => slot);
      for (const slot of gone) bindings.delete(slot);
      if (gone.length > 0) version += 1;
      return gone;
    },
    snapshot: () => Object.fromEntries(bindings),
  };
}
