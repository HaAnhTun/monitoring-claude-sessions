// Copy this folder to `panels-registry/<name>/` and change it (see ../README.md). Pure data: Node loads this file through
// type stripping to build the catalogue, so its only runtime import is the sibling `i18n.ts`.
import type { PanelDefinitionInput } from '@mcs/shared/layout';

import type { PanelWebOptions } from '../types.ts';
import { definitionText } from './i18n.ts';

export const definition = {
  id: 'template',
  name: definitionText.name,
  description: definitionText.description,
  category: 'custom',
  icon: 'layers',
  kind: 'builtin',
  size: { min: { w: 240, h: 120 }, preferred: { w: 360, h: 240 }, compactBelow: 320 },
  fields: [{ key: 'rows', type: 'int', min: 1, max: 50, default: 8, label: definitionText.rows }],
  permissions: [],
  api: 1,
  since: '4.1.0',
} as const satisfies PanelDefinitionInput;

export const web = { chrome: 'frame' } as const satisfies PanelWebOptions;
