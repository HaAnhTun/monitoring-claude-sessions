// The wire schemas of the layout routes (ADR 0122). Every value here is invented test data.
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import * as api from './api.ts';
import { DEFAULT_LAYOUT } from './builtin.ts';
import { ProposalSchema, type Proposal } from './files.ts';

const HASH = `sha256:${'5'.repeat(64)}`;
const OTHER = `sha256:${'a'.repeat(64)}`;
const AT = '2026-01-01T00:00:00.000Z';

const panel = { id: 'terminal', use: 'caw.terminal', status: 'mounted', attached: 1 };
const report = {
  clientId: 'c-3b9f',
  layoutHash: HASH,
  ok: true,
  visibility: 'visible',
  viewport: [1440, 900],
  panels: [panel],
};
const summary = {
  id: 'p-7f3a9c21',
  source: 'agent',
  createdAt: AT,
  request: 'Move the terminal to the right',
  changes: [{ kind: 'moved', panel: 'terminal' }],
  findings: { errors: 0, warnings: 1 },
  candidateHash: OTHER,
};
const snapshot = {
  enabled: true,
  revision: 14,
  hash: HASH,
  seq: 7,
  source: 'user',
  document: DEFAULT_LAYOUT,
  panels: { projects: { available: true }, terminal: { available: false, reason: 'disabled' } },
  pending: summary,
  pendingCount: 1,
  driftOnDisk: false,
  slots: { a: { bound: true } },
  status: { state: 'ok', code: null },
  canUndo: true,
};
const proposal: Proposal = ProposalSchema.parse({
  schema: 'caw.proposal/1',
  id: 'p-7f3a9c21',
  status: 'pending',
  source: 'agent',
  createdAt: AT,
  expiresAt: '2026-01-02T00:00:00.000Z',
  base: { id: 'default', hash: HASH },
  ops: [{ op: 'hide', panel: 'projects' }],
  doc: DEFAULT_LAYOUT,
  candidateHash: OTHER,
  changes: [{ kind: 'hidden', panel: 'projects' }],
  findings: [],
  file: null,
});
const slots = { a: { session: 'api-1', boundAt: AT } };

/** One example of every exported schema of `api.ts`. */
const EXAMPLES: Readonly<Record<string, unknown>> = {
  PendingSummarySchema: summary,
  LayoutGetResponseSchema: snapshot,
  MutationResponseSchema: { applied: true, snapshot, findings: [] },
  SnapshotResponseSchema: { snapshot },
  LayoutListResponseSchema: {
    layouts: [
      {
        id: 'default',
        builtin: true,
        file: false,
        active: true,
        state: 'ok',
        title: { en: 'Projects and terminal' },
        findings: [],
      },
    ],
  },
  ProposalsQuerySchema: { status: 'all', limit: '50' },
  ProposalsResponseSchema: { proposals: [summary] },
  ProposalParamsSchema: { pid: 'p-7f3a9c21' },
  ProposalResponseSchema: { proposal },
  ProposalApplyBodySchema: { candidateHash: OTHER },
  ProposalRejectBodySchema: { restoreFile: true },
  LayoutOpsBodySchema: { baseHash: HASH.slice(0, 19), ops: [{ op: 'hide', panel: 'projects' }] },
  LayoutSwitchBodySchema: { id: 'four-agents' },
  LayoutUndoBodySchema: { to: 3 },
  LayoutResetBodySchema: { id: 'default' },
  LayoutSettingsBodySchema: { enabled: false },
  SlotParamsSchema: { slot: 'a' },
  SlotBindBodySchema: { session: 'api-1' },
  SlotsResponseSchema: { slots },
  SlotBindResponseSchema: { slots, movedFrom: 'b' },
  ReportQuerySchema: { hash: HASH.slice(0, 19) },
  ReportPostResponseSchema: { accepted: true, rolledBack: false },
  ReportGetResponseSchema: { hash: HASH, clients: [{ ...report, ageSeconds: 3 }] },
};

const schemas = Object.fromEntries(
  Object.entries(api).filter(([name]) => name.endsWith('Schema')),
) as unknown as Record<string, z.ZodType>;

describe('LAY-L1d: the wire schemas', () => {
  it('has an example of every schema', () => {
    expect(Object.keys(EXAMPLES).sort()).toEqual(Object.keys(schemas).sort());
  });

  it('parses every example', () => {
    for (const [name, example] of Object.entries(EXAMPLES)) {
      expect(schemas[name]?.safeParse(example).error?.issues ?? [], name).toEqual([]);
    }
  });

  it('is strict: no response and no body takes an extra key', () => {
    for (const [name, example] of Object.entries(EXAMPLES)) {
      const extra = { ...(example as object), extra: 1 };
      expect(schemas[name]?.safeParse(extra).success, name).toBe(false);
    }
  });

  it('names a session only where the session tier reads it', () => {
    const named = { ...snapshot, slots: { a: { bound: true, session: 'api-1' } } };
    expect(api.LayoutGetResponseSchema.safeParse(named).success).toBe(false);
  });

  it('has no switch that lets the CLI apply', () => {
    expect(api.LayoutSettingsBodySchema.safeParse({}).success).toBe(false);
    expect(api.LayoutSettingsBodySchema.safeParse({ enabled: true, cliApply: true }).success).toBe(false);
    expect(api.LayoutGetResponseSchema.safeParse({ ...snapshot, cliApply: false }).success).toBe(false);
  });

  it('asks the browser for the hash it saw', () => {
    const ops = [{ op: 'hide', panel: 'projects' }];
    expect(api.LayoutOpsBodySchema.safeParse({ ops }).success).toBe(false);
    expect(api.LayoutOpsBodySchema.safeParse({ baseHash: HASH, ops: [] }).success).toBe(false);
  });
});
