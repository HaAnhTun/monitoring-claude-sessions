import { EVENT_CATEGORIES, EVENT_KINDS, EVENT_SOURCES, TOOL_STATUSES } from '../../../api/entities.ts';
import {
  PAGE_EXCLUDED,
  enumField,
  excluded,
  fields,
  nullableFields,
  sessionIdField,
  type DataSourceDefinition,
} from '../source-types.ts';
import { DIR_RULE } from './query-rules.ts';

const SEVERITIES = ['info', 'warning', 'error'] as const;

export const EVENTS_SOURCE: DataSourceDefinition = {
  id: 'events',
  routeId: 'listEvents',
  dataClass: 'D2',
  title: 'the recent events',
  about: 'what happened in the sessions: prompts, tool calls, errors',
  collection: {
    path: 'items',
    rowKey: 'id',
    maxRows: 100,
    fields: [
      ...fields('id', 'id'),
      sessionIdField('sessionId'),
      ...fields('text', 'sessionLabel'),
      ...nullableFields('text', 'agentLabel'),
      ...fields('iso', 'at'),
      enumField('type', EVENT_KINDS),
      enumField('category', EVENT_CATEGORIES),
      enumField('severity', SEVERITIES),
      ...nullableFields('string', 'toolName'),
      enumField('toolStatus', TOOL_STATUSES, true),
      ...nullableFields('ms', 'durationMs'),
      ...fields('text', 'summary'),
      enumField('source', EVENT_SOURCES),
    ],
  },
  rootFields: [],
  // no `q` or `tool`: both need a session or a narrow window. `30d` and `all` are too wide for a panel that polls.
  query: {
    category: { type: 'list', values: EVENT_CATEGORIES, max: 8 },
    severity: { type: 'list', values: SEVERITIES, max: 3 },
    type: { type: 'list', values: EVENT_KINDS, max: 10 },
    range: { type: 'enum', values: ['1h', '6h', '24h', '7d'] },
    dir: DIR_RULE,
    // not the shared rule: this route returns 100 rows when the key is absent
    limit: { type: 'int', min: 1, max: 100, default: 100 },
  },
  excluded: [
    ...excluded(
      'internal id or ordering key',
      'items.seq',
      'items.key',
      'items.agentId',
      'items.toolUseId',
      'items.transcriptRef',
    ),
    ...excluded(
      'facts about the recording, not about the event',
      'items.atSource',
      'items.receivedAt',
      'items.sources',
      'items.hookEvent',
      'items.entryKind',
    ),
    ...excluded('free key and value detail of the record', 'items.details'),
    ...excluded('paging and scan data', 'scanCapped', 'newerCursor'),
    ...PAGE_EXCLUDED,
  ],
};
