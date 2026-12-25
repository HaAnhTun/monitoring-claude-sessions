// The verdict of `layout verify` (ADR 0129): what the browsers reported, judged against the applied layout or the expected
// one. The word is `evaluateReport` (ADR 0122), the one the app's own contracts give; this adds why, as a short list of
// problems, and whether another look could still change the answer. Pure: a report holds no user data, so neither does this.
import {
  REPORT_TTL_MS,
  behindTab,
  evaluateReport,
  matchHash,
  type ClientReport,
  type PanelCatalogue,
  type PanelReport,
  type ReportVerdict,
} from './layout-port.ts';

export const VERIFY_PROBLEM_CODES = [
  'hash_mismatch',
  'root_failed',
  'panel_error',
  'panel_unavailable',
  'panel_not_mounted',
  'still_loading',
  'terminal_unattached',
] as const;
export type VerifyProblemCode = (typeof VERIFY_PROBLEM_CODES)[number];

export interface VerifyProblem {
  readonly code: VerifyProblemCode;
  readonly panel: string | null;
  readonly message: string;
}

export interface VerdictInput {
  /** The hash of the applied layout. */
  readonly activeHash: string;
  /** The hash the browsers should show, or a prefix of it; without it the applied one. */
  readonly expect?: string | undefined;
  readonly clients: readonly ClientReport[];
  /** Says which panel types hold a terminal. */
  readonly catalogue: PanelCatalogue;
  /** The tab groups of the layout that is judged: a panel behind a tab is not mounted, and that is no problem. */
  readonly tabGroups?: readonly (readonly string[])[] | undefined;
}

export interface Verdict {
  readonly verdict: ReportVerdict;
  readonly problems: readonly VerifyProblem[];
  /** What was left out of the judgement; never a failure. */
  readonly notes: readonly string[];
  /** Another look would say the same: there is nothing to wait for. */
  readonly settled: boolean;
}

/** `evaluateReport` counts these and no other. */
const fresh = (client: ClientReport): boolean => client.ageSeconds * 1_000 <= REPORT_TTL_MS;
const counts = (client: ClientReport): boolean => client.visibility === 'visible' && fresh(client);

function panelProblem(panel: PanelReport, client: string, catalogue: PanelCatalogue): VerifyProblem | null {
  const problem = (code: VerifyProblemCode, what: string): VerifyProblem => ({
    code,
    panel: panel.id,
    message: `${what} on client ${client}`,
  });
  switch (panel.status) {
    case 'loading':
      return problem('still_loading', 'still loading');
    case 'error':
      return problem('panel_error', `failed (${panel.error?.code ?? 'no code'})`);
    case 'unavailable':
      return problem('panel_unavailable', 'is not available');
    case 'suspended':
    case 'inert':
      return problem('panel_not_mounted', `is ${panel.status}`);
    case 'mounted':
      return catalogue.get(panel.use)?.sessionClass === true && panel.attached !== 1
        ? problem('terminal_unattached', `has ${String(panel.attached ?? 0)} live sockets, not 1,`)
        : null;
  }
}

function problemsOf(
  client: ClientReport,
  expected: string,
  { catalogue, tabGroups = [] }: VerdictInput,
): VerifyProblem[] {
  // what another layout shows says nothing about this one
  if (!matchHash(client.layoutHash, expected)) {
    const message = `client ${client.clientId} shows another layout (${client.layoutHash.slice(0, 19)})`;
    return [{ code: 'hash_mismatch', panel: null, message }];
  }
  const root: VerifyProblem[] = client.ok
    ? []
    : [{ code: 'root_failed', panel: null, message: `client ${client.clientId} could not render the layout` }];
  const behind = behindTab(client.panels, tabGroups);
  const drawn = client.panels.filter((panel) => !behind.has(panel.id));
  return [...root, ...drawn.flatMap((panel) => panelProblem(panel, client.clientId, catalogue) ?? [])];
}

const ignored = (count: number, what: string): string[] =>
  count === 0 ? [] : [`${String(count)} ${what} client${count === 1 ? '' : 's'} ignored`];

export function verdictOf(input: VerdictInput): Verdict {
  const { activeHash, expect, clients, catalogue, tabGroups } = input;
  const expected = expect ?? activeHash;
  const verdict = evaluateReport({ clients: [...clients] }, { activeHash, expect, catalogue, tabGroups });
  const problems = clients.filter(counts).flatMap((client) => problemsOf(client, expected, input));
  const notes = [
    ...ignored(clients.filter((client) => client.visibility === 'hidden' && fresh(client)).length, 'hidden'),
    ...ignored(clients.filter((client) => !fresh(client)).length, 'stale'),
  ];
  const loading = problems.some((problem) => problem.code === 'still_loading');
  return { verdict, problems, notes, settled: verdict === 'ok' || (verdict === 'degraded' && !loading) };
}
