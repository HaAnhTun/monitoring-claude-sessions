// The text blocks of the `layout` commands (ADR 0129). Layout text is written by agents and read back by the next one: every
// piece of it is made one line of safe text here, and `io/terminal.ts` escapes what is left (ADR 0046). The `x-` notes are
// left out unless they are asked for. The blocks of `propose`, `proposals`, `wait` and `verify` are here too.
import { CLI_NAME } from '@mcs/shared';
import {
  describeChanges,
  placedIds,
  renderWireframe,
  sanitizeCellText,
  type Finding,
  type LayoutDocument,
  type PanelCatalogue,
  type Proposal,
  type WireframeViewport,
} from '@mcs/shared/layout';
import {
  reasonText,
  type LayoutVerifyData,
  type LayoutWaitData,
  type PanelState,
  type ProposalView,
  type SlotState,
} from '@mcs/shared/customize';

import { WAIT_DEFAULT_SECONDS } from './approval-wait.ts';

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

// ---- proposals ---------------------------------------------------------------------------------------------------------

export function proposalViewOf(proposal: Proposal): ProposalView {
  return {
    id: proposal.id,
    status: proposal.status,
    source: proposal.source,
    base: { id: proposal.base.id, hash: proposal.base.hash },
    layout: proposal.as ?? proposal.base.id,
    candidateHash: proposal.candidateHash,
    request: proposal.request,
    assumptions: [...proposal.assumptions],
    changes: [...proposal.changes],
    permissions: [...proposal.permissions],
    createdAt: proposal.createdAt,
    expiresAt: proposal.expiresAt,
  };
}

/** The plain loopback address of the preview; never one with a code. */
export const previewUrlOf = (url: string | null, id: string): string | null =>
  url === null ? null : `${url}/?preview=${id}`;

export const waitCommandOf = (id: string): string =>
  `${CLI_NAME} layout wait ${id} --timeout ${String(WAIT_DEFAULT_SECONDS)}`;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

const span = (ms: number): string =>
  ms < HOUR_MS ? `${String(Math.max(0, Math.round(ms / MINUTE_MS)))} min` : `${String(Math.round(ms / HOUR_MS))} h`;

export const ageText = (view: ProposalView, nowMs: number): string => `${span(nowMs - Date.parse(view.createdAt))} ago`;

const statusText = (view: ProposalView, nowMs: number): string =>
  view.status === 'pending' ? `pending (expires in ${span(Date.parse(view.expiresAt) - nowMs)})` : view.status;

/** `added monitor (caw.monitor); moved tokens`, the type of an added panel with it. */
function changesText(view: ProposalView, doc: LayoutDocument | null): string {
  const words = describeChanges(view.changes).map((line, index) => {
    const change = view.changes[index];
    const panel = change?.kind === 'added' && doc !== null ? doc.panels[change.panel] : undefined;
    return panel === undefined ? line : `${line} (${panel.use})`;
  });
  return words.length === 0 ? 'none to the panels' : words.join('; ');
}

export function renderAutofixed(autofixed: readonly Finding[]): string[] {
  return autofixed.map(
    ({ code, path, fix }) =>
      `autofixed:   ${code} ${oneLine(path === '' ? '/' : path, PATH_MAX)}  ${JSON.stringify(fix)}`,
  );
}

export interface ProposalBlock {
  readonly view: ProposalView;
  readonly doc: LayoutDocument | null;
  readonly findings: readonly Finding[];
  readonly viewport: string;
  readonly wireframe: string | null;
  readonly nowMs: number;
}

/** What a proposal says about itself: the words behind it, what changes, what was found and the picture. */
export function renderProposal({ view, doc, findings, viewport, wireframe, nowMs }: ProposalBlock): string[] {
  const counts = countFindings(findings);
  const isNew = view.layout !== view.base.id;
  const target = `${isNew ? 'new layout' : 'layout'} "${view.layout}"`;
  const lines = [
    `proposal ${view.id}  ${statusText(view, nowMs)}  ${target} base ${shortHash(view.base.hash)}`,
    ...(view.source === 'agent' ? [] : [`source:      ${view.source}`]),
    ...(view.request === '' ? [] : [`request:     ${oneLine(view.request, view.request.length)}`]),
    ...view.assumptions.map((one) => `assumed:     ${oneLine(one, one.length)}`),
    `changes:     ${changesText(view, doc)}`,
    ...(view.permissions.length === 0
      ? []
      : [`permissions: adds ${view.permissions.map((one) => oneLine(one)).join(', ')} (granted by applying it)`]),
    `findings:    ${plural(counts.error, 'error')}, ${plural(counts.warning, 'warning')}`,
    ...renderFindings('findings', findings).slice(1),
  ];
  return wireframe === null ? lines : [...lines, `wireframe ${viewport}:`, ...wireframe.trimEnd().split('\n')];
}

export const previewLine = (url: string | null): string =>
  url === null ? `preview: none while the app is not running (${CLI_NAME} start --no-open)` : `preview: ${url}`;

// ---- wait --------------------------------------------------------------------------------------------------------------

export function renderWait(data: LayoutWaitData): string[] {
  const head = `proposal ${data.proposal}`;
  const seconds = `${String(Math.round(data.waitedMs / 1_000))} s`;
  switch (data.status) {
    case 'applied': {
      const { layout, history } = data;
      const what =
        layout === null
          ? ''
          : `  layout "${layout.id}" ${shortHash(layout.hash)} (was ${shortHash(layout.previousHash)})`;
      const entry = history === null ? '' : `  history #${String(history)}`;
      return [`${head}  applied by the person${what}${entry}`, `next:    ${CLI_NAME} layout verify --wait 15`];
    }
    case 'rejected':
      return [`${head}  rejected by the person (exit 1)`, 'Ask them what to change; do not propose again on your own.'];
    case 'stale':
      return [
        `${head}  stale: the active layout changed after it was staged (exit 1)`,
        'It cannot be applied any more; propose the change again.',
      ];
    case 'expired':
      return [`${head}  expired without a decision (exit 1)`, 'Propose the change again if it is still wanted.'];
    case 'waiting':
      return [
        `${head}  still pending after ${seconds} (exit 4)`,
        `next:    ${waitCommandOf(data.proposal)}`,
        'The person has not decided. Run that wait once more; after a second exit 4 stop and ask them. Do not propose again.',
      ];
  }
}

// ---- verify ------------------------------------------------------------------------------------------------------------

function clientLines({
  clientId,
  viewport,
  visibility,
  ageSeconds,
  panels,
}: LayoutVerifyData['clients'][number]): string[] {
  const size = `${String(viewport[0])}x${String(viewport[1])}`;
  const mounted = panels.map(
    ({ id, status, attached }) => `${id} ${status}${attached === undefined ? '' : ` attached ${String(attached)}`}`,
  );
  return [
    `  client ${clientId}  ${size}  ${visibility}  ${String(ageSeconds)} s ago`,
    `    ${mounted.length === 0 ? 'no panels' : mounted.join(' | ')}`,
  ];
}

export function renderVerdict(data: LayoutVerifyData): string[] {
  const count = data.clients.length;
  const next: Readonly<Record<LayoutVerifyData['verdict'], string | null>> = {
    ok: null,
    no_client: `No browser shows the app. Ask the person to open it (${CLI_NAME} open); the change is not seen yet.`,
    degraded: 'Report it. The person can undo in the layout menu of the browser.',
    mismatch: 'A browser does not show this layout yet. Do not say the change is visible.',
  };
  const advice = next[data.verdict];
  return [
    `verdict ${data.verdict}  layout ${shortHash(data.expect)}  ${String(count)} client${count === 1 ? '' : 's'}`,
    ...data.clients.flatMap(clientLines),
    ...(data.problems.length === 0 ? [] : ['problems:']),
    ...data.problems.map(({ code, panel, message }) => `  ${code.padEnd(20)} ${panel ?? '-'}  ${message}`),
    ...data.notes.map((note) => `note: ${note}`),
    ...(data.timedOut ? ['the wait passed (exit 4): run the same command again'] : []),
    ...(advice === null ? [] : [advice]),
  ];
}
