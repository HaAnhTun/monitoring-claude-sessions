// The drift rule and the tamper rule (ADR 0121).
// Drift: a working copy of the served layout that says something else than the applied document is a proposal that needs
// Apply. Tamper: while the store runs, it remembers the bytes of `active.json` and of the served revision file as it last
// trusted them; a change by anything else is undone from that memory, and what it held becomes a proposal. A cold start
// has no memory and trusts the files, which a process of the same user can write.
import path from 'node:path';

import {
  makeFinding,
  validateLayout,
  type ActivePointer,
  type LayoutDocument,
  type PanelCatalogue,
} from '@mcs/shared/layout';
import { isoMsZ } from '@mcs/shared';

import { layoutHashOf, type FilesIo, type Stored } from './files-io.ts';
import type { CustomizeFs } from './fs.ts';
import type { ServedLayout } from './history.ts';
import { historyFileName, layoutFileName } from './paths.ts';
import {
  UNREAD_BYTES_HASH,
  addedPermissions,
  bytesHashOf,
  changesOf,
  sizeFindings,
  type LayoutView,
  type ProposalDraft,
} from './proposals.ts';

// ---- drift -------------------------------------------------------------------------------------------------------------

/** The bytes of a working copy as the proposal about it names them; `null` when there is nothing to propose. */
function bytesHashOfCopy(stored: Stored<LayoutDocument>): string | null {
  switch (stored.state) {
    case 'ok':
    case 'corrupt':
    case 'newer':
      return bytesHashOf(stored.bytes);
    case 'too_large':
      return UNREAD_BYTES_HASH;
    // a file that is gone is no edit to apply, and a link or a file that cannot be read was not read
    case 'absent':
    case 'link':
    case 'unreadable':
      return null;
  }
}

/**
 * The proposal the working copy of the served layout calls for, or `null`. A change of the formatting alone is none. A
 * file that cannot be applied gives a proposal without a document, so that the person knows a broken edit is there.
 */
export async function driftDraft(view: LayoutView, catalogue: PanelCatalogue): Promise<ProposalDraft | null> {
  const { served } = view;
  const stored = await view.file(served.layout);
  const bytesHash = bytesHashOfCopy(stored);
  if (bytesHash === null) return null;
  if (stored.state === 'ok' && layoutHashOf(stored.value) === served.hash) return null;

  const draft = {
    source: 'disk',
    base: { id: served.layout, hash: served.hash },
    ops: null,
    file: { name: layoutFileName(served.layout), bytesHash },
  } as const;
  const unusable = (findings: ProposalDraft['findings']): ProposalDraft => ({
    ...draft,
    doc: null,
    candidateHash: null,
    changes: [],
    permissions: [],
    findings,
  });
  if (stored.state === 'too_large') return unusable([makeFinding('layout_too_large', '')]);
  if (stored.state === 'corrupt' || stored.state === 'newer') return unusable([...stored.findings]);
  if (stored.state !== 'ok') return null;

  const doc = stored.value;
  const findings = validateLayout(doc, catalogue, { base: served.doc });
  if (findings.some((finding) => finding.severity === 'error')) return unusable(findings);
  const oversize = sizeFindings(doc);
  if (oversize.length > 0) return unusable([...oversize]);
  return {
    ...draft,
    doc,
    candidateHash: layoutHashOf(doc),
    changes: changesOf(served.doc, doc),
    permissions: addedPermissions(served.doc, doc, catalogue),
    findings,
  };
}

// ---- tamper ------------------------------------------------------------------------------------------------------------

/** What the running store defends: the served layout, and the bytes of its two files. */
export interface Trusted {
  readonly served: ServedLayout;
  /** `bytes` is `null` for a pointer that could not be read in full; `absent` for none. */
  readonly pointer: { readonly absent: boolean; readonly bytes: Buffer | null };
  readonly revision: { readonly name: string; readonly bytes: Buffer } | null;
  /** The revision files that were there: any other one was made by someone else. */
  readonly history: ReadonlySet<string>;
}

const bytesOf = <T>(stored: Stored<T>): Buffer | null => ('bytes' in stored ? stored.bytes : null);

/** `null` when the files cannot be read well enough to defend them; the store tries again at its next look. */
export async function captureTrusted(io: FilesIo, served: ServedLayout): Promise<Trusted | null> {
  const pointer = await io.readPointer();
  if (pointer.state === 'link' || pointer.state === 'unreadable') return null;
  const history = new Set((await io.listRevisions()).map((entry) => entry.name));
  let revision: Trusted['revision'] = null;
  if (served.seq > 0) {
    const name = historyFileName(served.seq, served.hash);
    const bytes = bytesOf(await io.readRevision(name));
    if (bytes !== null) revision = { name, bytes };
  }
  return { served, pointer: { absent: pointer.state === 'absent', bytes: bytesOf(pointer) }, revision, history };
}

/** `newer`: a file of a later version took the place of a trusted one; it is never written over. */
export type Inspection = 'clean' | 'tampered' | 'newer';

export async function inspectTrusted(io: FilesIo, trusted: Trusted): Promise<Inspection> {
  const pointer = await io.readPointer();
  const revision = trusted.revision === null ? null : await io.readRevision(trusted.revision.name);
  const found: Inspection[] = [];

  const { absent, bytes } = trusted.pointer;
  const now = bytesOf(pointer);
  // a file that cannot be read for the moment says nothing: what is served comes from memory either way
  if (pointer.state !== 'unreadable') {
    const same = absent
      ? pointer.state === 'absent'
      : bytes === null
        ? pointer.state === 'too_large'
        : now?.equals(bytes) === true;
    if (!same) found.push(pointer.state === 'newer' ? 'newer' : 'tampered');
  }
  if (revision !== null && revision.state !== 'unreadable') {
    const text = bytesOf(revision);
    const same = text !== null && trusted.revision !== null && text.equals(trusted.revision.bytes);
    if (!same) found.push(revision.state === 'newer' ? 'newer' : 'tampered');
  }
  if (found.includes('newer')) return 'newer';
  return found.length > 0 ? 'tampered' : 'clean';
}

export interface Restored {
  /** The documents the foreign change would have applied, without the trusted one. */
  readonly foreign: readonly LayoutDocument[];
}

const pointerText = (served: ServedLayout, nowMs: number): string => {
  const pointer: ActivePointer = {
    schema: 'caw.active/1',
    layout: served.layout,
    hash: served.hash,
    seq: served.seq,
    appliedAt: isoMsZ(nowMs),
    by: 'system',
  };
  return `${JSON.stringify(pointer, null, 2)}\n`;
};

/**
 * Under the instance mutex: the two files are what they were, and a revision file the foreign pointer brought with it is
 * gone. `state_unwritable` when a folder of the store became a link.
 */
export async function restoreTrusted(io: FilesIo, fs: CustomizeFs, trusted: Trusted, nowMs: number): Promise<Restored> {
  await io.assertFolders();
  const { served, revision } = trusted;
  const foreign = new Map<string, LayoutDocument>();
  const take = (stored: Stored<{ readonly doc: LayoutDocument }>): void => {
    if (stored.state !== 'ok') return;
    const hash = layoutHashOf(stored.value.doc);
    if (hash !== served.hash) foreign.set(hash, stored.value.doc);
  };

  const pointer = await io.readPointer();
  const named = pointer.state === 'ok' ? historyFileName(pointer.value.seq, pointer.value.hash) : null;
  if (named !== null) take(await io.readRevision(named));
  if (revision !== null) {
    take(await io.readRevision(revision.name));
    await fs.writeAtomic(path.join(io.paths.history, revision.name), revision.bytes);
  }

  if (trusted.pointer.bytes !== null) await fs.writeAtomic(io.paths.active, trusted.pointer.bytes);
  else if (served.seq === 0) await fs.remove(io.paths.active);
  else await fs.writeAtomic(io.paths.active, pointerText(served, nowMs));

  if (named !== null && !trusted.history.has(named) && (await io.readRevision(named)).state !== 'newer') {
    await io.removeRevision(named);
  }
  return { foreign: [...foreign.values()] };
}
