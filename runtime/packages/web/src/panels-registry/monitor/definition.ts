// The panel `caw.monitor` (ADR 0124): the Claude sessions in the chosen states. Pure data: its only runtime import is the
// sibling `i18n.ts`. The default states and rows are those of "Running now" on the Overview; the test of the panel holds them.
import type { PanelDefinitionInput } from '@mcs/shared/layout';

import type { PanelWebOptions } from '../types.ts';
import { definitionText } from './i18n.ts';

export const definition = {
  id: 'monitor',
  name: definitionText.name,
  description: definitionText.description,
  category: 'sessions',
  icon: 'sessions',
  kind: 'builtin',
  size: { min: { w: 320, h: 160 }, preferred: { w: 480, h: 320 }, compactBelow: 420 },
  fields: [
    {
      key: 'states',
      type: 'state-filter',
      label: definitionText.states,
      default: ['running', 'working', 'waiting_tool', 'waiting_agent'],
    },
    { key: 'limit', type: 'int', min: 1, max: 50, default: 8, label: definitionText.limit },
  ],
  permissions: ['monitor.read.sessions'],
  api: 1,
  since: '4.1.0',
} as const satisfies PanelDefinitionInput;

export const web = { chrome: 'bare' } as const satisfies PanelWebOptions;
