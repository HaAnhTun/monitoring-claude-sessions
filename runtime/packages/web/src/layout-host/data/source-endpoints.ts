// The web endpoint of each source of a data panel (ADR 0132). The compiler checks that no source is left out;
// `resolve-query.test.ts` checks that each name leads to the route of the source table.
import type { DataSourceId } from '@mcs/shared/layout';

import type { EndpointName } from '../../data/endpoints.ts';

export const SOURCE_ENDPOINTS = {
  sessions: 'sessions',
  agents: 'instanceAgents',
  events: 'activity',
  'work-items': 'workItems',
  usage: 'analyticsUsage',
  'usage-series': 'analyticsSeries',
  tools: 'analyticsTools',
  overview: 'overview',
  health: 'health',
  alerts: 'alerts',
} as const satisfies Record<DataSourceId, EndpointName>;
