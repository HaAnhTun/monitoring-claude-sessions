import { ALERT_RULE_KINDS } from '../../../api/entities.ts';
import {
  PAGE_EXCLUDED,
  enumField,
  excluded,
  fields,
  nullableFields,
  type DataSourceDefinition,
} from '../source-types.ts';
import { SHORT_LIMIT_RULE } from './query-rules.ts';

const STATUSES = ['open', 'resolved'] as const;
const SEVERITIES = ['warning', 'critical'] as const;

export const ALERTS_SOURCE: DataSourceDefinition = {
  id: 'alerts',
  routeId: 'listAlerts',
  dataClass: 'D1',
  title: 'the list of alerts',
  about: 'alerts of the monitor with a fixed sentence as title; open ones unless status says more',
  collection: {
    path: 'items',
    rowKey: 'id',
    maxRows: 50,
    fields: [
      ...fields('id', 'id'),
      enumField('rule', ALERT_RULE_KINDS),
      enumField('severity', SEVERITIES),
      enumField('status', STATUSES),
      ...fields('string', 'title'),
      ...fields('iso', 'since', 'lastFiredAt'),
      ...fields('int', 'fireCount'),
      ...nullableFields('iso', 'resolvedAt'),
    ],
  },
  rootFields: [],
  query: {
    status: { type: 'list', values: STATUSES, max: 2 },
    severity: { type: 'list', values: SEVERITIES, max: 2 },
    rule: { type: 'list', values: ALERT_RULE_KINDS, max: 8 },
    limit: SHORT_LIMIT_RULE,
  },
  excluded: [
    ...excluded(
      'internal id or ordering key',
      'items.seq',
      'items.ruleId',
      'items.scope',
      'items.sessionId',
      'items.resolvedReason',
    ),
    ...excluded('free key and value detail of the alert', 'items.detail'),
    ...PAGE_EXCLUDED,
  ],
};
