// What a browser says it rendered, and the verdict on it (ADR 0122). A report holds ids, types, states, counts and codes,
// never a message, a title, a path or a session name. It is what a client claims: `ok: true` cannot be checked.
import { z } from 'zod';

import type { PanelCatalogue } from './catalogue.ts';
import { FINDING_CODE_NAMES } from './findings.ts';
import { ClientIdSchema, LayoutHashSchema, PanelInstanceIdSchema, PanelTypeIdSchema, matchHash } from './ids.ts';
import { MAX_PANELS, NARROW_MAX_WIDTH_PX, REPORT_MAX_CLIENTS, REPORT_TTL_MS } from './limits.ts';

export const PANEL_REPORT_STATUSES = ['loading', 'mounted', 'error', 'unavailable', 'suspended', 'inert'] as const;
export type PanelReportStatus = (typeof PANEL_REPORT_STATUSES)[number];

/** The finding codes, and what only the host of the panels can say. */
export const PANEL_REPORT_ERROR_CODES = [
  ...FINDING_CODE_NAMES,
  'panel_crashed',
  'panel_crash_loop',
  'panel_off',
] as const;
export type PanelReportErrorCode = (typeof PANEL_REPORT_ERROR_CODES)[number];

const COUNT_MAX = 1_000;
const VIEWPORT_MAX_PX = 100_000;

const PanelReportSchema = z.strictObject({
  id: PanelInstanceIdSchema,
  use: PanelTypeIdSchema,
  status: z.enum(PANEL_REPORT_STATUSES),
  /** A session-class panel: the live sockets of its terminal view on this client, now. */
  attached: z.int().min(0).max(COUNT_MAX).optional(),
  error: z.strictObject({ code: z.enum(PANEL_REPORT_ERROR_CODES), count: z.int().min(1).max(COUNT_MAX) }).optional(),
});
export type PanelReport = z.infer<typeof PanelReportSchema>;

const viewportPx = z.int().min(0).max(VIEWPORT_MAX_PX);

const reportShape = {
  clientId: ClientIdSchema,
  layoutHash: LayoutHashSchema,
  /** False: the page could not render the document at all and fell back. */
  ok: z.boolean(),
  /** A hidden tab is throttled and may lag behind. */
  visibility: z.enum(['visible', 'hidden']),
  viewport: z.tuple([viewportPx, viewportPx]),
  panels: z.array(PanelReportSchema).max(MAX_PANELS),
};

export const RenderReportSchema = z.strictObject(reportShape).meta({ id: 'RenderReport' });
export type RenderReport = z.infer<typeof RenderReportSchema>;

/** The newest report of a client, with how old it is. */
export const ClientReportSchema = z.strictObject({ ...reportShape, ageSeconds: z.int().min(0) });
export type ClientReport = z.infer<typeof ClientReportSchema>;

export const ReportSummarySchema = z.strictObject({
  clients: z.array(ClientReportSchema).max(REPORT_MAX_CLIENTS),
});
export type ReportSummary = z.infer<typeof ReportSummarySchema>;

export type ReportVerdict = 'ok' | 'degraded' | 'mismatch' | 'no_client';

/**
 * The panels of one report that are behind a tab, so not mounted by design (ADR 0125): suspended without an error, in a tab
 * group of which the page drew another panel. Which tab that is, is the person's choice and not the document's. A narrow
 * window shows the whole layout as one tab group, whatever the groups of the document say.
 */
export function behindTab(
  { panels, viewport }: Pick<RenderReport, 'panels' | 'viewport'>,
  tabGroups: readonly (readonly string[])[],
): ReadonlySet<string> {
  const waiting = new Set<string>();
  const drawn = new Set<string>();
  for (const { id, status, error } of panels) {
    if (status !== 'suspended') drawn.add(id);
    else if (error === undefined) waiting.add(id);
  }
  const shown = viewport[0] <= NARROW_MAX_WIDTH_PX ? [panels.map((panel) => panel.id)] : tabGroups;
  const groups = shown.filter((group) => group.some((id) => drawn.has(id)));
  return new Set(groups.flatMap((group) => group.filter((id) => waiting.has(id))));
}

export interface EvaluateReportOptions {
  /** The hash of the applied layout. */
  readonly activeHash: string;
  /** The hash the clients should show, or a prefix of at least 12 digits; without it the applied one. */
  readonly expect?: string | undefined;
  /** Says which panel types are session-class. */
  readonly catalogue: PanelCatalogue;
  /** The tab groups of the layout that is judged; without them every panel has to be mounted. */
  readonly tabGroups?: readonly (readonly string[])[] | undefined;
}

/**
 * Only visible clients with a fresh report count: none gives `no_client`. `mismatch`: one shows another layout, or a
 * mounted session-class panel has not exactly one socket. `degraded`: a page fell back, or a panel that is not behind a tab
 * is not mounted.
 */
export function evaluateReport(summary: ReportSummary, options: EvaluateReportOptions): ReportVerdict {
  const counted = summary.clients.filter(
    (client) => client.visibility === 'visible' && client.ageSeconds * 1_000 <= REPORT_TTL_MS,
  );
  if (counted.length === 0) return 'no_client';
  const expected = options.expect ?? options.activeHash;
  if (counted.some((client) => !matchHash(client.layoutHash, expected))) return 'mismatch';
  const panels = counted.flatMap((client) => client.panels);
  const unattached = panels.some(
    (panel) =>
      panel.status === 'mounted' && options.catalogue.get(panel.use)?.sessionClass === true && panel.attached !== 1,
  );
  if (unattached) return 'mismatch';
  const whole = counted.every((client) => {
    const behind = behindTab(client, options.tabGroups ?? []);
    return client.ok && client.panels.every((panel) => panel.status === 'mounted' || behind.has(panel.id));
  });
  return whole ? 'ok' : 'degraded';
}
