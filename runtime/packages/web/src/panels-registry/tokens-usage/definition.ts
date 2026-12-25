// The panel `caw.tokens.usage` (ADR 0124): the usage trend of the Analytics page over the range of the instance. Pure data: its
// only runtime import is the sibling `i18n.ts`. It has no grouping: the series chart has none.
import type { PanelDefinitionInput } from '@mcs/shared/layout';

import type { PanelWebOptions } from '../types.ts';
import { definitionText } from './i18n.ts';

export const definition = {
  id: 'tokens.usage',
  name: definitionText.name,
  description: definitionText.description,
  category: 'analytics',
  icon: 'analytics',
  kind: 'builtin',
  size: { min: { w: 320, h: 240 }, preferred: { w: 640, h: 480 }, compactBelow: 480 },
  fields: [{ key: 'range', type: 'range', label: definitionText.range, default: '24h' }],
  permissions: ['monitor.read.usage'],
  api: 1,
  since: '4.1.0',
} as const satisfies PanelDefinitionInput;

export const web = { chrome: 'bare' } as const satisfies PanelWebOptions;
