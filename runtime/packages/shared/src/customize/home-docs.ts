// The two documents CAW writes into the customization folder, for an agent that is started there (ADR 0128). The folder is
// no trust boundary: CAW writes them again when they differ. This file is pure; the engine reads and writes.
import { markerValues, type GuideContext } from './guide.ts';
import { fillMarkers, stripComments } from './template.ts';

export const HOME_DOC_NAMES = ['AGENTS.md', 'CLAUDE.md'] as const;
export type HomeDocName = (typeof HOME_DOC_NAMES)[number];
export type HomeDocs = Readonly<Record<HomeDocName, string>>;

/**
 * `include`: `CLAUDE.md` is the one line `@AGENTS.md`. `copy`: it holds the text itself. The include is not proven for a
 * headless run (probe S4 of CAW-108 has not been run), so `copy` is used until it is.
 */
export type HomeClaudeStrategy = 'include' | 'copy';
export const HOME_CLAUDE_STRATEGY: HomeClaudeStrategy = 'copy';

export function homeDocsFrom(
  template: readonly string[],
  context: GuideContext,
  strategy: HomeClaudeStrategy = HOME_CLAUDE_STRATEGY,
): HomeDocs {
  const agents = `${fillMarkers(stripComments(template).join('\n'), markerValues(context)).trim()}\n`;
  return { 'AGENTS.md': agents, 'CLAUDE.md': strategy === 'include' ? INCLUDE_LINE : agents };
}

/** `edited` is the same version with other bytes, or a file that says no version at all. */
export type HomeDocsState = 'current' | 'missing' | 'stale' | 'edited';

const VERSION_LINE = /^\[customize contract \d+ \/ caw\.layout\/\d+ \/ \S+ \S+\]$/;

/** `CLAUDE.md` of the `include` strategy: written by CAW, whatever version wrote it. */
const INCLUDE_LINE = '@AGENTS.md\n';

const firstLine = (text: string): string => text.split('\n', 1)[0] ?? '';

/** The state of one file: `existing` is its text, or `null` when there is none. */
export function homeDocState(existing: string | null, expected: string): HomeDocsState {
  if (existing === null) return 'missing';
  if (existing === expected) return 'current';
  if (existing === INCLUDE_LINE) return 'stale';
  const line = firstLine(existing);
  return VERSION_LINE.test(line) && line !== firstLine(expected) ? 'stale' : 'edited';
}

const WORST: Readonly<Record<HomeDocsState, number>> = { current: 0, missing: 1, stale: 2, edited: 3 };

/** The worst state of the two files: an edit is what is said, and an upgrade before a missing file. */
export function homeDocsState(
  existing: Readonly<Record<HomeDocName, string | null>>,
  expected: HomeDocs,
): HomeDocsState {
  return HOME_DOC_NAMES.map((name) => homeDocState(existing[name], expected[name])).reduce<HomeDocsState>(
    (worst, state) => (WORST[state] > WORST[worst] ? state : worst),
    'current',
  );
}
