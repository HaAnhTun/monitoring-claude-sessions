// The panel `caw.health` (ADR 0124): the health cards of Settings. Pure data: its only runtime import is the sibling `i18n.ts`.
import type { PanelDefinitionInput } from '@mcs/shared/layout';

import type { PanelWebOptions } from '../types.ts';
import { definitionText } from './i18n.ts';

export const definition = {
  id: 'health',
  name: definitionText.name,
  description: definitionText.description,
  category: 'system',
  icon: 'activity',
  kind: 'builtin',
  size: { min: { w: 320, h: 240 }, preferred: { w: 640, h: 480 }, compactBelow: 480 },
  fields: [],
  permissions: ['monitor.read.health'],
  api: 1,
  since: '4.1.0',
} as const satisfies PanelDefinitionInput;

export const web = { chrome: 'frame' } as const satisfies PanelWebOptions;
