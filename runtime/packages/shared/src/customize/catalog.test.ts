import { describe, expect, it } from 'vitest';

import { LimitsCatalogSchema, PanelCatalogEntrySchema, PanelListEntrySchema, SourceCatalogSchema } from './index.ts';
import { applyOps } from '../layout/apply-ops.ts';
import { validateLayout } from '../layout/validate.ts';
import { DATA_SOURCE_IDS } from '../layout/data/source-types.ts';
import { CUSTOMIZE_BUDGETS } from './budgets.ts';
import { utf8ByteLength } from './bytes.ts';
import {
  limitsCatalog,
  panelDetail,
  panelList,
  renderExampleList,
  renderLimits,
  renderPanelDetail,
  renderPanelList,
  renderSourceList,
  sourceCatalog,
} from './catalog.ts';
import { DEFAULT_LAYOUT, LayoutOpSchema } from './layout-port.ts';
import { registryPanels, type PanelDefinition } from './registry-port.ts';
import { DATA_SOURCES } from './sources-port.ts';
import { catalogueFromDefinitions } from '../layout/panel-definition.ts';
import { BUILTIN_PANELS } from '../layout/builtin-panels.generated.ts';

const panels = registryPanels();

function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value');
  return value;
}

/** 24 types with ids and descriptions as long as a definition may make them. */
const synthetic: PanelDefinition[] = Array.from({ length: 24 }, (_value, index) => ({
  ...present(BUILTIN_PANELS[0]),
  id: `group${String(index).padStart(2, '0')}.${'n'.repeat(24)}`,
  description: { en: 'w'.repeat(160), vi: 'w' },
}));

describe('the panel list', () => {
  it('has a row for each type, ordered by category then id, under the budget', () => {
    const entries = panelList(panels);
    expect(entries.map((entry) => PanelListEntrySchema.parse(entry).id)).toEqual([
      'caw.monitor',
      'caw.projects',
      'caw.terminal',
      'caw.activity',
      'caw.errors',
      'caw.tokens.usage',
      'caw.tasks',
      'caw.health',
      'caw.data',
    ]);
    const text = renderPanelList(entries);
    expect(utf8ByteLength(text)).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.panelList);
    for (const entry of entries) expect(text).toContain(`${entry.id} `);
  });

  it('stays under the budget and the row limit with 24 long types', () => {
    const text = renderPanelList(panelList(registryPanels(undefined, synthetic)));
    expect(utf8ByteLength(text)).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.panelList);
    for (const line of text.split('\n')) expect(utf8ByteLength(line)).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.panelRow);
    expect(text.trim().split('\n')).toHaveLength(25);
  });

  it('prints the reason of a type that cannot run in place of its description', () => {
    const text = renderPanelList(panelList(registryPanels({ kind: 'task', terminalAvailable: false, hooks: false })));
    expect(text).toMatch(/^caw\.terminal .* unavailable many not available in a task monitor$/m);
  });
});

describe('one panel', () => {
  it.each(panels.map((panel) => [panel.type, panel] as const))('%s fits, and its ops can be copied', (_type, panel) => {
    const detail = PanelCatalogEntrySchema.parse(panelDetail(panel));
    expect(utf8ByteLength(renderPanelDetail(detail))).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.panelOne);
    const catalogue = catalogueFromDefinitions(BUILTIN_PANELS);
    // a layout that holds no other panel of the type: the default without it, plus a terminal to stand beside
    const base =
      panel.type === 'caw.projects' ? applied(DEFAULT_LAYOUT, [{ op: 'remove', panel: 'projects' }]) : DEFAULT_LAYOUT;
    const add = LayoutOpSchema.parse(detail.add);
    const added = applied(base, [add]);
    const id = present(Object.keys(added.panels).find((key) => !Object.hasOwn(base.panels, key)));
    expect(validateLayout(added, catalogue).filter((finding) => finding.severity === 'error')).toEqual([]);
    const set = LayoutOpSchema.parse({ ...detail.set, panel: id });
    const changed = applied(added, [set]);
    expect(validateLayout(changed, catalogue).filter((finding) => finding.severity === 'error')).toEqual([]);
    expect(changed).not.toEqual(added);
  });

  function applied(doc: typeof DEFAULT_LAYOUT, ops: Parameters<typeof applyOps>[1]): typeof DEFAULT_LAYOUT {
    const result = applyOps(doc, ops, catalogueFromDefinitions(BUILTIN_PANELS));
    if (!result.ok) throw new Error(JSON.stringify(result.findings));
    return result.doc;
  }

  it('gives an unavailable type its reason and no op', () => {
    const [terminal] = registryPanels({ kind: 'task', terminalAvailable: false, hooks: false }).filter(
      (panel) => panel.type === 'caw.terminal',
    );
    const detail = panelDetail(present(terminal));
    expect(detail).toMatchObject({ available: false, add: null, set: null, reason: 'not available in a task monitor' });
    const text = renderPanelDetail(detail);
    expect(text).toContain('unavailable');
    expect(text).not.toContain('"op":"add"');
  });
});

describe('the other sections', () => {
  it('lists the limits under the budget', () => {
    const limits = LimitsCatalogSchema.parse(limitsCatalog());
    expect(limits).toMatchObject({ panels: 24, depth: 6, visibleTerminals: 2, proposalTtlHours: 24 });
    expect(utf8ByteLength(renderLimits(limits))).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.limits);
  });

  it('lists the sources of the data panels under the budget, one line each', () => {
    const catalog = SourceCatalogSchema.parse(sourceCatalog(DATA_SOURCES));
    expect(catalog.installed).toBe(true);
    expect(catalog.sources.map((source) => source.id)).toEqual([...DATA_SOURCE_IDS]);
    const text = renderSourceList(DATA_SOURCES);
    for (const { id, summary } of catalog.sources) {
      expect(summary).toMatch(/^D[12]: /);
      expect(text).toMatch(new RegExp(`^${id} \\(`, 'm'));
    }
    expect(utf8ByteLength(text)).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.sourceList);
    expect(DATA_SOURCES.detail('agents')).toContain('route listAgents');
    expect(DATA_SOURCES.detail('git')).toBeNull();
  });

  it('says that no data source is installed when the port has none', () => {
    const none = { installed: false, list: () => [], overview: () => '', detail: () => null };
    expect(sourceCatalog(none)).toEqual({ installed: false, sources: [] });
    expect(renderSourceList(none)).toContain('not installed');
  });

  it('lists the examples under the budget, or says that there is none', () => {
    expect(renderExampleList([])).toBe('no examples installed\n');
    const many = Array.from({ length: 60 }, (_value, index) => ({
      id: `example-${String(index)}`,
      kind: 'layout',
      covers: ['split', 'tabs'],
      summary: 's'.repeat(200),
    }));
    const text = renderExampleList(many);
    expect(text).toContain('example-0');
    expect(utf8ByteLength(text)).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.examplesList);
  });
});
