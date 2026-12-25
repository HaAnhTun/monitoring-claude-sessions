// LH-07: what each instance of a layout becomes on this monitor. The document is never changed.
import {
  createStaticCatalogue,
  LAYOUT_SCHEMA_ID,
  LayoutDocumentSchema,
  makeFinding,
  type LayoutDocument,
  type PanelDefinitionInput,
  type PanelTypeFacts,
} from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { buildRegistry } from '../panels-registry/registry.ts';
import type { PanelModule, PanelRegistry, PanelWebOptions } from '../panels-registry/types.ts';
import { resolveInstances, type ResolveEnvironment } from './resolve-instances.ts';

const definition = (id: string, extra: Partial<PanelDefinitionInput> = {}): PanelDefinitionInput => ({
  id,
  name: { en: `Name of ${id}`, vi: `Ten cua ${id}` },
  description: { en: `About ${id}`, vi: `Gioi thieu ${id}` },
  category: 'custom',
  icon: 'layers',
  kind: 'builtin',
  fields: [{ key: 'rows', type: 'int', min: 1, max: 50, default: 8, label: { en: 'Rows', vi: 'Hang' } }],
  permissions: [],
  api: 1,
  since: '4.1.0',
  ...extra,
});

const web: PanelWebOptions = { chrome: 'frame' };
const load = (): Promise<PanelModule> => Promise.resolve({ default: () => null });

/** Two made-up types: `caw.demo` (both instance kinds) and `caw.shell` (user instance, needs terminal and hooks). */
function demoRegistry(): PanelRegistry {
  return buildRegistry(
    {
      './demo/definition.ts': { definition: definition('demo'), web },
      './shell/definition.ts': {
        definition: definition('shell', { availability: { kinds: ['user'], requires: ['terminal', 'hooks'] } }),
        web,
      },
    },
    { './demo/Panel.tsx': load, './shell/Panel.tsx': load },
  );
}

const registry = demoRegistry();
const env: ResolveEnvironment = { kind: 'user', terminalAvailable: true, hooks: true, locale: 'en' };

function documentOf(panels: LayoutDocument['panels']): LayoutDocument {
  const [first = 'one'] = Object.keys(panels);
  return LayoutDocumentSchema.parse({
    schema: LAYOUT_SCHEMA_ID,
    id: 'test',
    title: 'Test',
    root: { type: 'panel', id: first },
    panels,
  });
}

const facts = (extra: Partial<PanelTypeFacts>): PanelTypeFacts => ({
  id: 'caw.demo',
  available: true,
  single: false,
  sessionClass: false,
  sessionEntry: false,
  minWidthPx: null,
  permissions: [],
  bindingOf: () => null,
  defaultConfig: () => ({}),
  ...extra,
});

describe('LH-07 resolveInstances', () => {
  it('makes a known, available panel with a valid config ready and fills the defaults', () => {
    const doc = documentOf({ one: { use: 'caw.demo', config: {} } });
    expect(resolveInstances(doc, registry, env).get('one')).toEqual({
      kind: 'ready',
      id: 'one',
      registration: registry.get('caw.demo'),
      config: { rows: 8 },
      title: 'Name of demo',
    });
    expect(doc.panels['one']?.config).toEqual({});
  });

  it('answers for every instance of the document, in its order', () => {
    const doc = documentOf({ one: { use: 'caw.demo', config: {} }, two: { use: 'ext.gone', config: {} } });
    expect([...resolveInstances(doc, registry, env).keys()]).toEqual(['one', 'two']);
  });

  it('takes the title of the instance, in the language, before the name of the type', () => {
    const doc = documentOf({ one: { use: 'caw.demo', title: { en: 'Mine', vi: 'Cua toi' }, config: {} } });
    expect(resolveInstances(doc, registry, env).get('one')?.title).toBe('Mine');
    expect(resolveInstances(doc, registry, { ...env, locale: 'vi' }).get('one')?.title).toBe('Cua toi');
  });

  it('makes an unknown type a placeholder that keeps the config, with the instance id as the last title', () => {
    const config = { anything: ['kept', 1] };
    const doc = documentOf({ gone: { use: 'ext.gone', config } });
    const state = resolveInstances(doc, registry, env).get('gone');
    expect(state).toEqual({
      kind: 'placeholder',
      id: 'gone',
      use: 'ext.gone',
      reason: 'unknown_type',
      detail: 'unknown_type',
      config,
      title: 'gone',
    });
    expect(doc.panels['gone']?.config).toEqual(config);
  });

  it.each([
    [{ kind: 'task' }, 'kind_task'],
    [{ terminalAvailable: false }, 'terminal'],
    [{ hooks: false }, 'hooks'],
  ] as const)('makes a panel unavailable through its availability and requires: %o', (change, detail) => {
    const doc = documentOf({ one: { use: 'caw.shell', config: { rows: 2 } } });
    expect(resolveInstances(doc, registry, { ...env, ...change }).get('one')).toEqual({
      kind: 'placeholder',
      id: 'one',
      use: 'caw.shell',
      reason: 'unavailable',
      detail,
      config: { rows: 2 },
      title: 'Name of shell',
    });
  });

  it('takes the catalogue facts when the caller has a catalogue', () => {
    const catalogue = createStaticCatalogue([facts({ available: false, reason: 'source_off' })]);
    const doc = documentOf({ one: { use: 'caw.demo', config: {} } });
    expect(resolveInstances(doc, registry, { ...env, catalogue }).get('one')).toMatchObject({
      kind: 'placeholder',
      reason: 'unavailable',
      detail: 'source_off',
    });
  });

  it('lets the answer of the server win in both directions', () => {
    const doc = documentOf({ one: { use: 'caw.demo', config: {} }, two: { use: 'caw.shell', config: {} } });
    const server = { one: { available: false, reason: 'disabled' }, two: { available: true } } as const;
    const states = resolveInstances(doc, registry, { ...env, kind: 'task' }, server);
    expect(states.get('one')).toMatchObject({ kind: 'placeholder', reason: 'unavailable', detail: 'disabled' });
    expect(states.get('two')?.kind).toBe('ready');
  });

  it('cannot draw a type it does not know, whatever the server says', () => {
    const doc = documentOf({ one: { use: 'ext.gone', config: {} } });
    const states = resolveInstances(doc, registry, env, { one: { available: true } });
    expect(states.get('one')).toMatchObject({ kind: 'placeholder', reason: 'unknown_type' });
  });

  it('reports the fields of an invalid config and keeps the config', () => {
    const doc = documentOf({ one: { use: 'caw.demo', config: { rows: 900, extra: true } } });
    const state = resolveInstances(doc, registry, env).get('one');
    expect(state).toMatchObject({ kind: 'invalid-config', use: 'caw.demo', config: { rows: 900, extra: true } });
    if (state?.kind !== 'invalid-config') throw new Error('not invalid');
    expect(state.findings.map((finding) => [finding.path, finding.hint?.['issue']])).toEqual([
      ['/extra', 'unknown_key'],
      ['/rows', 'too_big'],
    ]);
  });

  it('asks the checkConfig of the port when it has one, and only errors count', () => {
    const doc = documentOf({ one: { use: 'caw.demo', config: { rows: 2 } } });
    const refusing = createStaticCatalogue([
      facts({ checkConfig: () => [makeFinding('config_invalid', '/rows', { hint: { issue: 'by_the_port' } })] }),
    ]);
    expect(resolveInstances(doc, registry, { ...env, catalogue: refusing }).get('one')?.kind).toBe('invalid-config');
    const warning = createStaticCatalogue([
      facts({ checkConfig: () => [makeFinding('config_invalid', '/rows', { severity: 'warning' })] }),
    ]);
    expect(resolveInstances(doc, registry, { ...env, catalogue: warning }).get('one')).toMatchObject({
      kind: 'ready',
      config: { rows: 2 },
    });
  });

  it('checks with the definition when the facts have no checkConfig', () => {
    const doc = documentOf({ one: { use: 'caw.demo', config: { rows: 0 } } });
    const catalogue = createStaticCatalogue([facts({})]);
    expect(resolveInstances(doc, registry, { ...env, catalogue }).get('one')?.kind).toBe('invalid-config');
  });
});
