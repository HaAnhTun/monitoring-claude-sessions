import { BOARD_STATES, WORK_ITEM_SOURCES } from '../../../api/entities.ts';
import {
  enumField,
  excluded,
  fields,
  nullableFields,
  tokenFields,
  usageExcluded,
  type DataSourceDefinition,
} from '../source-types.ts';
import { SEARCH_RULE } from './query-rules.ts';

export const WORK_ITEMS_SOURCE: DataSourceDefinition = {
  id: 'work-items',
  routeId: 'workItemBoard',
  dataClass: 'D2',
  title: 'the work item board',
  about: 'pieces of work with their board state and sessions',
  collection: {
    path: 'items',
    rowKey: 'id',
    maxRows: 100,
    fields: [
      ...fields('id', 'id'),
      ...fields('text', 'title'),
      enumField('state', BOARD_STATES),
      enumField('source', WORK_ITEM_SOURCES),
      ...fields('string', 'boardReason'),
      ...fields('int', 'sessionCount'),
      ...fields('iso', 'since'),
      ...nullableFields('iso', 'lastActivityAt'),
      ...tokenFields('usage.', ['total']),
    ],
  },
  rootFields: [],
  query: {
    state: { type: 'list', values: BOARD_STATES, max: 6 },
    q: SEARCH_RULE,
  },
  excluded: [
    ...excluded('internal id or ordering key', 'items.key', 'items.seq', 'items.rule', 'items.sessionIds'),
    ...excluded('one line of text per member session', 'items.evidence'),
    ...excluded(
      'the other counts; the total is read',
      'items.usage.input',
      'items.usage.output',
      'items.usage.cacheCreation',
      'items.usage.cacheRead',
    ),
    ...usageExcluded('items.usage.'),
    ...excluded('about the board, read by the panel itself', 'asOfSeq', 'derivation', 'truncated'),
  ],
};
