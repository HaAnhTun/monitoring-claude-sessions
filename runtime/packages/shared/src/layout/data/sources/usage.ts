import {
  excluded,
  fields,
  nullableFields,
  tokenFields,
  usageExcluded,
  type DataSourceDefinition,
} from '../source-types.ts';
import { RANGE_RULE, SHORT_LIMIT_RULE } from './query-rules.ts';

export const USAGE_SOURCE_DEFINITION: DataSourceDefinition = {
  id: 'usage',
  routeId: 'analyticsUsage',
  dataClass: 'D1',
  title: 'the token usage',
  about: 'tokens and estimated cost per model, and the totals',
  collection: {
    path: 'rows',
    rowKey: 'key',
    maxRows: 50,
    fields: [
      ...fields('string', 'key', 'label'),
      ...fields('int', 'sessions'),
      ...tokenFields('usage.'),
      ...nullableFields('number', 'cost.amount'),
    ],
  },
  rootFields: [
    ...tokenFields('totals.usage.'),
    ...fields('int', 'totals.sessions'),
    ...nullableFields('number', 'totals.cost.amount'),
    ...nullableFields('iso', 'window.from'),
    ...fields('iso', 'window.to'),
    ...fields('bool', 'rowsTruncated'),
  ],
  // only `model` and `none`: a session, project, work item or agent row would carry its label, which is D2
  query: {
    groupBy: { type: 'enum', values: ['model', 'none'] },
    range: RANGE_RULE,
    limit: SHORT_LIMIT_RULE,
    includeCost: { type: 'flag' },
  },
  excluded: [
    ...usageExcluded('rows.usage.'),
    ...usageExcluded('totals.usage.'),
    ...excluded(
      'how the estimate was priced',
      'rows.cost.currency',
      'rows.cost.basis',
      'rows.cost.pricedTokensPct',
      'rows.cost.unpricedModels',
      'totals.cost.currency',
      'totals.cost.basis',
      'totals.cost.pricedTokensPct',
      'totals.cost.unpricedModels',
      'cost',
    ),
    ...excluded('the fixed name of the totals row', 'totals.key', 'totals.label'),
    ...excluded('a second cost figure of the provider, not comparable with the estimate', 'reportedCost'),
    ...excluded('about the request, not a figure', 'asOfSeq', 'groupBy', 'source'),
  ],
};
