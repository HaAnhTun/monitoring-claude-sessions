// Four configs of a `caw.data` panel that work as they are (ADR 0131): what a person or an agent copies and changes. The
// documents for agents are generated from them.
import type { z } from 'zod';

import type { DataPanelConfigSchema } from './config.ts';

export interface ExampleDataPanel {
  readonly id: string;
  /** As a layout writes it, without the defaults. */
  readonly config: z.input<typeof DataPanelConfigSchema>;
}

export const EXAMPLE_DATA_PANELS: readonly ExampleDataPanel[] = [
  {
    id: 'agents-table',
    config: {
      source: 'agents',
      query: { state: 'active', limit: 20 },
      view: {
        kind: 'table',
        columns: [
          { field: 'label', render: 'text', title: 'Agent', link: { session: 'sessionId' } },
          { field: 'kind', render: 'badge', title: 'Kind' },
          { field: 'state.state', render: 'state', title: 'State' },
          { field: 'lastActivityAt', render: 'relative-time', title: 'Last activity' },
          { field: 'usage.total', render: 'tokens', title: 'Tokens' },
        ],
      },
      empty: 'No agent is active',
    },
  },
  {
    id: 'usage-stats',
    config: {
      source: 'usage',
      query: { range: '24h', groupBy: 'model' },
      refreshSeconds: 60,
      view: {
        kind: 'stats',
        tiles: [
          { label: 'Tokens', value: { agg: 'value', field: 'totals.usage.total' }, render: 'tokens' },
          { label: 'Output tokens', value: { agg: 'value', field: 'totals.usage.output' }, render: 'tokens' },
          { label: 'Sessions', value: { agg: 'value', field: 'totals.sessions' }, render: 'number' },
          { label: 'Models', value: { agg: 'count' }, render: 'number' },
        ],
      },
    },
  },
  {
    id: 'waiting-list',
    config: {
      source: 'sessions',
      query: { state: ['waiting_input', 'waiting_tool'], sort: 'lastActivity', dir: 'desc', limit: 20 },
      view: {
        kind: 'list',
        primary: { field: 'label', render: 'text', link: { session: 'id' } },
        secondary: { field: 'projectLabel', render: 'text' },
        meta: { field: 'lastActivityAt', render: 'relative-time' },
        badge: { field: 'state.state', render: 'state' },
      },
      empty: 'Nothing is waiting',
    },
  },
  {
    id: 'errors-list',
    config: {
      source: 'events',
      query: { severity: 'error', range: '24h', limit: 30 },
      view: {
        kind: 'list',
        primary: { field: 'summary', render: 'text', maxChars: 120 },
        secondary: { field: 'sessionLabel', render: 'text', link: { session: 'sessionId' } },
        meta: { field: 'at', render: 'relative-time' },
        badge: { field: 'toolName', render: 'badge' },
      },
      empty: 'No error in the last day',
    },
  },
];
