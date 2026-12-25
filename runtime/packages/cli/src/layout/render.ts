// The text blocks of the `layout` commands (ADR 0129). Layout text is written by agents and read back by the next one: every
// piece of it is made one line of safe text here, and `io/terminal.ts` escapes what is left (ADR 0046). The `x-` notes are
// left out unless they are asked for.
import { sanitizeCellText } from '@mcs/shared/layout';
import {
  placedIds,
  renderWireframe,
  type Finding,
  type LayoutDocument,
  type PanelCatalogue,
  type WireframeViewport,
} from '@mcs/shared/layout';
import { reasonText, type PanelState, type SlotState } from '@mcs/shared/customize';

const HASH_DIGITS = 12;
const NOTE_PREFIX = 'x-';
const PATH_MAX = 120;

export const oneLine = (text: string, max?: number): string => sanitizeCellText(text, max);

export const shortHash = (hash: string): string => hash.slice(0, 'sha256:'.length + HASH_DIGITS);

export interface FindingCounts {
  readonly error: number;
  readonly warning: number;
  readonly info: number;
}

export function countFindings(findings: readonly Finding[]): FindingCounts {
  const count = (severity: Finding['severity']): number => findings.filter((one) => one.severity === severity).length;
  return { error: count('error'), warning: count('warning'), info: count('info') };
}

const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`;

/** A header with the counts, then one finding per line, and its hint and fix on a second. */
export function renderFindings(label: string, findings: readonly Finding[]): string[] {
  const counts = countFindings(findings);
  const extra = counts.info === 0 ? '' : `, ${String(counts.info)} info`;
  const lines = [`${label}: ${plural(counts.error, 'error')}, ${plural(counts.warning, 'warning')}${extra}`];
  for (const { severity, code, path, message, hint, fix } of findings) {
    lines.push(
      `  ${severity.padEnd(7)} ${code.padEnd(24)} ${oneLine(path === '' ? '/' : path, PATH_MAX)}  ${oneLine(message)}`,
    );
    const more = [
      ...(hint === undefined ? [] : [`hint ${JSON.stringify(hint)}`]),
      ...(fix === undefined ? [] : [`fix ${JSON.stringify(fix)}`]),
    ];
    if (more.length > 0) lines.push(`          ${more.join('   ')}`);
  }
  return lines;
}

const hasNotes = (value: object): boolean => Object.keys(value).some((key) => key.startsWith(NOTE_PREFIX));

function stripped<T extends object>(value: T): T {
  const copy = { ...value };
  for (const key of Object.keys(copy)) {
    if (key.startsWith(NOTE_PREFIX)) Reflect.deleteProperty(copy, key);
  }
  return copy;
}

export function documentHasNotes(doc: LayoutDocument): boolean {
  return hasNotes(doc) || Object.values(doc.panels).some(hasNotes);
}

/** A copy without the `x-` notes of the document and of its panels, the only places that can hold one. */
export function withoutNotes(doc: LayoutDocument): LayoutDocument {
  const panels = Object.fromEntries(Object.entries(doc.panels).map(([id, panel]) => [id, stripped(panel)]));
  return { ...stripped(doc), panels };
}

const slotState = (slot: string, bound: readonly string[] | null): SlotState => {
  if (bound === null) return 'unknown';
  return bound.includes(slot) ? 'bound' : 'not bound';
};

/** Every panel of the document, placed or parked: whether it can run here, and the slot it shows. */
export function panelStates(
  doc: LayoutDocument,
  catalogue: PanelCatalogue,
  bound: readonly string[] | null,
): PanelState[] {
  const placed = placedIds(doc.root);
  const parked = Object.keys(doc.panels)
    .filter((id) => !placed.includes(id))
    .sort();
  return [...placed, ...parked].flatMap((id) => {
    const panel = Object.hasOwn(doc.panels, id) ? doc.panels[id] : undefined;
    if (panel === undefined) return [];
    const facts = catalogue.get(panel.use);
    const binding = facts?.bindingOf(panel.config) ?? null;
    return [
      {
        id,
        use: panel.use,
        available: facts?.available === true,
        reason: facts?.available === true ? null : reasonText(facts?.reason ?? null),
        slot: binding?.kind === 'slot' ? { name: binding.slot, state: slotState(binding.slot, bound) } : null,
      },
    ];
  });
}

export function renderPanelStates(panels: readonly PanelState[]): string[] {
  return panels.map(({ id, use, available, reason, slot }) => {
    const state = available ? 'available' : `unavailable (${oneLine(reason ?? '')})`;
    const bound = slot === null ? '' : `  slot ${oneLine(slot.name)} ${slot.state}`;
    return `  ${id.padEnd(16)} ${oneLine(use)}  ${state}${bound}`;
  });
}

export function viewportOf(text: string): WireframeViewport {
  const [w = 0, h = 0] = text.split('x').map(Number);
  return { w, h };
}

/** The ASCII picture of the document; it holds ASCII only, whatever the titles say. */
export function wireframeOf(doc: LayoutDocument, viewport: string): string {
  return renderWireframe(doc, { viewport: viewportOf(viewport) });
}
