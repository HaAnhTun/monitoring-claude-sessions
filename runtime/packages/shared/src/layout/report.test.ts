// The render report and its verdict (ADR 0122). Every value here is invented test data.
import { describe, expect, it } from 'vitest';

import { BOOTSTRAP_PANEL_FACTS } from './builtin-facts.ts';
import { createStaticCatalogue } from './catalogue.ts';
import { REPORT_BODY_MAX_BYTES } from './limits.ts';
import {
  PANEL_REPORT_ERROR_CODES,
  PANEL_REPORT_STATUSES,
  RenderReportSchema,
  ReportSummarySchema,
  evaluateReport,
  type ClientReport,
  type PanelReport,
  type RenderReport,
} from './report.ts';
import { utf8ByteLength } from './json.ts';

const catalogue = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS);
const HASH = `sha256:${'a'.repeat(64)}`;
const OTHER = `sha256:${'b'.repeat(64)}`;

const projects: PanelReport = { id: 'projects', use: 'caw.projects', status: 'mounted' };
const terminal: PanelReport = { id: 'terminal', use: 'caw.terminal', status: 'mounted', attached: 1 };

const report = (over: Partial<RenderReport> = {}): RenderReport => ({
  clientId: 'c-aaaa',
  layoutHash: HASH,
  ok: true,
  visibility: 'visible',
  viewport: [1440, 900],
  panels: [projects, terminal],
  ...over,
});

const client = (over: Partial<ClientReport> = {}): ClientReport => ({ ...report(), ageSeconds: 0, ...over });

const verdict = (clients: ClientReport[], expectHash?: string) =>
  evaluateReport({ clients }, { activeHash: HASH, expect: expectHash, catalogue });

describe('LAY-L1d: the render report', () => {
  it('knows the six states and the codes of the host beside the finding codes', () => {
    expect(PANEL_REPORT_STATUSES).toEqual(['loading', 'mounted', 'error', 'unavailable', 'suspended', 'inert']);
    expect(PANEL_REPORT_ERROR_CODES).toEqual(
      expect.arrayContaining(['config_invalid', 'panel_crashed', 'panel_crash_loop', 'panel_off']),
    );
    for (const status of PANEL_REPORT_STATUSES) {
      expect(RenderReportSchema.safeParse(report({ panels: [{ ...projects, status }] })).success, status).toBe(true);
    }
  });

  it('parses its example, with the visibility of the tab and the sockets of a terminal', () => {
    const example = report({
      panels: [projects, { ...terminal, status: 'error', error: { code: 'panel_crash_loop', count: 3 } }],
    });
    expect(RenderReportSchema.parse(example)).toEqual(example);
  });

  it('refuses a message, a path, a session name and every other key', () => {
    const bad: unknown[] = [
      { ...report(), message: 'boom' },
      { ...report(), session: 'api-1' },
      report({ panels: [{ ...terminal, title: 'My work' } as PanelReport] }),
      report({ panels: [{ ...terminal, mounts: 1 } as PanelReport] }),
      report({ panels: [{ ...terminal, error: { code: 'panel_off', count: 1, message: 'x' } } as PanelReport] }),
      report({ panels: [{ ...terminal, error: { code: 'TypeError: nobody', count: 1 } } as never] }),
      report({ panels: [{ ...terminal, attached: -1 }] }),
      report({ panels: [{ ...terminal, attached: 1.5 }] }),
      { ...report(), visibility: 'prerender' },
      { ...report(), visibility: undefined },
      { ...report(), viewport: [1440] },
      { ...report(), clientId: '../up' },
      { ...report(), layoutHash: 'sha256:abc' },
      report({ panels: Array.from({ length: 25 }, (_, i) => ({ ...projects, id: `p${String(i)}` })) }),
    ];
    for (const [index, value] of bad.entries()) {
      expect(RenderReportSchema.safeParse(value).success, String(index)).toBe(false);
    }
  });

  it('keeps the largest report a layout can give within the body limit of the route', () => {
    const panels = Array.from({ length: 24 }, (_, i) => ({
      id: `p${String(i).padStart(31, '0')}`,
      use: `${'n'.repeat(32)}.${'m'.repeat(32)}`,
      status: 'unavailable' as const,
      attached: 1000,
      error: { code: 'terminals_visible_limit' as const, count: 1000 },
    }));
    const largest = report({ clientId: `c-${'z'.repeat(16)}`, visibility: 'visible', panels });
    expect(RenderReportSchema.safeParse(largest).success).toBe(true);
    expect(utf8ByteLength(JSON.stringify(largest))).toBeLessThanOrEqual(REPORT_BODY_MAX_BYTES);
  });

  it('holds at most one report of each of eight clients in a summary', () => {
    const clients = Array.from({ length: 9 }, (_, i) => client({ clientId: `c-000${String(i)}` }));
    expect(ReportSummarySchema.safeParse({ clients: clients.slice(1) }).success).toBe(true);
    expect(ReportSummarySchema.safeParse({ clients }).success).toBe(false);
  });
});

describe('LAY-L1d: evaluateReport', () => {
  it('is ok when every visible client shows the hash, every panel mounted and each terminal has one socket', () => {
    expect(verdict([client()])).toBe('ok');
    expect(verdict([client(), client({ clientId: 'c-bbbb' })])).toBe('ok');
  });

  it('is no_client without a fresh visible report', () => {
    expect(verdict([])).toBe('no_client');
    // a hidden tab is throttled, so what it says is not current
    expect(verdict([client({ visibility: 'hidden' })])).toBe('no_client');
    expect(verdict([client({ ageSeconds: 121 })])).toBe('no_client');
    expect(verdict([client({ ageSeconds: 120 })])).toBe('ok');
  });

  it('leaves hidden and stale clients out of every other verdict', () => {
    const hidden = client({ clientId: 'c-bbbb', visibility: 'hidden', layoutHash: OTHER, ok: false });
    const stale = client({ clientId: 'c-cccc', ageSeconds: 500, layoutHash: OTHER });
    expect(verdict([client(), hidden, stale])).toBe('ok');
  });

  it('is mismatch when a visible client shows another layout', () => {
    expect(verdict([client({ layoutHash: OTHER })])).toBe('mismatch');
    expect(verdict([client(), client({ clientId: 'c-bbbb', layoutHash: OTHER })])).toBe('mismatch');
    expect(verdict([client()], OTHER)).toBe('mismatch');
    expect(verdict([client({ layoutHash: OTHER })], OTHER.slice(0, 19))).toBe('ok');
  });

  it('is mismatch when a mounted session-class panel has not exactly one socket', () => {
    const none = { id: 'terminal', use: 'caw.terminal', status: 'mounted' as const };
    for (const panel of [none, { ...none, attached: 0 }, { ...none, attached: 2 }]) {
      expect(verdict([client({ panels: [projects, panel] })]), JSON.stringify(panel)).toBe('mismatch');
    }
    // the count of another panel type says nothing
    expect(verdict([client({ panels: [{ ...projects, attached: 0 }, terminal] })])).toBe('ok');
  });

  it('is degraded when the root failed or a panel is not mounted', () => {
    expect(verdict([client({ ok: false })])).toBe('degraded');
    for (const status of PANEL_REPORT_STATUSES.filter((one) => one !== 'mounted')) {
      const panel = { id: 'terminal', use: 'caw.terminal', status, attached: 0 };
      expect(verdict([client({ panels: [projects, panel] })]), status).toBe('degraded');
    }
  });

  it('AUD-20 counts a panel behind a tab as expected, and only that one', () => {
    const tabGroups = [['projects', 'errors']];
    const errors: PanelReport = { id: 'errors', use: 'caw.errors', status: 'suspended' };
    const judged = (panels: PanelReport[], groups: readonly (readonly string[])[] | undefined = tabGroups) =>
      evaluateReport({ clients: [client({ panels })] }, { activeHash: HASH, catalogue, tabGroups: groups });
    expect(judged([projects, errors, terminal])).toBe('ok');
    // the person looks at the other tab than the document says
    expect(judged([{ ...projects, status: 'suspended' }, { ...errors, status: 'mounted' }, terminal])).toBe('ok');
    // nothing of the group is drawn
    expect(judged([{ ...projects, status: 'suspended' }, errors, terminal])).toBe('degraded');
    // switched off after it crashed
    const off: PanelReport = { ...errors, error: { code: 'panel_crash_loop', count: 3 } };
    expect(judged([projects, off, terminal])).toBe('degraded');
    expect(judged([projects, { ...errors, status: 'inert' }, terminal])).toBe('degraded');
    expect(judged([projects, errors, terminal], [['health', 'errors']])).toBe('degraded');
    expect(judged([projects, errors, terminal], [])).toBe('degraded');
    // another client that drew nothing of the group does not borrow the tab of the first
    const second = client({ clientId: 'c-bbbb', panels: [errors, terminal] });
    const both = evaluateReport(
      { clients: [client({ panels: [projects, errors, terminal] }), second] },
      { activeHash: HASH, catalogue, tabGroups },
    );
    expect(both).toBe('degraded');
  });

  it('AUD-25 judges a window below 900 px as one tab group over its panels', () => {
    const errors: PanelReport = { id: 'errors', use: 'caw.errors', status: 'suspended' };
    const picked: PanelReport[] = [{ ...projects, status: 'suspended' }, errors, { ...terminal, attached: 1 }];
    const narrow = client({ clientId: 'c-bbbb', viewport: [800, 600], panels: picked });
    expect(verdict([narrow])).toBe('ok');
    expect(verdict([client({ viewport: [899, 600], panels: picked })])).toBe('ok');
    expect(verdict([client({ viewport: [900, 600], panels: picked })])).toBe('degraded');
    // the narrow window does not spoil the verdict of a wide one that is fine
    expect(verdict([client(), narrow])).toBe('ok');
    // nothing is drawn
    const nothing = picked.map((panel) => ({ ...panel, status: 'suspended' as const }));
    expect(verdict([client({ viewport: [800, 600], panels: nothing })])).toBe('degraded');
    // switched off after it crashed
    const off: PanelReport = { ...errors, error: { code: 'panel_crash_loop', count: 3 } };
    expect(verdict([client({ viewport: [800, 600], panels: [projects, off] })])).toBe('degraded');
  });

  it('says mismatch before degraded', () => {
    const broken = client({ clientId: 'c-bbbb', ok: false });
    expect(verdict([broken, client({ layoutHash: OTHER })])).toBe('mismatch');
  });
});
