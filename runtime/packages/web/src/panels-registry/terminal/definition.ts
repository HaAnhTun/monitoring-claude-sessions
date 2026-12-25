// The panel `caw.terminal` (ADR 0124): a live terminal. Pure data: its only runtime import is the sibling `i18n.ts`. The config
// names no session, folder or command: it follows the selection, or a slot that the person binds at run time (invariant I2).
// The minimum width is `TERMINAL_MIN_WIDTH_PX` of the layout rules.
import type { PanelDefinitionInput } from '@mcs/shared/layout';

import type { PanelWebOptions } from '../types.ts';
import { definitionText } from './i18n.ts';

export const definition = {
  id: 'terminal',
  name: definitionText.name,
  description: definitionText.description,
  category: 'terminal',
  icon: 'terminal',
  kind: 'builtin',
  instances: 'many',
  sessionClass: true,
  size: { min: { w: 600, h: 240 }, preferred: { w: 800, h: 480 }, compactBelow: 600 },
  fields: [
    {
      key: 'bind',
      type: 'enum',
      label: definitionText.bind,
      options: [
        { value: 'selected', label: definitionText.bindSelected },
        { value: 'slot', label: definitionText.bindSlot },
      ],
      default: 'selected',
    },
    {
      key: 'slot',
      type: 'string',
      label: definitionText.slot,
      pattern: '^[a-z][a-z0-9-]{0,15}$',
      required: true,
      showWhen: { key: 'bind', equals: 'slot' },
    },
  ],
  permissions: [],
  availability: { kinds: ['user'] },
  api: 1,
  since: '4.1.0',
} as const satisfies PanelDefinitionInput;

export const web = { chrome: 'bare', preview: 'inert' } as const satisfies PanelWebOptions;
