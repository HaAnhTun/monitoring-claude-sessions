// The fake browser of the agent audit (CAW-133, design G3 5.6): it reads `GET /layout` with its ETag and posts a render report
// with the cookie of a session, as the page does. The suite measures the agent and not the host, and it needs the failures a
// real page cannot be told to produce: a panel that crashed, a terminal that was mounted twice, a browser that is late or
// not there at all. What it reports otherwise follows the host: a panel behind a tab is not mounted.
import { layoutRoutes, routeUrl } from '@mcs/shared';
import {
  LayoutDocumentSchema,
  LayoutHashSchema,
  placedIds,
  walkNodes,
  type LayoutDocument,
  type PanelReport,
  type RenderReport,
} from '@mcs/shared/layout';
import { z } from 'zod';

import type { AppApi } from './person.ts';
import type { Fault } from './tasks.ts';
import { THRESHOLDS } from './thresholds.ts';

const TERMINAL = 'caw.terminal';
const CLIENT_ID = 'c-eval0001';
const VIEWPORT: [number, number] = [1440, 900];

/** The ids that are placed behind the active item of their tab group. */
export function behindTabs(doc: LayoutDocument): ReadonlySet<string> {
  return new Set(
    walkNodes(doc.root).flatMap(({ node }) =>
      node.type === 'tabs' ? node.items.filter((id) => id !== node.active) : [],
    ),
  );
}

/** One entry per placed panel, as a page with this fault would report it. */
export function reportPanels(doc: LayoutDocument, fault: Fault): PanelReport[] {
  const hidden = behindTabs(doc);
  const ids = placedIds(doc.root);
  const useOf = (id: string): string => doc.panels[id]?.use ?? '';
  const crashed = fault === 'panel-error' ? ids.find((id) => !hidden.has(id) && useOf(id) !== TERMINAL) : undefined;
  return ids.map((id) => {
    const use = useOf(id);
    const behind = hidden.has(id);
    const sockets = behind ? 0 : fault === 'remount' ? 2 : 1;
    const terminal = use === TERMINAL ? { attached: sockets } : {};
    if (id === crashed) return { id, use, status: 'error', error: { code: 'panel_crashed', count: 1 } };
    return { id, use, status: behind ? 'suspended' : 'mounted', ...terminal };
  });
}

const ServedSchema = z.object({ enabled: z.boolean(), hash: LayoutHashSchema, document: LayoutDocumentSchema });

export interface FakeBrowserOptions {
  readonly api: AppApi;
  readonly fault: Fault;
  readonly clock: () => number;
  /** `late`: how long after it saw a new layout it reports it. */
  readonly lateMs?: number;
}

export function createFakeBrowser({ api, fault, clock, lateMs = THRESHOLDS.lateBrowserMs }: FakeBrowserOptions) {
  let served: z.output<typeof ServedSchema> | null = null;
  let etag: string | null = null;
  let changedAt = 0;
  let posted: { hash: string; at: number } | null = null;

  async function read(): Promise<void> {
    const reply = await api.get(routeUrl(layoutRoutes.layoutGet), etag === null ? {} : { 'If-None-Match': etag });
    if (reply.status === 304) return;
    if (reply.status !== 200) throw new Error(`the fake browser got ${String(reply.status)} for the layout`);
    const next = ServedSchema.parse(reply.json);
    if (next.hash !== served?.hash) changedAt = clock();
    served = next;
    etag = reply.headers?.['etag'] ?? null;
  }

  return {
    async tick(): Promise<void> {
      if (fault === 'absent') return;
      await read();
      if (served?.enabled !== true) return;
      const now = clock();
      if (fault === 'late' && now - changedAt < lateMs) return;
      if (posted?.hash === served.hash && now - posted.at < THRESHOLDS.reportRefreshMs) return;
      const report: RenderReport = {
        clientId: CLIENT_ID,
        layoutHash: served.hash,
        ok: true,
        visibility: 'visible',
        viewport: VIEWPORT,
        panels: reportPanels(served.document, fault),
      };
      const reply = await api.post(routeUrl(layoutRoutes.layoutReportPost), report);
      if (reply.status !== 200) throw new Error(`the report was answered with ${String(reply.status)}`);
      posted = { hash: served.hash, at: now };
    },
  };
}
