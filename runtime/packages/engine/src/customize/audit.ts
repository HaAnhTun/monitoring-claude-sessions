// The audit line of the customization store (ADR 0121): one per change, through the audit writer of the instance. It holds
// ids, numbers and fixed words only; no title, request or assumption of a document ever reaches it.
import { appendChange, type AuditAction, type ChangeEntry } from '../audit/writer.ts';
import type { WorkspaceRef } from '../workspace/paths.ts';

interface Common {
  readonly layout: string;
  readonly seq: number;
  readonly by: 'ui' | 'cli' | 'disk' | 'system';
  /** Whether the working copy of the layout was written or moved. */
  readonly workingCopy: boolean;
  readonly warnings: number;
}

/** What happened, with what only that kind of change has to say. */
export type CustomizeAuditAction =
  | { readonly action: 'apply'; /** `null` for a whole document. */ readonly ops: number | null }
  | { readonly action: 'switch' }
  | { readonly action: 'undo'; /** The revision that is back; 0 is the built-in. */ readonly to: number }
  | {
      readonly action: 'reset';
      /** False when only the shadow of an inactive layout moved. */ readonly revision: boolean;
    }
  | { readonly action: 'rollback'; readonly of: number }
  | { readonly action: 'tampered' };

export type CustomizeAuditEvent = Common & CustomizeAuditAction;

const ACTIONS: Readonly<Record<CustomizeAuditEvent['action'], AuditAction>> = {
  apply: 'customize.apply',
  undo: 'customize.undo',
  switch: 'customize.switch',
  reset: 'customize.reset',
  rollback: 'customize.rollback',
  tampered: 'customize.tampered',
};

function summaryOf(event: CustomizeAuditEvent): string {
  const { layout, by } = event;
  const seq = String(event.seq);
  switch (event.action) {
    case 'apply': {
      const ops = event.ops === null ? '' : ` (${String(event.ops)} ops)`;
      return `Applied layout ${layout} as revision ${seq}${ops} by ${by}`;
    }
    case 'switch':
      return `Switched to layout ${layout} as revision ${seq} by ${by}`;
    case 'undo': {
      const to = event.to === 0 ? 'the built-in layout' : `revision ${String(event.to)} of layout ${layout}`;
      return `Undid to ${to} as revision ${seq} by ${by}`;
    }
    case 'reset':
      return event.revision
        ? `Reset layout ${layout} as revision ${seq} by ${by}`
        : `Reset layout ${layout} (shadow moved to trash) by ${by}`;
    case 'rollback':
      return `Rolled back revision ${String(event.of)} as revision ${seq} of layout ${layout} by ${by}`;
    case 'tampered':
      return `Restored layout ${layout} at revision ${seq} after a change outside the app by ${by}`;
  }
}

export function customizeAuditEntry(event: CustomizeAuditEvent): ChangeEntry {
  const file = event.workingCopy ? [`customize/layouts/${event.layout}.json`] : [];
  const pointer = event.action === 'reset' && !event.revision ? [] : ['customize/active.json'];
  return {
    action: ACTIONS[event.action],
    summary: summaryOf(event),
    reason: null,
    files: [...file, ...pointer],
    validation: `0 errors, ${String(event.warnings)} warnings`,
    outcome: event.action === 'tampered' ? 'restored' : 'applied',
  };
}

export function appendCustomizeAudit(ws: WorkspaceRef, event: CustomizeAuditEvent, nowMs: number): Promise<void> {
  return appendChange(ws, customizeAuditEntry(event), nowMs);
}
