// The built-in layouts, read only.
import { LAYOUT_SCHEMA_ID, type LayoutDocument } from './document.ts';

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

/** The project list on the left, one terminal that follows the selection. */
export const DEFAULT_LAYOUT: LayoutDocument = deepFreeze<LayoutDocument>({
  schema: LAYOUT_SCHEMA_ID,
  id: 'default',
  title: { en: 'Projects and terminal' },
  narrow: 'tabs',
  root: {
    type: 'split',
    dir: 'row',
    children: [
      { size: { px: 320 }, min: { px: 240 }, node: { type: 'panel', id: 'projects' } },
      { size: { weight: 1 }, node: { type: 'panel', id: 'terminal' } },
    ],
  },
  panels: {
    projects: { use: 'caw.projects', config: {} },
    terminal: { use: 'caw.terminal', config: { bind: 'selected' } },
  },
});

export const BUILTIN_LAYOUTS: readonly LayoutDocument[] = deepFreeze([DEFAULT_LAYOUT]);

export function isBuiltinLayoutId(id: string): boolean {
  return BUILTIN_LAYOUTS.some((layout) => layout.id === id);
}
