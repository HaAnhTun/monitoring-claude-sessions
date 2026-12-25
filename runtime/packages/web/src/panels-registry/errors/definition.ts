// The panel `caw.errors` (ADR 0124): the newest problem events. Pure data: its only runtime import is the sibling `i18n.ts`.
// `limit` ends at the number of errors that `GET /overview` sends; the test of the panel holds the two equal.
import type { PanelDefinitionInput } from '@mcs/shared/layout';

import type { PanelWebOptions } from '../types.ts';
import { definitionText } from './i18n.ts';

export const definition = {
  id: 'errors',
  name: definitionText.name,
  description: definitionText.description,
  category: 'monitoring',
  icon: 'alert',
  kind: 'builtin',
  size: { min: { w: 280, h: 160 }, preferred: { w: 420, h: 280 }, compactBelow: 360 },
  fields: [{ key: 'limit', type: 'int', min: 1, max: 10, default: 5, label: definitionText.limit }],
  permissions: ['monitor.read.events'],
  api: 1,
  since: '4.1.0',
} as const satisfies PanelDefinitionInput;

export const web = { chrome: 'bare' } as const satisfies PanelWebOptions;
