import type { ControlView } from '@mcs/shared';

import { useT } from '../i18n/context.ts';
import { chipOf } from '../lib/control-view.ts';

export interface AgentControlChipProps {
  view: ControlView;
  onOpen: () => void;
}

/**
 * The state of agent control in the header (ADR 0116): a button that says it in words, never by colour alone, and opens the
 * drawer.
 */
export function AgentControlChip({ view, onOpen }: AgentControlChipProps) {
  const t = useT();
  const chip = chipOf(view);
  return (
    <button type="button" className="btn control-chip" data-mode={view.mode} aria-haspopup="dialog" onClick={onOpen}>
      {chip.key === 'control.chip.onGrants' ? t(chip.key, chip.args) : t(chip.key)}
    </button>
  );
}
