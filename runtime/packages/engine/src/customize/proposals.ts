// Proposals (ADR 0121): a change that waits for the person. A proposal is never amended or rebased; a stale one is answered
// by proposing again. Its status moves from `pending` to `applied`, `rejected`, `stale` or `expired` and never back, and
// only a pending one can be applied. The files are in a folder that other processes of the user can write, so a file is
// believed only when its name, its fields and the hash of its document agree, and Apply validates the document again.
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';

import {
  BUILTIN_LAYOUTS,
  CHANGES_MAX,
  LAYOUT_MAX_BYTES,
  MAX_OPS_PER_BATCH,
  PROPOSALS_KEEP,
  PROPOSALS_PENDING_MAX,
  PROPOSAL_TTL_MS,
  ProposalIdSchema,
  ProposalSchema,
  applyOps,
  diffLayouts,
  formatLayout,
  isPlainObject,
  jsonShapeFindings,
  makeFinding,
  normalizeLayout,
  parseLayoutText,
  utf8ByteLength,
  validateLayout,
  type Finding,
  type LayoutChange,
  type LayoutDocument,
  type LayoutOp,
  type PanelCatalogue,
  type Proposal,
} from '@mcs/shared/layout';
import { isoMsZ } from '@mcs/shared';

import { CustomizeError, layoutHashOf, type FilesIo, type Stored } from './files-io.ts';
import type { CustomizeFs } from './fs.ts';
import type { ServedLayout } from './history.ts';
import { isLayoutId } from './paths.ts';

const PROPOSAL_MAX_BYTES = 2 * LAYOUT_MAX_BYTES;
/** Files of `proposals/` that are read at most; the store itself never leaves more than it keeps. */
const PROPOSALS_READ_MAX = 4 * PROPOSALS_KEEP;
const PERMISSIONS_MAX = 16;
/** Stands for the bytes of a working copy that is too large to be read. */
export const UNREAD_BYTES_HASH = `sha256:${createHash('sha256').update('layout_too_large').digest('hex')}`;

export const bytesHashOf = (bytes: Uint8Array): string => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

export interface ProposeInput {
  /** An agent through the CLI, or a person. A `disk` proposal is made by the store alone. */
  readonly source: 'agent' | 'person';
  /** The layout the change starts from; without it the served one, or the layout `doc` names. */
  readonly base?: string | undefined;
  /** The id of a new layout. */
  readonly as?: string | undefined;
  /** Exactly one of `ops` and `doc`. */
  readonly ops?: readonly LayoutOp[] | undefined;
  readonly doc?: unknown;
  readonly request?: string | undefined;
  readonly assumptions?: readonly string[] | undefined;
}

export type ProposeResult =
  | { readonly proposal: Proposal; readonly existing: boolean; readonly unchanged: false }
  /** The served layout already is what was asked for: there is nothing to apply. */
  | { readonly proposal: null; readonly existing: false; readonly unchanged: true };

/** What a proposal holds beside its id, its status and its times. */
export type ProposalDraft = Pick<
  Proposal,
  'source' | 'base' | 'ops' | 'doc' | 'candidateHash' | 'changes' | 'permissions' | 'findings' | 'file'
> &
  Partial<Pick<Proposal, 'as' | 'request' | 'assumptions'>>;

// ---- what a proposal is judged against ---------------------------------------------------------------------------------

/** `unknown`: the file of the layout cannot be used, so nothing is said about it. */
export type CurrentLayout =
  | { readonly state: 'known'; readonly doc: LayoutDocument; readonly hash: string }
  | { readonly state: 'absent' | 'unknown' };

export interface LayoutView {
  readonly served: ServedLayout;
  /** The working copy of a layout; `absent` when there is none. */
  file(id: string): Promise<Stored<LayoutDocument>>;
  /** What an apply to this layout would replace: the served document, the working copy or the built-in. */
  current(id: string): Promise<CurrentLayout>;
}

/** The files are read when first asked for, and once. */
export function createLayoutView(io: FilesIo, served: ServedLayout): LayoutView {
  let listed: Promise<Set<string>> | null = null;
  const files = new Map<string, Promise<Stored<LayoutDocument>>>();

  const read = async (id: string): Promise<Stored<LayoutDocument>> => {
    listed ??= io.listLayoutIds().then((ids) => new Set(ids));
    return (await listed).has(id) ? io.readLayout(id) : { state: 'absent' };
  };
  const file = (id: string): Promise<Stored<LayoutDocument>> => {
    const found = files.get(id) ?? read(id);
    files.set(id, found);
    return found;
  };

  return {
    served,
    file,
    async current(id) {
      if (id === served.layout) return { state: 'known', doc: served.doc, hash: served.hash };
      const stored = await file(id);
      if (stored.state === 'ok') return { state: 'known', doc: stored.value, hash: layoutHashOf(stored.value) };
      if (stored.state !== 'absent') return { state: 'unknown' };
      const builtin = BUILTIN_LAYOUTS.find((layout) => layout.id === id);
      return builtin === undefined
        ? { state: 'absent' }
        : { state: 'known', doc: builtin, hash: layoutHashOf(normalizeLayout(builtin)) };
    },
  };
}

/** Whether a working copy still holds what a `disk` proposal was made from. */
export function holdsProposal(stored: Stored<LayoutDocument>, proposal: Proposal): boolean {
  switch (stored.state) {
    case 'ok':
      return proposal.candidateHash === null
        ? bytesHashOf(stored.bytes) === proposal.file?.bytesHash
        : layoutHashOf(stored.value) === proposal.candidateHash;
    case 'corrupt':
    case 'newer':
      return bytesHashOf(stored.bytes) === proposal.file?.bytesHash;
    case 'too_large':
      return proposal.file?.bytesHash === UNREAD_BYTES_HASH;
    case 'absent':
    case 'link':
    case 'unreadable':
      return false;
  }
}

async function isStale(proposal: Proposal, view: LayoutView): Promise<boolean> {
  if (proposal.source === 'disk' && proposal.file !== null) {
    const stored = await view.file(proposal.base.id);
    if (stored.state !== 'link' && stored.state !== 'unreadable' && !holdsProposal(stored, proposal)) return true;
  }
  // a new layout replaces none; the document says whether it is one, not the `as` its file claims
  if (proposal.doc !== null && proposal.doc.id !== proposal.base.id) return false;
  const current = await view.current(proposal.base.id);
  return current.state === 'absent' || (current.state === 'known' && current.hash !== proposal.base.hash);
}

/** The proposal as it is now; the same object when nothing changed. */
export async function settle(proposal: Proposal, nowMs: number, view: LayoutView): Promise<Proposal> {
  if (proposal.status !== 'pending') return proposal;
  if (nowMs >= Date.parse(proposal.expiresAt)) return { ...proposal, status: 'expired', resolvedAt: isoMsZ(nowMs) };
  return (await isStale(proposal, view)) ? { ...proposal, status: 'stale', resolvedAt: isoMsZ(nowMs) } : proposal;
}

/**
 * `changes`, `permissions` and `findings` of a proposal file are claims of whoever wrote it. What the person reads before
 * Apply is derived here from the document, against what is served now: that is what Apply replaces.
 */
export async function describedFromDocument(
  proposal: Proposal,
  view: LayoutView,
  catalogue: PanelCatalogue,
): Promise<Proposal> {
  if (proposal.status !== 'pending') return proposal;
  const { doc } = proposal;
  // nothing to apply: the findings are all there is to say about an edit that cannot be used
  if (doc === null) return { ...proposal, changes: [], permissions: [] };
  const base = await view.current(proposal.base.id);
  return {
    ...proposal,
    changes: changesOf(view.served.doc, doc),
    permissions: addedPermissions(view.served.doc, doc, catalogue),
    findings: validateLayout(doc, catalogue, { base: base.state === 'known' ? base.doc : view.served.doc }),
  };
}

// ---- the files ---------------------------------------------------------------------------------------------------------

const proposalFile = (io: FilesIo, id: string): string => path.join(io.paths.proposals, `${id}.json`);

const proposalIdOfFile = (name: string): string | null => {
  const id = name.endsWith('.json') ? name.slice(0, -'.json'.length) : '';
  return ProposalIdSchema.safeParse(id).success ? id : null;
};

/**
 * `as` of a proposal file is a claim too: the person and the agent are told the name Apply writes, which is the one of the
 * document. There is one exactly when the document is of another layout than the base.
 */
function namedAfterDocument(proposal: Proposal): Proposal {
  const named = { ...proposal };
  delete named.as;
  if (named.doc !== null && named.doc.id !== named.base.id) named.as = named.doc.id;
  return named;
}

/** `null` for a file that is not there, cannot be used or does not agree with itself. */
export async function readProposal(io: FilesIo, id: string): Promise<Proposal | null> {
  if (!ProposalIdSchema.safeParse(id).success) return null;
  const file = proposalFile(io, id);
  const stored = await io.readRecord(file, PROPOSAL_MAX_BYTES, 'caw\\.proposal', ProposalSchema, 'doc');
  if (stored.state !== 'ok') return null;
  const proposal = stored.value;
  const hash = proposal.doc === null ? null : layoutHashOf(proposal.doc);
  return proposal.id === id && proposal.candidateHash === hash ? namedAfterDocument(proposal) : null;
}

/** The newest first. */
export async function readProposals(io: FilesIo): Promise<Proposal[]> {
  const ids = (await io.listFolder(io.paths.proposals))
    .flatMap((name) => proposalIdOfFile(name) ?? [])
    .sort()
    .slice(0, PROPOSALS_READ_MAX);
  const found: Proposal[] = [];
  for (const id of ids) {
    const proposal = await readProposal(io, id);
    if (proposal !== null) found.push(proposal);
  }
  return found.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

const textOf = (proposal: Proposal): string => `${JSON.stringify(proposal)}\n`;

/** Whether the file would be read back: the limits of a read hold for the record around the document. */
const fits = (proposal: Proposal): boolean =>
  utf8ByteLength(textOf(proposal)) <= PROPOSAL_MAX_BYTES && jsonShapeFindings({ ...proposal, doc: null }).length === 0;

/** Under the instance mutex, with the folders checked. Returns what was written. */
export async function writeProposal(io: FilesIo, fs: CustomizeFs, proposal: Proposal): Promise<Proposal> {
  // the operations only tell how the document came to be: they give way before the document does
  const written = fits(proposal) ? proposal : { ...proposal, ops: null };
  if (!fits(written)) throw new CustomizeError('layout_invalid', [makeFinding('layout_too_large', '')]);
  await fs.writeAtomic(proposalFile(io, written.id), textOf(written));
  return written;
}

/** Keeps `PROPOSALS_KEEP` files: every pending one, then the newest of the others. */
export async function pruneProposals(io: FilesIo, fs: CustomizeFs): Promise<void> {
  const all = await readProposals(io);
  const resolved = all.filter((proposal) => proposal.status !== 'pending');
  const room = Math.max(0, PROPOSALS_KEEP - (all.length - resolved.length));
  for (const proposal of resolved.slice(room)) {
    await fs.remove(proposalFile(io, proposal.id)).catch(() => undefined);
  }
}

// ---- staging -----------------------------------------------------------------------------------------------------------

/** The permissions of the panel types the candidate places that the base does not. */
export function addedPermissions(base: LayoutDocument, doc: LayoutDocument, catalogue: PanelCatalogue): string[] {
  const uses = (layout: LayoutDocument): Set<string> => new Set(Object.values(layout.panels).map((panel) => panel.use));
  const had = uses(base);
  const added = [...uses(doc)].filter((use) => !had.has(use));
  return [...new Set(added.flatMap((use) => catalogue.get(use)?.permissions ?? []))].sort().slice(0, PERMISSIONS_MAX);
}

export const changesOf = (base: LayoutDocument, doc: LayoutDocument): LayoutChange[] =>
  diffLayouts(base, doc).slice(0, CHANGES_MAX);

/** Why a document could not be committed although it parsed and validated; empty when it could. */
export function sizeFindings(doc: LayoutDocument): readonly Finding[] {
  if (utf8ByteLength(formatLayout(doc)) > LAYOUT_MAX_BYTES) return [makeFinding('layout_too_large', '')];
  return jsonShapeFindings(doc);
}

const invalid = (...findings: Finding[]): CustomizeError => new CustomizeError('layout_invalid', findings);

/** A whole document from outside, checked the way a file is. */
function parseCandidate(raw: unknown): LayoutDocument {
  // first the guard that cannot overflow the stack, then the text a file of this value would hold
  const shape = jsonShapeFindings(raw);
  if (shape.length > 0) throw invalid(...shape);
  if (!isPlainObject(raw)) throw invalid(makeFinding('layout_schema', '/doc'));
  const parsed = parseLayoutText(JSON.stringify(raw));
  if (!parsed.ok) throw invalid(...parsed.findings);
  return parsed.doc;
}

interface Candidate {
  readonly baseId: string;
  readonly base: { readonly doc: LayoutDocument; readonly hash: string };
  readonly doc: LayoutDocument;
  readonly ops: LayoutOp[] | null;
}

async function baseOf(view: LayoutView, id: string): Promise<{ doc: LayoutDocument; hash: string }> {
  const current = await view.current(id);
  if (current.state === 'known') return current;
  if (current.state === 'absent') throw new CustomizeError('layout_not_found');
  throw invalid(makeFinding('layout_schema', '', { message: 'the file of the base layout cannot be used' }));
}

async function candidateOf(input: ProposeInput, view: LayoutView, catalogue: PanelCatalogue): Promise<Candidate> {
  // checked before they are near a path
  for (const id of [input.base, input.as]) {
    if (id !== undefined && !isLayoutId(id)) throw new CustomizeError('layout_not_found');
  }
  const { ops } = input;
  if ((ops === undefined) === (input.doc === undefined)) {
    throw invalid(makeFinding('layout_schema', '', { message: 'give either ops or doc' }));
  }
  if (ops !== undefined) {
    if (ops.length === 0 || ops.length > MAX_OPS_PER_BATCH) throw invalid(makeFinding('op_invalid', '/ops'));
    const baseId = input.base ?? view.served.layout;
    const base = await baseOf(view, baseId);
    const result = applyOps(base.doc, ops, catalogue);
    if (!result.ok) throw invalid(...result.findings);
    return { baseId, base, doc: { ...result.doc, id: input.as ?? baseId }, ops: [...ops] };
  }
  const parsed = parseCandidate(input.doc);
  const id = input.as ?? parsed.id;
  // a document of a layout that is not there yet starts from the served one
  const known = (await view.current(id)).state !== 'absent';
  const baseId = input.base ?? (known ? id : view.served.layout);
  return { baseId, base: await baseOf(view, baseId), doc: { ...parsed, id }, ops: null };
}

/** The draft of what was asked for, `null` when the served layout already is that. A refusal writes nothing. */
export async function draftOf(
  input: ProposeInput,
  view: LayoutView,
  catalogue: PanelCatalogue,
): Promise<ProposalDraft | null> {
  const { baseId, base, doc: raw, ops } = await candidateOf(input, view, catalogue);
  const doc = normalizeLayout(raw);
  const candidateHash = layoutHashOf(doc);
  if (doc.id === view.served.layout && candidateHash === view.served.hash) return null;

  const findings = validateLayout(doc, catalogue, { base: base.doc });
  if (findings.some((finding) => finding.severity === 'error')) throw invalid(...findings);
  const oversize = sizeFindings(doc);
  if (oversize.length > 0) throw invalid(...oversize);
  if (doc.id !== baseId) {
    const taken = await view.current(doc.id);
    if (taken.state !== 'absent' && !(taken.state === 'known' && taken.hash === candidateHash)) {
      throw invalid(makeFinding('layout_exists', '/id'));
    }
  }
  const request = ProposalSchema.shape.request.safeParse(input.request ?? '');
  if (!request.success) throw invalid(makeFinding('layout_schema', '/request'));
  const assumptions = ProposalSchema.shape.assumptions.safeParse(input.assumptions ?? []);
  if (!assumptions.success) throw invalid(makeFinding('layout_schema', '/assumptions'));

  return {
    source: input.source,
    base: { id: baseId, hash: base.hash },
    ...(doc.id === baseId ? {} : { as: doc.id }),
    ops,
    doc,
    candidateHash,
    request: request.data,
    assumptions: assumptions.data,
    // Apply replaces what is served, whatever `base` the candidate was made from
    changes: changesOf(view.served.doc, doc),
    permissions: addedPermissions(view.served.doc, doc, catalogue),
    findings,
    file: null,
  };
}

const sameBase = (proposal: Proposal, draft: ProposalDraft): boolean =>
  proposal.base.id === draft.base.id && proposal.base.hash === draft.base.hash;

/** Without a candidate, two proposals are the same when they are about the same bytes. */
const sameCandidate = (proposal: Proposal, draft: ProposalDraft): boolean =>
  draft.candidateHash === null
    ? proposal.candidateHash === null && proposal.file?.bytesHash === draft.file?.bytesHash
    : proposal.candidateHash === draft.candidateHash;

/** The person said no to this, or let it run out: the store does not bring it up again by itself. */
export const wasDeclined = (all: readonly Proposal[], draft: ProposalDraft): boolean =>
  all.some(
    (proposal) =>
      (proposal.status === 'rejected' || proposal.status === 'expired') &&
      proposal.base.id === draft.base.id &&
      sameCandidate(proposal, draft),
  );

function newProposalId(): string {
  const value = randomBytes(6).readUIntBE(0, 6) % 36 ** 8;
  return `p-${value.toString(36).padStart(8, '0')}`;
}

/**
 * Puts a draft among the proposals, which the caller read and settled under the instance mutex: the pending one that says
 * the same, or a new one. `proposal_limit` at `PROPOSALS_PENDING_MAX` pending.
 */
export async function stageProposal(
  io: FilesIo,
  fs: CustomizeFs,
  all: readonly Proposal[],
  draft: ProposalDraft,
  nowMs: number,
): Promise<{ readonly proposal: Proposal; readonly existing: boolean }> {
  const pending = all.filter((proposal) => proposal.status === 'pending');
  const same = pending.find((proposal) => sameBase(proposal, draft) && sameCandidate(proposal, draft));
  if (same !== undefined) return { proposal: same, existing: true };
  if (pending.length >= PROPOSALS_PENDING_MAX) throw new CustomizeError('proposal_limit');
  const proposal: Proposal = {
    schema: 'caw.proposal/1',
    id: newProposalId(),
    status: 'pending',
    createdAt: isoMsZ(nowMs),
    expiresAt: isoMsZ(nowMs + PROPOSAL_TTL_MS),
    request: '',
    assumptions: [],
    ...draft,
  };
  return { proposal: await writeProposal(io, fs, proposal), existing: false };
}
