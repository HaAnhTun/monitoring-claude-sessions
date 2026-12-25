/// <reference types="node" />
import { describe, expect, it } from 'vitest';

import { BUILTIN_PANELS } from '../layout/builtin-panels.generated.ts';
import { catalogueFromDefinitions } from '../layout/panel-definition.ts';
import type { ClientReport, PanelReport } from '../layout/report.ts';
import { verdictOf } from './verdict.ts';

const catalogue = catalogueFromDefinitions(BUILTIN_PANELS);
const ACTIVE = `sha256:${'a'.repeat(64)}`;
const OTHER = `sha256:${'b'.repeat(64)}`;

const tokens = (over: Partial<PanelReport> = {}): PanelReport => ({
  id: 'tokens',
  use: 'caw.tokens.usage',
  status: 'mounted',
  ...over,
});
const terminal = (over: Partial<PanelReport> = {}): PanelReport => ({
  id: 'terminal',
  use: 'caw.terminal',
  status: 'mounted',
  attached: 1,
  ...over,
});

const client = (over: Partial<ClientReport> = {}): ClientReport => ({
  clientId: 'c-0123abcd',
  layoutHash: ACTIVE,
  ok: true,
  visibility: 'visible',
  viewport: [1440, 900],
  panels: [terminal(), tokens()],
  ageSeconds: 2,
  ...over,
});

const judge = (clients: ClientReport[], expectHash?: string) =>
  verdictOf({ activeHash: ACTIVE, expect: expectHash, clients, catalogue });
const codes = (clients: ClientReport[]) => judge(clients).problems.map((problem) => [problem.code, problem.panel]);

describe('verdictOf', () => {
  it.each([
    ['ok', [client()], 'ok', true],
    ['no report', [], 'no_client', false],
    ['only a hidden client', [client({ visibility: 'hidden' })], 'no_client', false],
    ['only a stale client', [client({ ageSeconds: 121 })], 'no_client', false],
    ['another hash', [client({ layoutHash: OTHER })], 'mismatch', false],
    [
      'two clients with two hashes',
      [client(), client({ clientId: 'c-9999ffff', layoutHash: OTHER })],
      'mismatch',
      false,
    ],
    ['a terminal with no socket', [client({ panels: [terminal({ attached: 0 })] })], 'mismatch', false],
    ['a terminal that says no count', [client({ panels: [terminal({ attached: undefined })] })], 'mismatch', false],
    ['a terminal with two sockets', [client({ panels: [terminal({ attached: 2 })] })], 'mismatch', false],
    ['a panel in error', [client({ panels: [tokens({ status: 'error' })] })], 'degraded', true],
    ['a panel unavailable', [client({ panels: [tokens({ status: 'unavailable' })] })], 'degraded', true],
    ['a page that fell back', [client({ ok: false })], 'degraded', true],
    ['a panel still loading', [client({ panels: [tokens({ status: 'loading' })] })], 'degraded', false],
  ])('%s', (_name, clients, verdict, settled) => {
    expect(judge(clients)).toMatchObject({ verdict, settled });
  });

  it('ignores hidden and stale clients and says that it did', () => {
    const result = judge([
      client(),
      client({ clientId: 'c-1111aaaa', visibility: 'hidden', layoutHash: OTHER }),
      client({ clientId: 'c-2222bbbb', ageSeconds: 500, layoutHash: OTHER }),
    ]);
    expect(result).toMatchObject({ verdict: 'ok', problems: [] });
    expect(result.notes).toEqual(['1 hidden client ignored', '1 stale client ignored']);
  });

  it('names each problem with its panel', () => {
    expect(codes([client({ layoutHash: OTHER })])).toEqual([['hash_mismatch', null]]);
    expect(codes([client({ ok: false, panels: [] })])).toEqual([['root_failed', null]]);
    expect(
      codes([
        client({
          panels: [
            terminal({ attached: 0 }),
            tokens({ status: 'error', error: { code: 'panel_crashed', count: 1 } }),
            tokens({ id: 'other', status: 'suspended' }),
            tokens({ id: 'late', status: 'loading' }),
            tokens({ id: 'gone', status: 'unavailable' }),
          ],
        }),
      ]),
    ).toEqual([
      ['terminal_unattached', 'terminal'],
      ['panel_error', 'tokens'],
      ['panel_not_mounted', 'other'],
      ['still_loading', 'late'],
      ['panel_unavailable', 'gone'],
    ]);
  });

  it('AUD-21 names no problem for a panel behind a tab', () => {
    const behind = tokens({ id: 'other', status: 'suspended' });
    const clients = [client({ panels: [terminal(), tokens(), behind] })];
    const input = { activeHash: ACTIVE, clients, catalogue };
    expect(verdictOf({ ...input, tabGroups: [['tokens', 'other']] })).toMatchObject({
      verdict: 'ok',
      problems: [],
      settled: true,
    });
    expect(verdictOf(input)).toMatchObject({ verdict: 'degraded', problems: [{ code: 'panel_not_mounted' }] });
  });

  it('AUD-26 names no problem for the panels a narrow window does not draw', () => {
    const panels = [terminal({ status: 'suspended', attached: 0 }), tokens()];
    expect(judge([client(), client({ clientId: 'c-9999ffff', viewport: [800, 600], panels })])).toMatchObject({
      verdict: 'ok',
      problems: [],
      settled: true,
    });
    expect(codes([client({ panels })])).toEqual([['panel_not_mounted', 'terminal']]);
  });

  it('judges against an expected hash or a prefix of it', () => {
    expect(judge([client({ layoutHash: OTHER })], OTHER.slice(0, 19)).verdict).toBe('ok');
    expect(judge([client()], OTHER).verdict).toBe('mismatch');
  });
});
