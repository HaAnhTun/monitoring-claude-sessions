import { AGENT_KINDS } from '../../../api/entities.ts';
import { AGENT_SORTS } from '../../../api/filters.ts';
import {
  PAGE_EXCLUDED,
  enumField,
  excluded,
  fields,
  nullableFields,
  sessionIdField,
  stateExcluded,
  stateFields,
  tokenFields,
  usageExcluded,
  type DataSourceDefinition,
} from '../source-types.ts';
import { DIR_RULE, LIMIT_RULE, RANGE_RULE, SEARCH_RULE, STATE_RULE } from './query-rules.ts';

export const AGENTS_SOURCE: DataSourceDefinition = {
  id: 'agents',
  routeId: 'listAgents',
  dataClass: 'D2',
  title: 'the list of agents',
  about: 'main agents, subagents and workflow agents with their state and tokens',
  collection: {
    path: 'items',
    rowKey: 'id',
    maxRows: 100,
    fields: [
      ...fields('id', 'id'),
      sessionIdField('sessionId'),
      ...fields('text', 'label'),
      enumField('kind', AGENT_KINDS),
      ...fields('int', 'depth', 'toolCallCount', 'errorCount'),
      ...nullableFields('string', 'agentType', 'model'),
      ...fields('iso', 'startedAt', 'lastActivityAt'),
      ...nullableFields('iso', 'endedAt'),
      ...stateFields('state.'),
      ...tokenFields('usage.'),
      ...nullableFields('text', 'workflow.name'),
      ...nullableFields('string', 'workflow.phase'),
      enumField('requestShape', ['foreground', 'background'], true),
    ],
  },
  rootFields: [],
  query: {
    state: STATE_RULE,
    kind: { type: 'list', values: AGENT_KINDS, max: 5 },
    hasErrors: { type: 'flag' },
    range: RANGE_RULE,
    sort: { type: 'enum', values: AGENT_SORTS },
    dir: DIR_RULE,
    limit: LIMIT_RULE,
    includeInternal: { type: 'flag' },
    q: SEARCH_RULE,
  },
  excluded: [
    ...excluded('internal id or ordering key', 'items.seq', 'items.parentAgentId', 'items.parentToolUseId'),
    ...excluded(
      "the run of the workflow; the agent's own state is read",
      'items.workflow.runId',
      'items.workflow.state',
    ),
    ...excluded('size of the transcript file', 'items.transcript'),
    ...usageExcluded('items.usage.'),
    ...stateExcluded('items.state.'),
    ...PAGE_EXCLUDED,
  ],
};
