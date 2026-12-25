import { enumField, excluded, fields, type DataSourceDefinition } from '../source-types.ts';
import { RANGE_RULE } from './query-rules.ts';

export const USAGE_SERIES_SOURCE: DataSourceDefinition = {
  id: 'usage-series',
  routeId: 'analyticsSeries',
  dataClass: 'D1',
  title: 'the token usage over time',
  about: 'tokens per hour or per day',
  collection: {
    path: 'points',
    rowKey: 'start',
    maxRows: 200,
    fields: [
      ...fields('iso', 'start'),
      ...fields('tokens', 'input', 'output', 'cacheCreation', 'cacheRead'),
      ...fields('int', 'messages'),
      enumField('completeness', ['complete', 'partial']),
    ],
  },
  rootFields: [],
  // `groupBy` is not offered: the route's default, `none`, gives one series
  query: {
    bucket: { type: 'enum', values: ['hour', 'day'] },
    range: RANGE_RULE,
    tzOffsetMinutes: { type: 'int', min: -840, max: 840 },
  },
  excluded: [
    ...excluded('one series per model, which a panel does not ask for', 'series'),
    ...excluded('about the request, not a figure', 'asOfSeq', 'bucket', 'tzOffsetMinutes', 'window'),
  ],
};
