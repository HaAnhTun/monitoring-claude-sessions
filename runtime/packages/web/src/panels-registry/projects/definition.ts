// The panel `caw.projects` (ADR 0124): the project list of the Workspace. Pure data: its only runtime import is the sibling
// `i18n.ts`. It owns `#project-list` and the `/` key, so a layout holds it once, and it is a way to start a session.
import type { PanelDefinitionInput } from '@mcs/shared/layout';

import type { PanelWebOptions } from '../types.ts';
import { definitionText } from './i18n.ts';

export const definition = {
  id: 'projects',
  name: definitionText.name,
  description: definitionText.description,
  category: 'sessions',
  icon: 'folder',
  kind: 'builtin',
  instances: 'single',
  sessionEntry: true,
  fields: [],
  permissions: [],
  // a task instance has no terminals, and so no list of them
  availability: { kinds: ['user'] },
  api: 1,
  since: '4.1.0',
} as const satisfies PanelDefinitionInput;

export const web = { chrome: 'bare', preview: 'inert' } as const satisfies PanelWebOptions;
