// The panel `caw.tasks` (ADR 0124): the work-item board with the columns of the instance. Pure data: its only runtime import is
// the sibling `i18n.ts`. The options are the states of the board; the test of the panel holds them.
import type { PanelDefinitionInput } from '@mcs/shared/layout';

import type { PanelWebOptions } from '../types.ts';
import { definitionText } from './i18n.ts';

export const definition = {
  id: 'tasks',
  name: definitionText.name,
  description: definitionText.description,
  category: 'tools',
  icon: 'tasks',
  kind: 'builtin',
  size: { min: { w: 320, h: 240 }, preferred: { w: 960, h: 480 }, compactBelow: 640 },
  fields: [
    {
      key: 'states',
      type: 'multi-enum',
      label: definitionText.states,
      options: [
        { value: 'working', label: definitionText.working },
        { value: 'waiting', label: definitionText.waiting },
        { value: 'completed', label: definitionText.completed },
        { value: 'failed', label: definitionText.failed },
        { value: 'stale', label: definitionText.stale },
        { value: 'unknown', label: definitionText.unknown },
      ],
      default: ['working', 'waiting', 'completed', 'failed', 'stale', 'unknown'],
    },
  ],
  permissions: ['monitor.read.work-items'],
  api: 1,
  since: '4.1.0',
} as const satisfies PanelDefinitionInput;

export const web = { chrome: 'frame' } as const satisfies PanelWebOptions;
