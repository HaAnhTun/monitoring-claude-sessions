// The built-in panels: one folder each (ADR 0124). This is the only file of the web package with `import.meta.glob`. The
// definitions are read at once, each `Panel.tsx` is a lazy chunk, and a folder that starts with `_` is no panel. A broken
// folder is a failure of `registry.contract.test.ts`; at run time it is left out and the others stay.
import { panelFolderName, panelTypeId, parsePanelDefinition, type Finding } from '@mcs/shared/layout';

import type { PanelModule, PanelRegistration, PanelRegistry, PanelWebOptions } from './types.ts';

export const REGISTRY_ERROR_CODES = [
  'registry_definition_missing',
  'registry_panel_missing',
  'registry_definition_invalid',
  'registry_folder_mismatch',
  'registry_duplicate_type',
  'registry_web_invalid',
] as const;
export type RegistryErrorCode = (typeof REGISTRY_ERROR_CODES)[number];

export class RegistryError extends Error {
  readonly code: RegistryErrorCode;
  readonly folder: string;
  readonly findings: readonly Finding[];
  constructor(code: RegistryErrorCode, folder: string, findings: readonly Finding[] = []) {
    super(`${code}: ${folder}`);
    this.name = 'RegistryError';
    this.code = code;
    this.folder = folder;
    this.findings = findings;
  }
}

type Modules = Readonly<Record<string, unknown>>;
type Loaders = Readonly<Record<string, () => Promise<unknown>>>;

const folderOf = (path: string): string => path.split('/')[1] ?? '';

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

const WEB_VALUES: Readonly<Record<string, readonly unknown[]>> = {
  chrome: ['frame', 'bare'],
  preview: ['live', 'inert', undefined],
};

function isWebOptions(value: unknown): value is PanelWebOptions {
  if (!isObject(value) || !('chrome' in value)) return false;
  return Object.entries(value).every(
    ([key, option]) => Object.hasOwn(WEB_VALUES, key) && WEB_VALUES[key]?.includes(option) === true,
  );
}

const isPanelModule = (value: unknown): value is PanelModule => isObject(value) && 'default' in value;

function registrationOf(folder: string, module: unknown, loader: () => Promise<unknown>): PanelRegistration {
  const exported: Readonly<Record<string, unknown>> = isObject(module) ? module : {};
  const parsed = parsePanelDefinition(exported['definition']);
  if (!parsed.ok) throw new RegistryError('registry_definition_invalid', folder, parsed.findings);
  const web = exported['web'];
  if (!isWebOptions(web)) throw new RegistryError('registry_web_invalid', folder);
  const load = async (): Promise<PanelModule> => {
    const loaded = await loader();
    if (!isPanelModule(loaded)) throw new Error(`panel module without a default export: ${folder}`);
    return loaded;
  };
  return { type: panelTypeId(parsed.definition), definition: parsed.definition, web, load };
}

/** The registry of the modules that the two globs give; throws `RegistryError` for the first broken folder. */
export function buildRegistry(definitions: Modules, panels: Loaders): PanelRegistry {
  const folders = [...new Set([...Object.keys(definitions), ...Object.keys(panels)].map(folderOf))].sort();
  const found = folders.map((folder) => {
    const path = `./${folder}/definition.ts`;
    if (!Object.hasOwn(definitions, path)) throw new RegistryError('registry_definition_missing', folder);
    const loader = panels[`./${folder}/Panel.tsx`];
    if (loader === undefined) throw new RegistryError('registry_panel_missing', folder);
    return { folder, entry: registrationOf(folder, definitions[path], loader) };
  });
  // the folder that carries the name of a type owns it; any other that claims the type is the one at fault
  const owners = new Set(
    found.filter(({ folder, entry }) => panelFolderName(entry.definition) === folder).map(({ entry }) => entry.type),
  );
  for (const { folder, entry } of found) {
    if (panelFolderName(entry.definition) === folder) continue;
    const code = owners.has(entry.type) ? 'registry_duplicate_type' : 'registry_folder_mismatch';
    throw new RegistryError(code, folder);
  }
  const byType = new Map(
    found
      .map(({ entry }) => entry)
      .sort((a, b) => (a.type < b.type ? -1 : 1))
      .map((entry) => [entry.type, entry]),
  );
  const list = [...byType.values()];
  return { get: (type) => byType.get(type), list: () => list };
}

export interface LoadedRegistry extends PanelRegistry {
  /** The folders that were left out, and why. */
  readonly dropped: readonly RegistryError[];
}

const without = <T>(modules: Readonly<Record<string, T>>, skip: ReadonlySet<string>): Record<string, T> =>
  Object.fromEntries(Object.entries(modules).filter(([path]) => !skip.has(folderOf(path))));

/** `buildRegistry` that leaves a broken folder out instead of failing: its panels then show a placeholder. */
export function loadRegistry(definitions: Modules, panels: Loaders): LoadedRegistry {
  const skip = new Set<string>();
  const dropped: RegistryError[] = [];
  for (;;) {
    try {
      return { ...buildRegistry(without(definitions, skip), without(panels, skip)), dropped };
    } catch (error) {
      if (!(error instanceof RegistryError) || skip.has(error.folder)) throw error;
      skip.add(error.folder);
      dropped.push(error);
    }
  }
}

export const registry: LoadedRegistry = loadRegistry(
  import.meta.glob(['./*/definition.ts', '!./_*/**'], { eager: true }),
  import.meta.glob(['./*/Panel.tsx', '!./_*/**']),
);
