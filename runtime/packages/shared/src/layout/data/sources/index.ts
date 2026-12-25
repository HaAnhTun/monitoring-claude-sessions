// The ten sources a data panel can read (ADR 0131), one file each.
import type { DataSourceDefinition, DataSourceId } from '../source-types.ts';
import { AGENTS_SOURCE } from './agents.ts';
import { ALERTS_SOURCE } from './alerts.ts';
import { EVENTS_SOURCE } from './events.ts';
import { HEALTH_SOURCE } from './health.ts';
import { OVERVIEW_SOURCE } from './overview.ts';
import { SESSIONS_SOURCE } from './sessions.ts';
import { TOOLS_SOURCE } from './tools.ts';
import { USAGE_SERIES_SOURCE } from './usage-series.ts';
import { USAGE_SOURCE_DEFINITION } from './usage.ts';
import { WORK_ITEMS_SOURCE } from './work-items.ts';

export const DATA_SOURCES: Readonly<Record<DataSourceId, DataSourceDefinition>> = {
  sessions: SESSIONS_SOURCE,
  agents: AGENTS_SOURCE,
  events: EVENTS_SOURCE,
  'work-items': WORK_ITEMS_SOURCE,
  usage: USAGE_SOURCE_DEFINITION,
  'usage-series': USAGE_SERIES_SOURCE,
  tools: TOOLS_SOURCE,
  overview: OVERVIEW_SOURCE,
  health: HEALTH_SOURCE,
  alerts: ALERTS_SOURCE,
};
