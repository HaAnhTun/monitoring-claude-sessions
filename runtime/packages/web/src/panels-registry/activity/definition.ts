// The panel `caw.activity` (ADR 0124): the newest events of the monitor. Pure data: its only runtime import is the sibling
// `i18n.ts`. The feed has no heading of its own, so the host draws the frame.
import type { PanelDefinitionInput } from '@mcs/shared/layout';

import type { PanelWebOptions } from '../types.ts';
import { definitionText } from './i18n.ts';

export const definition = {
  id: 'activity',
  name: definitionText.name,
  description: definitionText.description,
  category: 'monitoring',
  icon: 'activity',
  kind: 'builtin',
  size: { min: { w: 280, h: 160 }, preferred: { w: 420, h: 360 }, compactBelow: 360 },
  fields: [
    { key: 'onlyErrors', type: 'boolean', default: false, label: definitionText.onlyErrors },
    { key: 'limit', type: 'int', min: 3, max: 50, default: 10, label: definitionText.limit },
  ],
  permissions: ['monitor.read.events'],
  api: 1,
  since: '4.1.0',
} as const satisfies PanelDefinitionInput;

export const web = { chrome: 'frame' } as const satisfies PanelWebOptions;
