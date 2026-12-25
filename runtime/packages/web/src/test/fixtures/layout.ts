// FIXTURE: invented data for tests
// Typed factories for the layout routes (ADR 0123). Every body validates against its route schema in `createFakeApi`; the request
// texts and ids are invented.
import type {
  LayoutGetResponse,
  LayoutListResponse,
  MutationResponse,
  PendingSummary,
  Proposal,
} from '@mcs/shared/layout';
import { DEFAULT_LAYOUT } from '@mcs/shared/layout';

import { iso } from './ids.ts';

/** A well-formed document hash; `n` gives a different one. */
export function layoutHash(n = 1): string {
  return `sha256:${n.toString(16).padStart(64, '0')}`;
}

/** A well-formed proposal id; `n` gives a different one. */
export function proposalId(n = 1): string {
  return `p-${n.toString(16).padStart(8, '0')}`;
}

export function makeLayoutSnapshot(overrides: Partial<LayoutGetResponse> = {}): LayoutGetResponse {
  return {
    enabled: true,
    revision: 1,
    hash: layoutHash(1),
    seq: 1,
    source: 'builtin',
    document: DEFAULT_LAYOUT,
    panels: {},
    pending: null,
    pendingCount: 0,
    driftOnDisk: false,
    slots: {},
    status: { state: 'ok', code: null },
    canUndo: false,
    ...overrides,
  };
}

export function makePendingSummary(overrides: Partial<PendingSummary> = {}): PendingSummary {
  return {
    id: proposalId(1),
    source: 'agent',
    createdAt: iso(-30),
    request: 'FIXTURE move the token panel',
    changes: [],
    findings: { errors: 0, warnings: 0 },
    candidateHash: layoutHash(2),
    ...overrides,
  };
}

export function makeProposal(overrides: Partial<Proposal> = {}): Proposal {
  return {
    schema: 'caw.proposal/1',
    id: proposalId(1),
    status: 'pending',
    source: 'agent',
    createdAt: iso(-30),
    expiresAt: iso(3600),
    base: { id: DEFAULT_LAYOUT.id, hash: layoutHash(1) },
    ops: null,
    doc: DEFAULT_LAYOUT,
    candidateHash: layoutHash(2),
    request: 'FIXTURE move the token panel',
    assumptions: [],
    changes: [],
    permissions: [],
    findings: [],
    file: null,
    ...overrides,
  };
}

export function makeMutationResponse(snapshot: LayoutGetResponse = makeLayoutSnapshot()): MutationResponse {
  return { applied: true, snapshot, findings: [] };
}

export function makeLayoutList(): LayoutListResponse {
  return {
    layouts: [
      { id: DEFAULT_LAYOUT.id, builtin: true, file: false, active: true, state: 'ok', title: null, findings: [] },
    ],
  };
}
