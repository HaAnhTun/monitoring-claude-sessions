import { enumField, excluded, fields, nullableFields, type DataSourceDefinition } from '../source-types.ts';
import { RANGE_RULE } from './query-rules.ts';

export const OVERVIEW_SOURCE: DataSourceDefinition = {
  id: 'overview',
  routeId: 'overview',
  dataClass: 'D1',
  title: 'the overview figures',
  about: 'the headline metrics (row keys such as sessions.active) and the alert counts',
  collection: {
    path: 'metrics',
    rowKey: 'key',
    maxRows: 20,
    fields: [
      ...fields('string', 'key', 'label'),
      ...nullableFields('number', 'value'),
      enumField('unit', ['count', 'tokens', 'ms', 'bytes', 'currency']),
      ...fields('iso', 'asOf'),
    ],
  },
  rootFields: [...fields('int', 'alerts.open', 'alerts.critical'), ...fields('iso', 'generatedAt')],
  query: { range: RANGE_RULE },
  excluded: [
    ...excluded(
      'explanations of a metric and its link',
      'metrics.currency',
      'metrics.source',
      'metrics.rule',
      'metrics.completeness',
      'metrics.link',
    ),
    ...excluded('event text: the events source reads it', 'recentActivity', 'recentErrors'),
    ...excluded('alert rows: the alerts source reads them', 'alerts.items'),
    ...excluded('about the request, not a figure', 'asOfSeq', 'window'),
  ],
};
