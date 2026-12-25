// The applied revisions (ADR 0121). `history/` is an append-only log, and the served document always comes from it, never
// from the editable working copy: the revision the pointer names, or on a cold start that cannot use it, the previous valid
// one and then the built-in.
import {
  DEFAULT_LAYOUT,
  HISTORY_KEEP,
  normalizeLayout,
  type ActivePointer,
  type LayoutDocument,
  type Revision,
} from '@mcs/shared/layout';

import { layoutHashOf, type FilesIo, type Stored } from './files-io.ts';
import { historyFileName, type HistoryName } from './paths.ts';

/** Why the served layout is not what the files say. */
export type CustomizeStatusCode = 'active_unreadable' | 'schema_newer' | 'tampered' | 'settings_unreadable';

export interface ServedLayout {
  readonly layout: string;
  readonly hash: string;
  /** 0 for the built-in before any change. */
  readonly seq: number;
  readonly source: 'builtin' | 'revision' | 'fallback';
  readonly doc: LayoutDocument;
}

export interface ActiveState {
  readonly served: ServedLayout;
  readonly pointer: Stored<ActivePointer>;
  readonly code: CustomizeStatusCode | null;
  /** The highest number that is committed; a revision above it never was. */
  readonly topSeq: number;
}

export type RevisionSummary = Omit<Revision, 'doc' | 'schema'>;

/** What reading the history takes: the store, or the part of it that a running store vouches for. */
export type RevisionReader = Pick<FilesIo, 'listRevisions' | 'readRevision'>;

export function builtinServed(source: 'builtin' | 'fallback'): ServedLayout {
  const doc = normalizeLayout(DEFAULT_LAYOUT);
  return { layout: doc.id, hash: layoutHashOf(doc), seq: 0, source, doc };
}

/** The revision of a file, only when its name, its fields and its document agree. */
async function validRevision(io: RevisionReader, { name, seq }: HistoryName): Promise<Revision | null> {
  const stored = await io.readRevision(name);
  if (stored.state !== 'ok') return null;
  const revision = stored.value;
  const agrees =
    revision.seq === seq &&
    historyFileName(revision.seq, revision.hash) === name &&
    revision.doc.id === revision.layout &&
    layoutHashOf(revision.doc) === revision.hash;
  return agrees ? revision : null;
}

/** The valid revisions there are now, hash by file name: what a store that starts to run vouches for. */
export async function revisionHashes(io: RevisionReader): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const entry of await io.listRevisions()) {
    const revision = await validRevision(io, entry);
    if (revision !== null) found.set(entry.name, revision.hash);
  }
  return found;
}

/**
 * The history that undo and rollback of a running store use (ADR 0121, the tamper rule): a revision that was not there at
 * its start and that it did not write was put there by someone else, and is never applied.
 */
export function vouchedHistory(io: RevisionReader, vouched: ReadonlyMap<string, string>): RevisionReader {
  return {
    listRevisions: async () => (await io.listRevisions()).filter(({ name }) => vouched.has(name)),
    async readRevision(name) {
      const stored = await io.readRevision(name);
      return stored.state !== 'ok' || stored.value.hash === vouched.get(name) ? stored : { state: 'absent' };
    },
  };
}

/** The newest valid revision with a number below `below` whose document is not the one with the hash `unlike`. */
export async function latestRevision(
  io: RevisionReader,
  below = Number.POSITIVE_INFINITY,
  unlike?: string,
): Promise<Revision | null> {
  for (const entry of await io.listRevisions()) {
    if (entry.seq >= below) continue;
    const revision = await validRevision(io, entry);
    if (revision !== null && revision.hash !== unlike) return revision;
  }
  return null;
}

export async function revisionAt(io: RevisionReader, seq: number): Promise<Revision | null> {
  for (const entry of await io.listRevisions()) {
    if (entry.seq !== seq) continue;
    const revision = await validRevision(io, entry);
    if (revision !== null) return revision;
  }
  return null;
}

const servedOf = (revision: Revision, source: 'revision' | 'fallback'): ServedLayout => ({
  layout: revision.layout,
  hash: revision.hash,
  seq: revision.seq,
  source,
  doc: revision.doc,
});

async function fallback(io: FilesIo, below?: number): Promise<ServedLayout> {
  const revision = await latestRevision(io, below);
  return revision === null ? builtinServed('fallback') : servedOf(revision, 'fallback');
}

/** What the files say is applied. Reads only: a first run needs no write. */
export async function resolveActive(io: FilesIo): Promise<ActiveState> {
  const pointer = await io.readPointer();
  // without a pointer nothing was ever committed: a revision file beside it is from a change that did not finish
  if (pointer.state === 'absent') return { served: builtinServed('builtin'), pointer, code: null, topSeq: 0 };
  if (pointer.state !== 'ok') {
    const topSeq = (await io.listRevisions())[0]?.seq ?? 0;
    const code = pointer.state === 'newer' ? 'schema_newer' : 'active_unreadable';
    return { served: await fallback(io), pointer, code, topSeq };
  }
  const { seq, hash, layout } = pointer.value;
  const named = await validRevision(io, { name: historyFileName(seq, hash), seq });
  if (named !== null && named.hash === hash && named.layout === layout) {
    return { served: servedOf(named, 'revision'), pointer, code: null, topSeq: seq };
  }
  return { served: await fallback(io, seq), pointer, code: 'active_unreadable', topSeq: seq };
}

function summaryOf(revision: Revision): RevisionSummary {
  const { seq, layout, hash, kind, by, at, proposal, rollbackOf } = revision;
  return {
    seq,
    layout,
    hash,
    kind,
    by,
    at,
    ...(proposal === undefined ? {} : { proposal }),
    ...(rollbackOf === undefined ? {} : { rollbackOf }),
  };
}

/** The committed revisions, the newest first. */
export async function listSummaries(io: RevisionReader, topSeq: number): Promise<RevisionSummary[]> {
  const summaries: RevisionSummary[] = [];
  for (const entry of await io.listRevisions()) {
    if (entry.seq > topSeq) continue;
    const revision = await validRevision(io, entry);
    if (revision === null) continue;
    summaries.push(summaryOf(revision));
  }
  return summaries;
}

/**
 * Removes the revision files that already have the number about to be used: they are from a change that never committed.
 * No other file is touched, so a pointer that was removed by hand does not take the history with it.
 */
export async function removeUncommitted(io: FilesIo, seq: number): Promise<void> {
  for (const entry of await io.listRevisions()) {
    if (entry.seq !== seq) continue;
    if ((await io.readRevision(entry.name)).state !== 'newer') await io.removeRevision(entry.name);
  }
}

/** Keeps the newest `HISTORY_KEEP` revisions up to the active one, which is therefore never removed. */
export async function pruneHistory(io: FilesIo, activeSeq: number): Promise<void> {
  const committed = (await io.listRevisions()).filter((entry) => entry.seq <= activeSeq);
  for (const entry of committed.slice(HISTORY_KEEP)) await io.removeRevision(entry.name);
}
