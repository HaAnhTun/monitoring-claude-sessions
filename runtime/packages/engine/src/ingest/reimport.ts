// Import transcripts again (CAW-158, `mcs db reimport`): the import cursors of the tracked files go back to the start, so the
// next server start reads every file again and stores what an earlier write lost (CAW-146: the writer dropped the items it
// could not store and moved the cursor past their lines). Nothing is deleted: a record that is stored already is recognised
// by the dedupe rules (02 4.4, 6.2) and adds nothing, so only the missing rows appear. The per-file record counters of
// `usage_files` count the second read too; no rollup and no view reads them.
//
// A file that is not on disk keeps its cursors (there is nothing to read), and so does a retired file (retention removed its
// session on purpose). A file above `import.backfillMaxBytes` whose backfill was not skipped keeps them too (CAW-212): it
// was under the limit when its head was read, and a second read would skip its middle and mark it `skipped_backfill`.
// Only a stopped instance may be reset: a running importer holds the cursors in memory.
import { stat } from 'node:fs/promises';

import type { InstanceDb, RepoContext } from '../db/open.ts';
import { IngestErrorsRepo } from '../db/repos/ingest-errors.ts';
import { TranscriptFilesRepo, type TranscriptFileRow } from '../db/repos/transcript-files.ts';
import { withWriteTx } from '../db/write.ts';
import type { ImportSettings } from './transcripts/importer.ts';

/** The `import.*` settings that decide how much of a file a second read would take (02 5.5). */
export type ImportResetLimits = Pick<ImportSettings, 'tailWindowBytes' | 'backfillMaxBytes'>;

export interface ImportResetPlan {
  /** `transcript_files.id` of the files to read again. */
  readonly fileIds: readonly number[];
  /** Their size on disk, together. */
  readonly bytes: number;
  /** Tracked files that are not on disk any more: what they held cannot be read again. */
  readonly missing: number;
  /** Files left as they are because a second read would skip their backfill. */
  readonly tooLarge: number;
  /** `PERSIST_FAILED` records of the database (retention keeps the newest ones only). */
  readonly lostRecords: number;
}

const MAX_FILES = 1_000_000;

async function sizeOnDisk(path: string): Promise<number | null> {
  try {
    const entry = await stat(path);
    return entry.isFile() ? entry.size : null;
  } catch {
    return null;
  }
}

/**
 * Whether reading the file again would lose part of what is stored as read: the importer skips the backfill of a file that is
 * above the limit, unless the head and the tail window cover it. A file that was skipped already, or whose head was never
 * read, has nothing of that to lose.
 */
function wouldSkipBackfill(file: TranscriptFileRow, size: number, limits: ImportResetLimits): boolean {
  if (file.usageState === 'skipped_backfill' || file.headEnd === 0) return false;
  return size > Math.max(limits.backfillMaxBytes, limits.tailWindowBytes);
}

/** What a reset would do with the import settings the next start has. Reads only. */
export async function planImportReset(
  db: InstanceDb,
  scope: RepoContext,
  limits: ImportResetLimits,
): Promise<ImportResetPlan> {
  const tracked = new TranscriptFilesRepo(db)
    .listByStates(scope, ['active', 'missing', 'unreadable', 'untracked'], MAX_FILES)
    // a workflow status file is a small document that discovery reads whole whenever it changes: it has no cursor to reset
    .filter((file) => file.kind !== 'workflow_status');
  const fileIds: number[] = [];
  let bytes = 0;
  let missing = 0;
  let tooLarge = 0;
  for (const file of tracked) {
    const size = await sizeOnDisk(file.path);
    if (size === null) {
      missing += 1;
    } else if (wouldSkipBackfill(file, size, limits)) {
      tooLarge += 1;
    } else {
      fileIds.push(file.id);
      bytes += size;
    }
  }
  const lostRecords = new IngestErrorsRepo(db).countByCodeSince(scope, 'PERSIST_FAILED', 0);
  return { fileIds, bytes, missing, tooLarge, lostRecords };
}

/** Puts the cursors of the files of `plan` back to the start, all of them in one transaction. */
export function resetImportCursors(db: InstanceDb, scope: RepoContext, plan: ImportResetPlan): void {
  const files = new TranscriptFilesRepo(db);
  withWriteTx(db, scope, (tx) => {
    for (const id of plan.fileIds) files.restartImport(scope, tx, id);
  });
}
