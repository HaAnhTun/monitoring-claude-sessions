// The view model of agent control (ADR 0116), from the view the server sends: what the chip of the header says, the rows of the
// grant table, and what a session row and the strip above a terminal need to know about one session. Pure: no React, no clock.
import type { ControlledSession, ControlView, ControlVerb, GrantView } from '@mcs/shared';

/** The message of the chip and its argument: the state is said in words. */
export type ControlChip =
  | { key: 'control.chip.off' }
  | { key: 'control.chip.on' }
  | { key: 'control.chip.onGrants'; args: { count: number } }
  | { key: 'control.chip.paused' };

export function chipOf(view: Pick<ControlView, 'mode' | 'grants'>): ControlChip {
  if (view.mode === 'off') return { key: 'control.chip.off' };
  if (view.mode === 'paused') return { key: 'control.chip.paused' };
  const count = view.grants.length;
  return count === 0 ? { key: 'control.chip.on' } : { key: 'control.chip.onGrants', args: { count } };
}

export interface GrantRow {
  id: string;
  label: string;
  /** The terminal that holds the grant; `null`: a script. */
  holder: string | null;
  verbs: readonly ControlVerb[];
  prompts: { used: number; max: number };
  /** Sessions the grant has started, of the most it may start in its life. */
  sessions: { used: number; max: number };
  expiresAt: string;
  lastUsedAt: string | null;
}

export function grantRows(view: Pick<ControlView, 'grants'>): GrantRow[] {
  return view.grants.map((grant) => ({
    id: grant.id,
    label: grant.label,
    holder: grant.subject,
    verbs: grant.verbs,
    prompts: { used: grant.used.prompts, max: grant.budgets.maxPrompts },
    sessions: { used: grant.used.children, max: grant.budgets.maxChildren },
    expiresAt: grant.expiresAt,
    lastUsedAt: grant.lastUsedAt,
  }));
}

/** The live grant that has touched the session `name`, or `null`. */
export function controlledBy(
  view: Pick<ControlView, 'grants' | 'controlled'>,
  name: string,
): { grant: GrantView; session: ControlledSession } | null {
  const session = view.controlled.find((row) => row.name === name);
  const grant = session === undefined ? undefined : view.grants.find((row) => row.id === session.grantId);
  return session === undefined || grant === undefined ? null : { grant, session };
}

/** The sessions a live grant started. */
export function delegatedNames(view: Pick<ControlView, 'grants' | 'controlled'>): ReadonlySet<string> {
  return new Set(
    view.controlled
      .filter((row) => row.role === 'child' && controlledBy(view, row.name) !== null)
      .map((row) => row.name),
  );
}

/** The note on a session: text of an agent, untrusted wherever it is shown. */
export function noteOf(view: Pick<ControlView, 'notes'>, name: string): string | null {
  return view.notes.find((note) => note.name === name)?.text ?? null;
}
