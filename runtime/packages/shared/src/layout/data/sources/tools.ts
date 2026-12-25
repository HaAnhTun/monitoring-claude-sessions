import { excluded, fields, nullableFields, type DataSourceDefinition } from '../source-types.ts';
import { RANGE_RULE, SHORT_LIMIT_RULE } from './query-rules.ts';

export const TOOLS_SOURCE: DataSourceDefinition = {
  id: 'tools',
  routeId: 'analyticsTools',
  dataClass: 'D1',
  title: 'the tool use figures',
  about: 'calls, outcomes and durations per tool or MCP server',
  collection: {
    path: 'items',
    // with `groupBy=mcpServer` the server name is here too
    rowKey: 'toolName',
    maxRows: 50,
    fields: [
      ...fields('string', 'toolName'),
      ...nullableFields('string', 'mcpServer'),
      ...fields('int', 'calls', 'succeeded', 'failed', 'denied', 'interrupted', 'pending', 'unknown'),
      ...nullableFields('pct', 'failurePct'),
      ...nullableFields('ms', 'medianDurationMs', 'maxDurationMs'),
    ],
  },
  rootFields: [],
  query: {
    groupBy: { type: 'enum', values: ['tool', 'mcpServer'] },
    range: RANGE_RULE,
    limit: SHORT_LIMIT_RULE,
  },
  excluded: excluded('about the request, not a figure', 'asOfSeq', 'window', 'sampled'),
};
