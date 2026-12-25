// `layout status` (ADR 0129): what is applied, how the last read went, what waits for the person, the slots and who looks.
// Reads only; a stopped app has no viewers and no bound slot.
import type { LayoutStatusData, SlotState } from '@mcs/shared/customize';
import { placedIds } from '@mcs/shared/layout';

import { panelStates, shortHash } from '../../layout/render.ts';
import { PANEL_TYPES, type InstanceState, type LayoutOps, type LayoutState } from '../../layout/ops-port.ts';
import { REAL_LAYOUT_OPS } from '../../layout/real-ops.ts';
import type { CommandDefinition, CommandResult } from '../../main.ts';

/** The slots the applied layout shows and those the app has bound. */
function slotsOf({ applied }: LayoutState, instance: InstanceState): LayoutStatusData['slots'] {
  const bound = instance.running ? instance.boundSlots : [];
  const placed = new Set(placedIds(applied.document.root));
  const shown = panelStates(applied.document, PANEL_TYPES, bound).filter((panel) => placed.has(panel.id));
  const names = new Set([...shown.flatMap((panel) => panel.slot?.name ?? []), ...(bound ?? [])]);
  return [...names].sort().map((slot) => {
    let state: SlotState = 'unknown';
    if (bound !== null) state = bound.includes(slot) ? 'bound' : 'not bound';
    return { slot, state };
  });
}

function dataOf(state: LayoutState, instance: InstanceState): LayoutStatusData {
  const { applied, load } = state;
  const entry = state.layouts.find((layout) => layout.id === applied.id);
  return {
    instance: {
      initialized: instance.initialized,
      running: instance.running,
      url: instance.url,
      viewers: instance.viewers,
    },
    active: {
      id: applied.id,
      builtin: entry === undefined ? applied.source !== 'revision' : entry.builtin && !entry.file,
      hash: applied.hash,
      appliedAt: applied.appliedAt,
      by: applied.by,
    },
    enabled: state.enabled,
    lastLoad: load,
    fallback: applied.source === 'fallback',
    driftOnDisk: state.driftOnDisk,
    pending: state.pending.map((proposal) => proposal.id),
    slots: slotsOf(state, instance),
  };
}

function textOf(data: LayoutStatusData): string[] {
  const { active, instance, lastLoad } = data;
  const viewers = instance.viewers === null ? 'viewers unknown' : `${String(instance.viewers)} viewing`;
  const slots = data.slots.map(({ slot, state }) => `${slot} ${state}`).join(', ');
  return [
    `layout ${active.id}${active.builtin ? ' (built-in)' : ''}  ${shortHash(active.hash)}  applied by ${active.by}${active.appliedAt === null ? '' : ` at ${active.appliedAt}`}`,
    `customization: ${data.enabled ? 'on' : 'off (the person turns it on in the app)'}`,
    `last load: ${lastLoad.ok ? 'ok' : `degraded (${lastLoad.code ?? 'unknown'})`}${data.fallback ? '; an earlier layout is served' : ''}`,
    // the file differs, which says nothing about a proposal: only the next line speaks of those
    `edited on disk: ${data.driftOnDisk ? `yes, differs from what is applied (see layout validate ${active.id})` : 'no'}`,
    `waiting for the person: ${data.pending.length === 0 ? 'nothing' : data.pending.join(', ')}`,
    `slots: ${slots === '' ? 'none' : slots}`,
    `app: ${instance.running ? `running at ${instance.url ?? ''}, ${viewers}` : 'not running'}`,
  ];
}

export function makeStatusCommand(ops: Pick<LayoutOps, 'state' | 'instance'> = REAL_LAYOUT_OPS): CommandDefinition {
  return {
    name: 'layout status',
    summary: 'what is applied, what waits for the person, the slots and who looks',
    synopsis: '',
    options: {},
    defaultScope: 'user',
    userOnly: true,
    async run(ctx): Promise<CommandResult> {
      const [state, instance] = await Promise.all([ops.state(ctx.op), ops.instance(ctx.op)]);
      const data = dataOf(state, instance);
      return { data, text: textOf(data) };
    },
  };
}

export const command: CommandDefinition = makeStatusCommand();
