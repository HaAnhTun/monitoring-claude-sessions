// The guide that `customize` prints (ADR 0128): a hand-written template and tables generated from the contracts, so no
// text of a contract is copied by hand. This file renders a given template; `bound.ts` gives it the committed one.
import { CLI_EXIT_CODES } from './exit-codes.ts';
import { commonFindingLines, dataFindingLines } from './finding-actions.ts';
import { LAYOUT_LIMITS, LAYOUT_SCHEMA_ID, OP_CATALOGUE } from './layout-port.ts';
import { registryPanels } from './registry-port.ts';
import { DATA_PANEL_FACTS, exampleDataPanel } from './sources-port.ts';
import { TemplateError, fillMarkers, splitSections } from './template.ts';

export const CUSTOMIZE_CONTRACT = 1;
export const GUIDE_SECTIONS = ['core', 'data'] as const;
export type GuideSection = (typeof GUIDE_SECTIONS)[number];

/** The files of the app that nobody reads or writes by hand. */
export const NEVER_BY_HAND = [
  'settings.json',
  'active.json',
  'history/',
  'proposals/',
  'state.json',
  'control.token',
] as const;

export interface GuideContext {
  readonly cli: string;
  readonly runtime: string;
}

/** `[customize contract 1 / caw.layout/1 / caw 4.0.0]`, the first line of every generated text. */
export function versionLine({ cli, runtime }: GuideContext): string {
  return `[customize contract ${String(CUSTOMIZE_CONTRACT)} / ${LAYOUT_SCHEMA_ID} / ${cli} ${runtime}]`;
}

/** The first sentence: the rest of a meaning is in the schema of the ops. */
const gist = (meaning: string): string => {
  const end = meaning.indexOf('. ');
  return end === -1 ? meaning : meaning.slice(0, end + 1);
};

const opLines = (): string[] =>
  OP_CATALOGUE.map(({ op, fields, meaning }) => ` ${op.padEnd(7)}${fields.join(' ')}: ${gist(meaning)}`);

function limitLines(): string[] {
  const l = LAYOUT_LIMITS;
  return [
    ` ${String(l.MAX_PANELS)} panels, nesting depth ${String(l.MAX_DEPTH)}, ${String(l.MAX_VISIBLE_TERMINALS)} visible terminals, ids [a-z][a-z0-9-] up to 32 characters`,
    ` request ${String(l.REQUEST_MAX_CHARS)} characters; ${String(l.ASSUMPTIONS_MAX)} assumptions of ${String(l.ASSUMPTION_MAX_CHARS)}; ${String(l.MAX_OPS_PER_BATCH)} ops; ${String(l.PROPOSALS_PENDING_MAX)} pending proposals`,
  ];
}

const neverLines = (): string[] => [` - Never read or edit by hand: ${NEVER_BY_HAND.join(', ')}.`];

/** Every marker a template may use. */
export function markerValues(context: GuideContext): Record<string, string | readonly string[]> {
  return {
    cli: context.cli,
    runtime: context.runtime,
    version: versionLine(context),
    'contract.layout': LAYOUT_SCHEMA_ID,
    'count.panels': String(registryPanels().length),
    'table:ops': opLines(),
    'table:limits': limitLines(),
    'table:exit-codes': CLI_EXIT_CODES.map(({ code, meaning }) => ` ${String(code)} ${meaning}`),
    'table:finding-actions': commonFindingLines(),
    'table:never': neverLines(),
    'data:sources': DATA_PANEL_FACTS.sources,
    'data:refresh': DATA_PANEL_FACTS.refresh,
    'data:columns': DATA_PANEL_FACTS.columns,
    'data:tiles': DATA_PANEL_FACTS.tiles,
    'data:example-title': exampleDataPanel().title,
    'data:example': exampleDataPanel().lines,
    'table:data-findings': dataFindingLines(),
  };
}

/** One section of the template as the text that is printed, with a final line feed. */
export function renderGuideFrom(
  template: readonly string[],
  context: GuideContext,
  section: GuideSection = 'core',
): string {
  const found = splitSections(template, GUIDE_SECTIONS).get(section);
  if (found === undefined) throw new TemplateError(`the template has no section ${section}`);
  return `${fillMarkers(found.join('\n'), markerValues(context)).trimEnd()}\n`;
}
