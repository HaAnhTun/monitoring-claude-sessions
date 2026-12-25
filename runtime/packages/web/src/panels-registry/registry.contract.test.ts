// LH-02 and LH-03 (ADR 0124): the error codes of `buildRegistry`, the four files of a panel folder, and the equality of the
// registry of the web app with the generated catalogue that the engine reads.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { BUILTIN_PANELS, PANEL_ICON_NAMES, panelTypeId, parsePanelDefinition } from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { isIconName } from '../components/icons.ts';
import * as templateDefinition from './_template/definition.ts';
import {
  REGISTRY_ERROR_CODES,
  RegistryError,
  buildRegistry,
  loadRegistry,
  registry,
  type RegistryErrorCode,
} from './registry.ts';
import type { PanelModule } from './types.ts';

const HERE = import.meta.dirname;
const FOLDERS = readdirSync(HERE, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

const Panel = (): null => null;
const loader = (): Promise<PanelModule> => Promise.resolve({ default: Panel });

/** A definition module of the folder `folder`, as the glob of the registry would give it. */
function moduleOf(id: string, more: Record<string, unknown> = {}, web: unknown = { chrome: 'bare' }): unknown {
  return { definition: { ...templateDefinition.definition, id, ...more }, web };
}

function maps(folders: Record<string, unknown>) {
  const definitions: Record<string, unknown> = {};
  const panels: Record<string, () => Promise<unknown>> = {};
  for (const [folder, module] of Object.entries(folders)) {
    definitions[`./${folder}/definition.ts`] = module;
    panels[`./${folder}/Panel.tsx`] = loader;
  }
  return { definitions, panels };
}

function failure(definitions: Record<string, unknown>, panels: Record<string, () => Promise<unknown>>): unknown[] {
  try {
    buildRegistry(definitions, panels);
  } catch (error) {
    if (error instanceof RegistryError) return [error.code, error.folder];
    throw error;
  }
  return [];
}

describe('buildRegistry', () => {
  it('builds one registration per folder, sorted by type, with a lazy load', async () => {
    const { definitions, panels } = maps({
      'tokens-usage': moduleOf('tokens.usage'),
      activity: moduleOf('activity'),
    });
    const built = buildRegistry(definitions, panels);
    expect(built.list().map((entry) => entry.type)).toEqual(['caw.activity', 'caw.tokens.usage']);
    const entry = built.get('caw.tokens.usage');
    expect(entry?.definition).toMatchObject({ id: 'tokens.usage', instances: 'many' });
    expect(entry?.web).toEqual({ chrome: 'bare' });
    await expect(entry?.load()).resolves.toEqual({ default: Panel });
    expect(built.get('caw.nothing')).toBeUndefined();
    expect(built.get('constructor')).toBeUndefined();
  });

  it('fails the load of a module without a default export', async () => {
    const built = buildRegistry(maps({ activity: moduleOf('activity') }).definitions, {
      './activity/Panel.tsx': () => Promise.resolve({}),
    });
    await expect(built.get('caw.activity')?.load()).rejects.toThrow('activity');
  });

  const cases: readonly [RegistryErrorCode, string, ReturnType<typeof maps>][] = [
    ['registry_definition_missing', 'activity', { definitions: {}, panels: { './activity/Panel.tsx': loader } }],
    [
      'registry_panel_missing',
      'activity',
      { definitions: { './activity/definition.ts': moduleOf('activity') }, panels: {} },
    ],
    ['registry_definition_invalid', 'activity', maps({ activity: moduleOf('activity', { category: 'fun' }) })],
    ['registry_folder_mismatch', 'other', maps({ other: moduleOf('activity') })],
    ['registry_duplicate_type', 'zz', maps({ activity: moduleOf('activity'), zz: moduleOf('activity') })],
    ['registry_web_invalid', 'activity', maps({ activity: moduleOf('activity', {}, { chrome: 'card' }) })],
  ];

  it('has a case for every code', () => {
    expect(cases.map(([code]) => code).sort()).toEqual([...REGISTRY_ERROR_CODES].sort());
  });

  it.each(cases)('%s names the folder', (code, folder, { definitions, panels }) => {
    expect(failure(definitions, panels)).toEqual([code, folder]);
  });

  it('refuses web options with a key it does not know, and a module that is none', () => {
    const bad = [null, {}, { chrome: 'bare', hidden: 'linger' }, { chrome: 'bare', preview: 'off' }];
    for (const web of bad) {
      const { definitions, panels } = maps({ activity: moduleOf('activity', {}, web) });
      expect(failure(definitions, panels), JSON.stringify(web)).toEqual(['registry_web_invalid', 'activity']);
    }
    const noWeb = maps({ activity: { definition: templateDefinition.definition } });
    expect(failure(noWeb.definitions, noWeb.panels)).toEqual(['registry_web_invalid', 'activity']);
    const none = maps({ activity: null });
    expect(failure(none.definitions, none.panels)).toEqual(['registry_definition_invalid', 'activity']);
  });

  it('loadRegistry drops the broken folders, keeps the others and says which it dropped', () => {
    const { definitions, panels } = maps({
      activity: moduleOf('activity'),
      errors: moduleOf('errors', { api: 2 }),
      other: moduleOf('monitor'),
    });
    const loaded = loadRegistry(definitions, panels);
    expect(loaded.list().map((entry) => entry.type)).toEqual(['caw.activity']);
    expect(loaded.dropped.map((error) => [error.code, error.folder])).toEqual([
      ['registry_definition_invalid', 'errors'],
      ['registry_folder_mismatch', 'other'],
    ]);
  });
});

describe('the folder contract', () => {
  it('has the four files in every folder, the template included', () => {
    expect(FOLDERS).toContain('_template');
    for (const folder of FOLDERS) {
      for (const file of ['definition.ts', 'Panel.tsx', 'i18n.ts', 'Panel.test.tsx']) {
        expect(existsSync(resolve(HERE, folder, file)), `${folder}/${file}`).toBe(true);
      }
    }
  });

  it('accepts the template as a panel of its own folder name', () => {
    const { definitions, panels } = maps({ template: templateDefinition });
    expect(
      buildRegistry(definitions, panels)
        .list()
        .map((entry) => entry.type),
    ).toEqual(['caw.template']);
  });

  it('keeps the template out of the registry', () => {
    expect(registry.get('caw.template')).toBeUndefined();
  });

  it('gives every definition both languages for its name, description and field labels', () => {
    const all = [...registry.list().map((entry) => entry.definition)];
    const template = parsePanelDefinition(templateDefinition.definition);
    expect(template.ok).toBe(true);
    if (template.ok) all.push(template.definition);
    for (const definition of all) {
      const texts = [definition.name, definition.description, ...definition.fields.map((field) => field.label)];
      for (const text of texts) {
        const languages = typeof text === 'string' ? [] : Object.keys(text).sort();
        expect(languages, definition.id).toEqual(['en', 'vi']);
      }
    }
  });

  it('names only icons of the icon set of the app', () => {
    expect(PANEL_ICON_NAMES.filter((name) => !isIconName(name))).toEqual([]);
  });

  it('keeps README.md within 60 lines', () => {
    const lines = readFileSync(resolve(HERE, 'README.md'), 'utf8').trimEnd().split('\n');
    expect(lines.length).toBeLessThanOrEqual(60);
  });
});

describe('the registry of the app', () => {
  it('has no broken folder', () => {
    expect(registry.dropped).toEqual([]);
  });

  it('has a registration for every panel folder', () => {
    expect(registry.list().map((entry) => entry.type.slice('caw.'.length).replaceAll('.', '-'))).toEqual(
      FOLDERS.filter((folder) => !folder.startsWith('_')),
    );
  });

  it('equals the generated catalogue of the engine (run `npm run panels` when not)', () => {
    expect(registry.list().map((entry) => entry.definition)).toEqual(BUILTIN_PANELS);
    expect(registry.list().map((entry) => entry.type)).toEqual(BUILTIN_PANELS.map(panelTypeId));
  });
});
