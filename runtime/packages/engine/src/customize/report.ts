// The render reports and the guarded rollback (ADR 0122, invariant I8). The reports are memory only: the newest of each
// client. A report is what a client claims, so one that says it could not render counts only from a client that was seen
// rendering that layout, a layout is rolled back once, and never to one that failed before.
import {
  REPORT_MAX_CLIENTS,
  REPORT_TTL_MS,
  RenderReportSchema,
  validateLayout,
  type LayoutDocument,
  type PanelCatalogue,
  type RenderReport,
  type ReportSummary,
} from '@mcs/shared/layout';
import type { Clock } from '@mcs/shared';

import { CustomizeError } from './files-io.ts';
import { builtinServed, latestRevision, listSummaries, type RevisionReader, type ServedLayout } from './history.ts';

export const ROLLBACK_MIN_INTERVAL_MS = 60_000;

export interface PostedReport {
  readonly report: RenderReport;
  /** Before this report, the client said within the TTL that it rendered this hash in a visible tab. */
  readonly seenRendering: boolean;
}

export interface ReportRing {
  /** `layout_invalid` for anything that is not a `RenderReport`; nothing of it is kept. */
  post(value: unknown): PostedReport;
  /** The newest first. */
  summary(): ReportSummary;
}

interface Entry {
  readonly report: RenderReport;
  readonly atMs: number;
  readonly rendered: { readonly hash: string; readonly atMs: number } | null;
}

export function createReportRing(clock: Clock): ReportRing {
  // in the order of the last post of each client: the first one was silent longest
  const entries = new Map<string, Entry>();

  const dropOld = (nowMs: number): void => {
    for (const [clientId, entry] of entries) {
      if (nowMs - entry.atMs > REPORT_TTL_MS) entries.delete(clientId);
    }
  };

  return {
    post(value) {
      const parsed = RenderReportSchema.safeParse(value);
      if (!parsed.success) throw new CustomizeError('layout_invalid');
      const report = parsed.data;
      const atMs = clock.now();
      dropOld(atMs);
      const before = entries.get(report.clientId)?.rendered ?? null;
      const rendered = report.ok && report.visibility === 'visible' ? { hash: report.layoutHash, atMs } : before;
      entries.delete(report.clientId);
      entries.set(report.clientId, { report, atMs, rendered });
      if (entries.size > REPORT_MAX_CLIENTS) {
        const [silent] = entries.keys();
        if (silent !== undefined) entries.delete(silent);
      }
      const seenRendering = before?.hash === report.layoutHash && atMs - before.atMs <= REPORT_TTL_MS;
      return { report, seenRendering };
    },
    summary() {
      const nowMs = clock.now();
      dropOld(nowMs);
      const clients = [...entries.values()]
        .reverse()
        .map(({ report, atMs }) => ({ ...report, ageSeconds: Math.max(0, Math.floor((nowMs - atMs) / 1_000)) }));
      return { clients };
    },
  };
}

/** The rollback that is wanted, and what was rolled back. A hash is remembered only once its rollback is committed. */
export interface RollbackGuard {
  /** The hash that waits for its rollback. */
  readonly pending: string | null;
  readonly failed: ReadonlySet<string>;
  /** False for a hash that was rolled back, and within 60 seconds of the last rollback. */
  request(hash: string): boolean;
  committed(hash: string): void;
  /** Gives the request up without remembering the hash. */
  drop(hash: string): void;
  clear(): void;
}

export function createRollbackGuard(clock: Clock): RollbackGuard {
  const failed = new Set<string>();
  let pending: string | null = null;
  let lastAtMs: number | null = null;

  return {
    failed,
    get pending() {
      return pending;
    },
    request(hash) {
      if (failed.has(hash)) return false;
      if (lastAtMs !== null && clock.now() - lastAtMs < ROLLBACK_MIN_INTERVAL_MS) return false;
      pending = hash;
      return true;
    },
    committed(hash) {
      failed.add(hash);
      lastAtMs = clock.now();
      if (pending === hash) pending = null;
    },
    drop(hash) {
      if (pending === hash) pending = null;
    },
    clear() {
      pending = null;
    },
  };
}

/** The hashes that the committed rollback revisions name: the marker that survives a restart, as long as history does. */
export async function markedFailures(io: RevisionReader, topSeq: number): Promise<Set<string>> {
  const summaries = await listSummaries(io, topSeq);
  const hashes = new Map(summaries.map((revision) => [revision.seq, revision.hash]));
  return new Set(
    summaries.flatMap(({ rollbackOf }) => (rollbackOf === undefined ? [] : (hashes.get(rollbackOf) ?? []))),
  );
}

/**
 * The document a rollback commits: the newest earlier revision that did not fail and is still valid here, else the
 * built-in; `null` when nothing is left. `failed` holds the hash of the served layout.
 */
export async function rollbackTarget(
  io: RevisionReader,
  served: ServedLayout,
  failed: ReadonlySet<string>,
  catalogue: PanelCatalogue,
): Promise<LayoutDocument | null> {
  const usable = (doc: LayoutDocument): boolean =>
    validateLayout(doc, catalogue, { base: served.doc }).every((finding) => finding.severity !== 'error');
  let below = served.seq;
  for (;;) {
    const revision = await latestRevision(io, below);
    if (revision === null) break;
    if (!failed.has(revision.hash) && usable(revision.doc)) return revision.doc;
    below = revision.seq;
  }
  const builtin = builtinServed('builtin');
  return failed.has(builtin.hash) ? null : builtin.doc;
}
