// What a browser would report of a layout (ADR 0122), posted through the session route of a running app, for the tests of
// `layout verify`. The CLI cannot post one: it has no session.
import type { UserApi } from '@mcs/testkit';
import type { PanelReport, RenderReport } from '@mcs/shared/layout';
import { expect } from 'vitest';

export const TERMINAL_MOUNTED: PanelReport = { id: 'terminal', use: 'caw.terminal', status: 'mounted', attached: 1 };

/** A visible 1440x900 client that shows `layoutHash` with everything mounted, unless `over` says otherwise. */
export async function postReport(api: UserApi, layoutHash: string, over: Partial<RenderReport> = {}): Promise<void> {
  const report: RenderReport = {
    clientId: 'c-0123abcd',
    layoutHash,
    ok: true,
    visibility: 'visible',
    viewport: [1440, 900],
    panels: [TERMINAL_MOUNTED],
    ...over,
  };
  const reply = await api.post('/api/v3/layout/report', report);
  expect(reply.status).toBe(200);
}
