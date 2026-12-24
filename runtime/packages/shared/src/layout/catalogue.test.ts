import { describe, expect, it } from 'vitest';

import { BOOTSTRAP_PANEL_FACTS } from './builtin-facts.ts';
import { DEFAULT_LAYOUT } from './builtin.ts';
import { PanelUnavailableReasonSchema, createStaticCatalogue } from './catalogue.ts';
import type { JsonValue } from './json.ts';
import { TERMINAL_MIN_WIDTH_PX } from './limits.ts';

const catalogue = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS);
const projects = catalogue.get('caw.projects');
const terminal = catalogue.get('caw.terminal');

const problems = (use: string, config: Record<string, JsonValue>): [string, string][] =>
  (catalogue.get(use)?.checkConfig?.(config) ?? []).map((f) => [f.code, f.path]);

describe('panel catalogue port', () => {
  it('LAY-L1a has no mod reason for an unavailable panel', () => {
    expect(PanelUnavailableReasonSchema.options).toEqual(['kind_task', 'disabled', 'source_off', 'requires']);
  });

  it('LAY-L1a knows the two panels of the default layout and nothing else', () => {
    expect(catalogue.ids()).toEqual(['caw.projects', 'caw.terminal']);
    expect(catalogue.get('constructor')).toBeUndefined();
    expect(projects).toMatchObject({ available: true, single: true, sessionClass: false, sessionEntry: true });
    expect(projects?.minWidthPx).toBeNull();
    expect(terminal).toMatchObject({ available: true, single: false, sessionClass: true, sessionEntry: false });
    expect(terminal?.minWidthPx).toBe(TERMINAL_MIN_WIDTH_PX);
    for (const panel of Object.values(DEFAULT_LAYOUT.panels)) {
      expect(problems(panel.use, panel.config)).toEqual([]);
      expect(catalogue.get(panel.use)?.permissions).toEqual([]);
    }
  });

  it('LAY-L1a lets a terminal config say only how it is bound', () => {
    expect(problems('caw.terminal', {})).toEqual([]);
    expect(problems('caw.terminal', { bind: 'selected' })).toEqual([]);
    expect(problems('caw.terminal', { bind: 'slot', slot: 'a' })).toEqual([]);
    expect(problems('caw.terminal', { bind: 'other' })).toEqual([['config_invalid', '/bind']]);
    expect(problems('caw.terminal', { bind: null })).toEqual([['config_invalid', '/bind']]);
    expect(problems('caw.terminal', { bind: 'slot' })).toEqual([['config_invalid', '/slot']]);
    expect(problems('caw.terminal', { bind: 'slot', slot: 'Not A Slot' })).toEqual([['config_invalid', '/slot']]);
    expect(problems('caw.terminal', { bind: 'selected', slot: 'a' })).toEqual([['config_invalid', '/slot']]);
    for (const key of ['session', 'cwd', 'command']) {
      expect(problems('caw.terminal', { [key]: 'x' })).toEqual([['config_invalid', `/${key}`]]);
    }
    expect(problems('caw.projects', { limit: 1 })).toEqual([['config_invalid', '/limit']]);
  });

  it('LAY-L1a derives the binding and the default config', () => {
    expect(terminal?.bindingOf({})).toEqual({ kind: 'selected' });
    expect(terminal?.bindingOf({ bind: 'slot', slot: 'b' })).toEqual({ kind: 'slot', slot: 'b' });
    expect(terminal?.bindingOf({ bind: 'slot' })).toBeNull();
    expect(terminal?.bindingOf({ bind: 'x' })).toBeNull();
    expect(projects?.bindingOf({})).toBeNull();
    expect(terminal?.defaultConfig()).toEqual({ bind: 'selected' });
    expect(projects?.defaultConfig()).toEqual({});
    expect(terminal?.defaultConfig()).not.toBe(terminal?.defaultConfig());
  });
});
