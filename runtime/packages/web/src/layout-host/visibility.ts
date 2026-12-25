// The one visibility policy of the layout host (ADR 0126). A panel is mounted while it is shown and unmounted when it is
// hidden: there is no pool and no linger, and a terminal that comes back attaches again through the server replay (design 04
// D9), which never touches its process. At most `MAX_VISIBLE_TERMINALS` terminals are shown and one session is shown once; a
// panel that the breaker switched off, or that a preview only frames, holds no terminal. Pure.
import type { PanelBinding } from '@mcs/shared/layout';

import { MAX_VISIBLE_TERMINALS } from './constants.ts';
import { activeItem, type RenderNode } from './layout-adapter.ts';

export interface PanelFacts {
  /** A live terminal: it counts toward the cap. */
  readonly terminal: boolean;
  /** The session the terminal shows; `null` when it says none, and for every other panel. */
  readonly binding: PanelBinding | null;
  /** A preview draws a frame in its place and loads no module, so nothing of it is mounted. */
  readonly inert: boolean;
}

/** What the host does with a shown panel. A hidden panel has no verdict: it is not mounted. */
export type Verdict = 'mounted' | 'inert' | 'off' | 'terminal_cap' | 'duplicate_session';

/** The panels that the tree shows, in document order: every panel node, and the active item of each tab group. */
export function shownPanels(tree: RenderNode, picks: ReadonlyMap<string, string>): string[] {
  switch (tree.kind) {
    case 'panel':
      return [tree.id];
    case 'tabs':
      return [activeItem(tree, picks)];
    case 'group':
      return tree.children.flatMap((child) => shownPanels(child.node, picks));
  }
}

const sessionKey = (binding: PanelBinding): string =>
  binding.kind === 'selected' ? 'selected' : `slot:${binding.slot}`;

/** The verdict of each shown panel; `shown` is in document order, so the first terminals are the ones kept. */
export function visibilityOf(
  shown: readonly string[],
  factsOf: (panelId: string) => PanelFacts,
  isOff: (panelId: string) => boolean,
): ReadonlyMap<string, Verdict> {
  const sessions = new Set<string>();
  let terminals = 0;
  const verdictOf = (id: string): Verdict => {
    const { terminal, binding, inert } = factsOf(id);
    if (inert) return 'inert';
    if (isOff(id)) return 'off';
    if (!terminal) return 'mounted';
    const key = binding === null ? null : sessionKey(binding);
    if (key !== null && sessions.has(key)) return 'duplicate_session';
    if (terminals >= MAX_VISIBLE_TERMINALS) return 'terminal_cap';
    terminals += 1;
    if (key !== null) sessions.add(key);
    return 'mounted';
  };
  return new Map(shown.map((id) => [id, verdictOf(id)]));
}
