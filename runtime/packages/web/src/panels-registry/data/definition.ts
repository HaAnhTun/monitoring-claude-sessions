// The panel `caw.data` (ADR 0131): a table, a list or figures over one source of the monitor. Its whole spec is the config of
// the instance, so it has no fields. The permissions are the union of what the ten sources read; the config names one.
import type { PanelDefinitionInput } from '@mcs/shared/layout';

import type { PanelWebOptions } from '../types.ts';
import { definitionText } from './i18n.ts';

export const definition = {
  id: 'data',
  name: definitionText.name,
  description: definitionText.description,
  category: 'custom',
  icon: 'database',
  kind: 'builtin',
  size: { min: { w: 280, h: 160 }, preferred: { w: 480, h: 320 }, compactBelow: 420 },
  configKind: 'data',
  permissions: [
    'monitor.read.sessions',
    'monitor.read.events',
    'monitor.read.usage',
    'monitor.read.health',
    'monitor.read.work-items',
  ],
  api: 1,
  since: '4.1.0',
} as const satisfies PanelDefinitionInput;

export const web = { chrome: 'frame' } as const satisfies PanelWebOptions;
