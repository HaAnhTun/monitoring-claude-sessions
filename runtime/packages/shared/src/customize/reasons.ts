// Why a panel type cannot run, in the words an agent repeats to the person.
import type { PanelUnavailableReason } from './registry-port.ts';

const REASONS: Readonly<Record<PanelUnavailableReason, string>> = {
  kind_task: 'not available in a task monitor',
  disabled: 'switched off on this machine',
  source_off: 'its data source is off',
  requires: 'needs something this machine does not have',
};

export function reasonText(reason: PanelUnavailableReason | null): string {
  return reason === null ? 'not available' : REASONS[reason];
}
