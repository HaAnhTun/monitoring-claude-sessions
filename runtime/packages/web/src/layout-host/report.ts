// The render report of this page (ADR 0122). Pure. It copies ids, types, states, counts and codes and nothing else: no
// title, no config, no path and no session name can get into it, because no such field is read.
import {
  placedIds,
  utf8ByteLength,
  type LayoutDocument,
  type PanelReport,
  type RenderReport,
} from '@mcs/shared/layout';

import { REPORT_MAX_BYTES } from './constants.ts';
import type { InstanceState } from './resolve-instances.ts';

/** What the host knows of an instance it draws. */
export type PanelPhase = 'loading' | 'mounted' | 'crashed' | 'crash-off' | 'suspended' | 'inert';

export interface InstanceRender {
  readonly phase: PanelPhase;
  /** A session-class panel: the live sockets of its terminal view on this client, now. */
  readonly attached?: number | undefined;
  /** How often it crashed, for the two crash phases. */
  readonly crashes?: number | undefined;
}

const COUNT_MAX = 1_000;
const countOf = (value: number, min: number): number => Math.min(COUNT_MAX, Math.max(min, Math.trunc(value)));

function reportOf(id: string, state: InstanceState, render: InstanceRender | undefined): PanelReport {
  if (state.kind === 'placeholder') return { id, use: state.use, status: 'unavailable' };
  if (state.kind === 'invalid-config') {
    const [first] = state.findings;
    return {
      id,
      use: state.use,
      status: 'error',
      ...(first === undefined ? {} : { error: { code: first.code, count: countOf(state.findings.length, 1) } }),
    };
  }
  const { type, definition } = state.registration;
  // an instance the page does not draw now is behind a tab
  const phase = render?.phase ?? 'suspended';
  const attached = definition.sessionClass ? { attached: countOf(render?.attached ?? 0, 0) } : {};
  const count = countOf(render?.crashes ?? 1, 1);
  if (phase === 'crashed') {
    return { id, use: type, status: 'error', ...attached, error: { code: 'panel_crashed', count } };
  }
  if (phase === 'crash-off') {
    return { id, use: type, status: 'suspended', ...attached, error: { code: 'panel_crash_loop', count } };
  }
  return { id, use: type, status: phase, ...attached };
}

/** One entry per placed panel, in document order; a parked panel is not part of what the page renders. */
export function panelReportsOf(
  doc: LayoutDocument,
  states: ReadonlyMap<string, InstanceState>,
  renderOf: (id: string) => InstanceRender | undefined,
): PanelReport[] {
  return placedIds(doc.root).flatMap((id) => {
    const state = states.get(id);
    return state === undefined ? [] : [reportOf(id, state, renderOf(id))];
  });
}

/** How much an entry says: one socket missing outweighs a panel that is not mounted, which outweighs a fine one. */
function weightOf(panel: PanelReport): number {
  if (panel.status !== 'mounted') return 1;
  return panel.attached !== undefined && panel.attached !== 1 ? 2 : 0;
}

const bytesOf = (report: RenderReport): number => utf8ByteLength(JSON.stringify(report));

/**
 * The report body. Over `REPORT_MAX_BYTES`, which takes many panels of types with very long names, entries are left out,
 * those that say least first and then the last ones, so the verdict on the report stays what it was.
 */
export function renderReportOf(report: RenderReport): RenderReport {
  if (bytesOf(report) <= REPORT_MAX_BYTES) return report;
  const order = [...report.panels.entries()].sort(([i, a], [k, b]) => weightOf(a) - weightOf(b) || k - i);
  const dropped = new Set<number>();
  let fitted = report;
  for (const [index] of order) {
    dropped.add(index);
    fitted = { ...report, panels: report.panels.filter((_panel, i) => !dropped.has(i)) };
    if (bytesOf(fitted) <= REPORT_MAX_BYTES) break;
  }
  return fitted;
}
