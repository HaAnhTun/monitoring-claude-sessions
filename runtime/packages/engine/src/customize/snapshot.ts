// What `GET /layout` serves, and its ETag (ADR 0122). It is put together from memory: the served layout, the newest
// proposal that waits, which panel types can run here and which slots are bound. It names no session.
import {
  PENDING_CHANGES_MAX,
  type LayoutGetResponse,
  type PanelCatalogue,
  type PendingSummary,
  type Proposal,
} from '@mcs/shared/layout';

import type { CustomizeStatusCode, ServedLayout } from './history.ts';
import type { SlotBinding } from './slots.ts';

export interface LayoutResponse {
  /** `W/"<revision>-<the first 12 digits of the hash>"`. */
  readonly etag: string;
  readonly body: LayoutGetResponse;
}

export interface ResponseParts {
  readonly snapshot: ServedLayout & {
    readonly canUndo: boolean;
    readonly enabled: boolean;
    readonly status: { readonly state: 'ok' | 'degraded'; readonly code: CustomizeStatusCode | null };
  };
  /** The proposals that wait, the newest first. */
  readonly pending: readonly Proposal[];
  readonly catalogue: PanelCatalogue;
  readonly slots: Readonly<Record<string, SlotBinding>>;
  readonly slotsVersion: number;
}

export function pendingSummaryOf(proposal: Proposal): PendingSummary {
  const { id, source, createdAt, request, changes, findings, candidateHash } = proposal;
  const count = (severity: 'error' | 'warning'): number => findings.filter((one) => one.severity === severity).length;
  return {
    id,
    source,
    createdAt,
    request,
    changes: changes.slice(0, PENDING_CHANGES_MAX),
    findings: { errors: count('error'), warnings: count('warning') },
    candidateHash,
  };
}

function panelsOf({ snapshot, catalogue }: ResponseParts): LayoutGetResponse['panels'] {
  return Object.fromEntries(
    Object.entries(snapshot.doc.panels).map(([id, { use }]) => {
      const facts = catalogue.get(use);
      const available = facts?.available === true;
      const reason = available ? undefined : facts?.reason;
      return [id, reason === undefined ? { available } : { available, reason }];
    }),
  );
}

function bodyOf(parts: ResponseParts): Omit<LayoutGetResponse, 'revision' | 'document'> {
  const { snapshot, pending, slots } = parts;
  const [newest] = pending;
  return {
    enabled: snapshot.enabled,
    hash: snapshot.hash,
    seq: snapshot.seq,
    source: snapshot.source === 'revision' ? 'user' : snapshot.source,
    panels: panelsOf(parts),
    pending: newest === undefined ? null : pendingSummaryOf(newest),
    pendingCount: pending.length,
    driftOnDisk: pending.some((one) => one.source === 'disk' && one.base.id === snapshot.layout),
    slots: Object.fromEntries(
      Object.keys(slots)
        .sort()
        .map((slot) => [slot, { bound: true as const }]),
    ),
    status: snapshot.status,
    canUndo: snapshot.canUndo,
  };
}

/**
 * The revision grows when what is served differs from the last answer, or a binding changed. It starts at the time the
 * store was made, so a tag of an earlier run of the server is never used again for other content.
 */
export function createResponder(firstRevision: number): (parts: ResponseParts) => LayoutResponse {
  let revision = firstRevision;
  let last: string | null = null;

  return (parts) => {
    const body = bodyOf(parts);
    // the hash stands for the document
    const key = JSON.stringify([body, parts.slotsVersion]);
    if (last !== null && key !== last) revision += 1;
    last = key;
    const hash12 = body.hash.slice('sha256:'.length, 'sha256:'.length + 12);
    return {
      etag: `W/"${String(revision)}-${hash12}"`,
      body: { ...body, revision, document: parts.snapshot.doc },
    };
  };
}

const opaque = (tag: string): string => (tag.startsWith('W/') ? tag.slice(2) : tag);

/** Whether an `If-None-Match` header, a list compared weakly (RFC 9110), holds the tag. */
export function matchesEtag(ifNoneMatch: string | undefined, etag: string): boolean {
  return (ifNoneMatch ?? '')
    .split(',')
    .map((tag) => tag.trim())
    .some((tag) => tag === '*' || opaque(tag) === opaque(etag));
}
