// The commit protocol (ADR 0121), for every kind of change. The caller holds the instance mutex, has read the state under
// it and has validated the document. The order is: the revision file, the working copy, then `active.json`, whose atomic
// rename is the commit point. Everything that can refuse the change is asked before the first write.
import {
  BUILTIN_LAYOUTS,
  LAYOUT_MAX_BYTES,
  formatLayout,
  jsonShapeFindings,
  makeFinding,
  normalizeLayout,
  utf8ByteLength,
  type ActivePointer,
  type LayoutDocument,
  type Revision,
} from '@mcs/shared/layout';
import { isoMsZ, type Clock } from '@mcs/shared';

import type { WorkspaceRef } from '../workspace/paths.ts';
import { appendCustomizeAudit, type CustomizeAuditAction } from './audit.ts';
import { CustomizeError, layoutHashOf, type FilesIo } from './files-io.ts';
import { pruneHistory, removeUncommitted, type ActiveState } from './history.ts';
import { historyFileName } from './paths.ts';

export interface CommitEnv {
  readonly io: FilesIo;
  readonly ws: WorkspaceRef;
  readonly clock: Clock;
  /** A failure after the commit: a code, never a path or a content. */
  readonly report: (code: 'layout_audit_failed' | 'layout_prune_failed') => void;
}

export interface CommitInput {
  readonly state: ActiveState;
  /** Validated; becomes the served document. */
  readonly doc: LayoutDocument;
  readonly kind: Revision['kind'];
  readonly by: Revision['by'];
  /** `keep`: the working copy is not touched (a reset). */
  readonly workingCopy: 'write' | 'keep';
  /** The caller moved the working copy to `trash/` as part of this change. */
  readonly movedWorkingCopy?: boolean;
  /** A revision of the same drag sequence that this one replaces; removed after the commit. */
  readonly replaces?: { readonly seq: number; readonly hash: string } | undefined;
  readonly proposal?: string;
  readonly rollbackOf?: number;
  readonly audit: CustomizeAuditAction;
  /** How many warnings the validator had for the document. */
  readonly warnings: number;
}

/**
 * Refuses before anything is written: a linked folder or pointer (`state_unwritable`), and a pointer of a newer version,
 * which makes the whole store read-only (`schema_newer`).
 */
export async function assertWritable(io: FilesIo, state: ActiveState): Promise<void> {
  await io.assertFolders();
  if (state.pointer.state === 'newer') throw new CustomizeError('schema_newer');
  if (state.pointer.state === 'link' || state.pointer.state === 'unreadable') {
    throw new CustomizeError('state_unwritable');
  }
}

type WorkingCopyStep =
  { readonly write: false } | { readonly write: true; readonly keep: 'nothing' | 'move' | Uint8Array };

/** What to do with `layouts/<id>.json`, decided before the first write. */
async function planWorkingCopy(io: FilesIo, state: ActiveState, doc: LayoutDocument): Promise<WorkingCopyStep> {
  const existing = await io.readLayout(doc.id);
  const hash = layoutHashOf(doc);
  switch (existing.state) {
    case 'newer':
      throw new CustomizeError('schema_newer', existing.findings);
    case 'link':
    case 'unreadable':
      throw new CustomizeError('state_unwritable');
    case 'absent': {
      // no shadow for a built-in that is applied as it is
      const builtin = BUILTIN_LAYOUTS.find((one) => one.id === doc.id);
      return builtin !== undefined && layoutHashOf(builtin) === hash
        ? { write: false }
        : { write: true, keep: 'nothing' };
    }
    case 'too_large':
      return { write: true, keep: 'move' };
    case 'corrupt':
      return { write: true, keep: existing.bytes };
    case 'ok': {
      const found = layoutHashOf(existing.value);
      if (found === hash) return { write: false };
      // an edit that was never applied is kept before it is written over
      return { write: true, keep: found === state.served.hash ? 'nothing' : existing.bytes };
    }
  }
}

const pointerOf = (revision: Revision): ActivePointer => ({
  schema: 'caw.active/1',
  layout: revision.layout,
  hash: revision.hash,
  seq: revision.seq,
  appliedAt: revision.at,
  by: revision.by,
  ...(revision.proposal === undefined ? {} : { proposal: revision.proposal }),
});

/** Keeps what the working copy holds when that is needed, then writes the applied document over it. */
async function writeWorkingCopy(env: CommitEnv, revision: Revision, copy: WorkingCopyStep): Promise<void> {
  const { io, clock } = env;
  if (!copy.write) return;
  if (copy.keep === 'move') await io.moveToTrash(revision.layout, clock.now());
  else if (copy.keep !== 'nothing') await io.copyToTrash(revision.layout, copy.keep, clock.now());
  await io.writeLayout(revision.doc);
}

/** Up to and including the commit point. Returns whether the working copy was written. */
async function writeAll(
  env: CommitEnv,
  input: CommitInput,
  revision: Revision,
  copy: WorkingCopyStep,
): Promise<boolean> {
  const { io } = env;
  await io.sweepTemporaries();
  await removeUncommitted(io, revision.seq);
  await io.keepBadPointer(input.state.pointer);
  await io.writeRevision(revision);
  let written = copy.write;
  try {
    await writeWorkingCopy(env, revision, copy);
  } catch (error) {
    // as in `leftAlone`: a file that is read-only or held by another program does not keep the broken layout applied, and
    // one whose text could not be kept in `trash/` is not written over
    if (input.kind !== 'rollback') throw error;
    written = false;
  }
  await io.writePointer(pointerOf(revision));
  return written;
}

/**
 * A rollback is the store's own repair: a working copy that cannot be written over stays as it is and does not keep the
 * broken layout applied.
 */
function leftAlone(error: unknown): WorkingCopyStep {
  if (error instanceof CustomizeError) return { write: false };
  throw error;
}

/** Runs the protocol and returns the state after it. A failure before the commit point is `state_unwritable`. */
export async function commitRevision(env: CommitEnv, input: CommitInput): Promise<ActiveState> {
  const { io, ws, clock } = env;
  const doc = normalizeLayout(input.doc);
  if (utf8ByteLength(formatLayout(doc)) > LAYOUT_MAX_BYTES) {
    throw new CustomizeError('layout_invalid', [makeFinding('layout_too_large', '')]);
  }
  // the schema adds its defaults to a file, so a file within the limits can give a document that could not be read back
  const shape = jsonShapeFindings(doc);
  if (shape.length > 0) throw new CustomizeError('layout_invalid', shape);
  const revision: Revision = {
    schema: 'caw.revision/1',
    seq: Math.max(input.state.topSeq, input.state.served.seq) + 1,
    layout: doc.id,
    hash: layoutHashOf(doc),
    kind: input.kind,
    by: input.by,
    at: isoMsZ(clock.now()),
    ...(input.proposal === undefined ? {} : { proposal: input.proposal }),
    ...(input.rollbackOf === undefined ? {} : { rollbackOf: input.rollbackOf }),
    doc,
  };
  const planned: Promise<WorkingCopyStep> =
    input.workingCopy === 'write' ? planWorkingCopy(io, input.state, doc) : Promise.resolve({ write: false });
  const copy = await (input.kind === 'rollback' ? planned.catch(leftAlone) : planned);

  let written: boolean;
  try {
    written = await writeAll(env, input, revision, copy);
  } catch (error) {
    if (error instanceof CustomizeError) throw error;
    throw new CustomizeError('state_unwritable', undefined, error);
  }

  // committed: what fails from here on is reported, and the change stands
  const { seq, hash, layout } = revision;
  await appendCustomizeAudit(
    ws,
    {
      ...input.audit,
      layout,
      seq,
      by: revision.by,
      warnings: input.warnings,
      workingCopy: written || input.movedWorkingCopy === true,
    },
    clock.now(),
  ).catch(() => {
    env.report('layout_audit_failed');
  });
  try {
    if (input.replaces !== undefined) {
      await io.removeRevision(historyFileName(input.replaces.seq, input.replaces.hash));
    }
    await pruneHistory(io, seq);
  } catch {
    env.report('layout_prune_failed');
  }
  return {
    served: { layout, hash, seq, source: 'revision', doc },
    pointer: { state: 'ok', value: pointerOf(revision), bytes: Buffer.alloc(0) },
    code: null,
    topSeq: seq,
  };
}
