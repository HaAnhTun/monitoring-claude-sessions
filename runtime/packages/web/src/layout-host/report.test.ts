// LH-26 (the pure part): the render report holds ids, types, states, counts and codes and nothing else, and stays under the
// 4096 bytes this client may send.
import {
  createStaticCatalogue,
  DEFAULT_LAYOUT,
  evaluateReport,
  MAX_PANELS,
  PANEL_REPORT_ERROR_CODES,
  PanelTypeIdSchema,
  RenderReportSchema,
  utf8ByteLength,
  type LayoutDocument,
  type PanelReport,
} from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { registry } from '../panels-registry/registry.ts';
import { layoutHash } from '../test/fixtures/index.ts';
import { REPORT_MAX_BYTES } from './constants.ts';
import { panelReportsOf, renderReportOf, type InstanceRender } from './report.ts';
import { resolveInstances } from './resolve-instances.ts';

const PARTS = {
  clientId: 'c-fixture1',
  layoutHash: layoutHash(1),
  ok: true,
  visibility: 'visible' as const,
  viewport: [1440, 900] as [number, number],
};

const doc: LayoutDocument = {
  schema: 'caw.layout/1',
  id: 'default',
  title: 'FIXTURE secret layout title',
  narrow: 'tabs',
  root: {
    type: 'split',
    dir: 'row',
    children: [
      { size: { weight: 1 }, node: { type: 'panel', id: 'term' } },
      { size: { weight: 1 }, node: { type: 'tabs', active: 'mon', items: ['mon', 'other'] } },
      { size: { weight: 1 }, node: { type: 'panel', id: 'bad' } },
    ],
  },
  panels: {
    term: { use: 'caw.terminal', title: 'FIXTURE secret panel title', config: {} },
    mon: { use: 'caw.monitor', config: {} },
    other: { use: 'acme.unknown', config: { note: '/fixture/secret/path' } },
    bad: { use: 'caw.terminal', config: { bind: 'slot' } },
    parked: { use: 'caw.errors', config: {} },
  },
};

const ENV = {
  locale: 'en',
  kind: 'user' as const,
  terminalAvailable: true,
  hooks: true,
  disabled: [],
  sourcesOff: [],
};
const states = resolveInstances(doc, registry, ENV);

const rendered = (entries: Record<string, InstanceRender>) => (id: string) => entries[id];
const byId = (panels: readonly PanelReport[]) => Object.fromEntries(panels.map((panel) => [panel.id, panel]));

describe('panelReportsOf (LH-26)', () => {
  it('reports every placed panel with its type and state, and the sockets of a session-class one', () => {
    const panels = panelReportsOf(
      doc,
      states,
      rendered({ term: { phase: 'mounted', attached: 1 }, mon: { phase: 'mounted', attached: 4 } }),
    );
    expect(panels).toEqual([
      { id: 'term', use: 'caw.terminal', status: 'mounted', attached: 1 },
      { id: 'mon', use: 'caw.monitor', status: 'mounted' },
      { id: 'other', use: 'acme.unknown', status: 'unavailable' },
      { id: 'bad', use: 'caw.terminal', status: 'error', error: { code: expect.any(String) as unknown, count: 1 } },
    ]);
  });

  it.each<[string, InstanceRender | undefined, Partial<PanelReport>]>([
    ['not on screen', undefined, { status: 'suspended', attached: 0 }],
    ['loading', { phase: 'loading' }, { status: 'loading', attached: 0 }],
    ['refused by a cap', { phase: 'suspended' }, { status: 'suspended', attached: 0 }],
    ['inert', { phase: 'inert' }, { status: 'inert', attached: 0 }],
    ['crashed', { phase: 'crashed', crashes: 2 }, { status: 'error', error: { code: 'panel_crashed', count: 2 } }],
    [
      'switched off by the breaker',
      { phase: 'crash-off', crashes: 3 },
      { status: 'suspended', error: { code: 'panel_crash_loop', count: 3 } },
    ],
  ])('maps a panel that is %s', (_case, render, expected) => {
    const panels = byId(panelReportsOf(doc, states, rendered(render === undefined ? {} : { term: render })));
    expect(panels['term']).toMatchObject(expected);
  });

  it('never carries a title, a config value or a path', () => {
    const text = JSON.stringify(renderReportOf({ ...PARTS, panels: panelReportsOf(doc, states, rendered({})) }));
    for (const word of ['secret', 'FIXTURE', '/fixture', 'slot', 'note']) expect(text, word).not.toContain(word);
  });
});

describe('renderReportOf (LH-26)', () => {
  it('is the body the route accepts', () => {
    const body = renderReportOf({
      ...PARTS,
      panels: panelReportsOf(DEFAULT_LAYOUT, resolveInstances(DEFAULT_LAYOUT, registry, ENV), rendered({})),
    });
    expect(RenderReportSchema.parse(body)).toEqual(body);
    expect(body.panels.length).toBeGreaterThan(0);
  });

  // the longest values the schema of the report allows, in as many panels as a document holds
  const longType = `${'n'.repeat(32)}.${'m'.repeat(32)}.${'k'.repeat(32)}`;
  const longCode = [...PANEL_REPORT_ERROR_CODES].sort((a, b) => b.length - a.length)[0] ?? 'panel_crashed';
  const worst = (status: PanelReport['status'], n: number): PanelReport => ({
    id: `p${String(n).padStart(31, '0')}`,
    use: longType,
    status,
    attached: 1000,
    error: { code: longCode, count: 1000 },
  });

  it('stays under the limit of this client in the worst case, and keeps the verdict', () => {
    expect(PanelTypeIdSchema.safeParse(longType).success).toBe(true);
    const panels = Array.from({ length: MAX_PANELS }, (_, n) => worst(n === 20 ? 'error' : 'mounted', n)).map(
      (panel) => (panel.status === 'mounted' ? { id: panel.id, use: panel.use, status: panel.status } : panel),
    );
    const body = renderReportOf({ ...PARTS, viewport: [100_000, 100_000], panels });
    expect(RenderReportSchema.safeParse(body).success).toBe(true);
    expect(utf8ByteLength(JSON.stringify(body))).toBeLessThanOrEqual(REPORT_MAX_BYTES);
    expect(body.panels.some((panel) => panel.status === 'error')).toBe(true);
    const verdict = evaluateReport(
      { clients: [{ ...body, ageSeconds: 0 }] },
      { activeHash: layoutHash(1), catalogue: createStaticCatalogue([]) },
    );
    expect(verdict).toBe('degraded');
  });

  it('stays under the limit when every panel has a problem', () => {
    const panels = Array.from({ length: MAX_PANELS }, (_, n) => worst('unavailable', n));
    const body = renderReportOf({ ...PARTS, panels });
    expect(utf8ByteLength(JSON.stringify(body))).toBeLessThanOrEqual(REPORT_MAX_BYTES);
    expect(body.panels.length).toBeGreaterThan(0);
    expect(body.panels.map((panel) => panel.id)).toEqual(panels.slice(0, body.panels.length).map((panel) => panel.id));
  });

  it('leaves a report that fits as it is', () => {
    const panels = panelReportsOf(doc, states, rendered({}));
    expect(renderReportOf({ ...PARTS, panels }).panels).toEqual(panels);
  });
});
