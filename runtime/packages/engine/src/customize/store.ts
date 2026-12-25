// The customization store (ADR 0121). It opens with no server: the CLI reads it offline and stages proposals, and the
// server holds one and starts it. It has no actor: applying, undoing, switching and resetting are what a person does in the
// browser, and no CLI command calls them. Every change runs in one promise chain per store and under the instance mutex,
// and reads the files again before it decides, so two processes never interleave. A store that runs looks at its files
// every second, turns an edited working copy into a proposal and defends what it committed. The slots and the render reports
// are memory (ADR 0122); the one change it makes by itself is to roll back a layout that a browser could not render.
import {
  BUILTIN_LAYOUTS,
  DEFAULT_LAYOUT,
  DRIFT_POLL_MS,
  MAX_LAYOUT_FILES,
  MAX_OPS_PER_BATCH,
  RESIZE_COALESCE_MS,
  applyOps,
  formatLayout,
  isBuiltinLayoutId,
  makeFinding,
  matchHash,
  normalizeLayout,
  validateLayout,
  type CustomizeSettings,
  type Finding,
  type LayoutDocument,
  type LayoutOp,
  type LocalizedText,
  type PanelCatalogue,
  type Proposal,
  type ReportSummary,
  type Revision,
} from '@mcs/shared/layout';
import { McsError, isoMsZ, type Clock } from '@mcs/shared';

import type { Logger } from '../log/logger.ts';
import type { ErrorRing } from '../runtime/error-ring.ts';
import { TASK_MUTEX_TIMEOUT_MS, withTaskMutex, type WorkspaceRef } from '../workspace/paths.ts';
import { appendCustomizeAudit, type CustomizeAuditAction } from './audit.ts';
import { assertWritable, commitRevision, type CommitEnv } from './commit.ts';
import { captureTrusted, driftDraft, inspectTrusted, restoreTrusted, type Trusted } from './drift.ts';
import { CustomizeError, createFilesIo, layoutHashOf, type FilesIo } from './files-io.ts';
import { createNodeCustomizeFs, type CustomizeFs } from './fs.ts';
import {
  builtinServed,
  latestRevision,
  listSummaries,
  resolveActive,
  revisionAt,
  revisionHashes,
  vouchedHistory,
  type ActiveState,
  type CustomizeStatusCode,
  type RevisionReader,
  type RevisionSummary,
  type ServedLayout,
} from './history.ts';
import { customizePaths, historyFileName, isLayoutId } from './paths.ts';
import {
  createLayoutView,
  describedFromDocument,
  draftOf,
  holdsProposal,
  pruneProposals,
  readProposal,
  readProposals,
  settle,
  stageProposal,
  wasDeclined,
  writeProposal,
  type LayoutView,
  type ProposalDraft,
  type ProposeInput,
  type ProposeResult,
} from './proposals.ts';
import { createReportRing, createRollbackGuard, markedFailures, rollbackTarget } from './report.ts';
import { DEFAULT_SETTINGS, readSettings, writeSettings } from './settings.ts';
import { createSlotTable, type SlotTable } from './slots.ts';
import { createResponder, type LayoutResponse } from './snapshot.ts';
import { createPoller, scanSignature, type Poller, type TickJob } from './watcher.ts';

/** A tick does not wait long for another writer: it looks again a second later. */
const TICK_MUTEX_TIMEOUT_MS = 250;

export interface CustomizeStoreOptions {
  /** The user instance; the store lives in `<ws.dir>/customize`. */
  readonly ws: WorkspaceRef;
  readonly clock: Clock;
  readonly catalogue: () => PanelCatalogue;
  readonly logger?: Pick<Logger, 'info' | 'warn'> | undefined;
  readonly errors?: Pick<ErrorRing, 'push'> | undefined;
  /** Tests replace single members. */
  readonly fs?: Partial<CustomizeFs> | undefined;
  /** How long a change waits for the instance mutex before `layout_busy` (default `TASK_MUTEX_TIMEOUT_MS`). */
  readonly mutexTimeoutMs?: number | undefined;
  /** While the store runs, `fs.watch` asks for an earlier look (default true); the poll needs no hint. */
  readonly hint?: boolean | undefined;
  /** The poll of a running store (default `DRIFT_POLL_MS`). */
  readonly pollMs?: number | undefined;
  /** Run on every tick after the store looked at its files; one that fails is reported and stops no other. */
  readonly tickJobs?: readonly TickJob[] | undefined;
}

export interface CustomizeSnapshot extends ServedLayout {
  readonly canUndo: boolean;
  /** The switch of `settings.json`; the routes refuse changes while it is off, the store does not. */
  readonly enabled: boolean;
  readonly status: { readonly state: 'ok' | 'degraded'; readonly code: CustomizeStatusCode | null };
}

export interface LayoutListEntry {
  readonly id: string;
  readonly builtin: boolean;
  /** A file in `layouts/`; with `builtin`, a shadow of the built-in. */
  readonly file: boolean;
  readonly active: boolean;
  readonly state: 'ok' | 'invalid' | 'newer';
  readonly title: LocalizedText | null;
  readonly findings: readonly Finding[];
}

export interface MutationResult {
  readonly applied: boolean;
  /** The change would not have changed anything: no revision and no audit line. */
  readonly unchanged: boolean;
  readonly snapshot: CustomizeSnapshot;
  readonly warnings: readonly Finding[];
}

export interface ChangeOptions {
  /** The hash of the layout the caller saw, or a prefix of at least 12 digits: `layout_stale` when it moved. */
  readonly baseHash?: string | undefined;
}

export interface ProposalFilter {
  /** Default `pending`. */
  readonly status?: 'pending' | 'all' | undefined;
  readonly limit?: number | undefined;
}

/** Also a runtime component: `start` loads, looks at the files and arms the poll; `stop` ends it. */
export interface CustomizeStore {
  readonly name: 'customize';
  start(): Promise<void>;
  stop(deadlineMs: number): Promise<void>;
  /** One step of the poll, then the tick jobs; never rejects. */
  tickNow(): Promise<void>;
  /**
   * Reads the files again. A store that was not started writes nothing; a running one first undoes a change that someone
   * else made to what it committed. While the store holds a good layout, it wins over files it cannot use.
   */
  load(): Promise<void>;
  /** In memory: what was served at the last load or change. */
  snapshot(): CustomizeSnapshot;
  /** In memory: the built-ins and the working copies. */
  layouts(): readonly LayoutListEntry[];
  history(): Promise<readonly RevisionSummary[]>;
  /** The person's own gesture on the served layout. */
  applyOps(request: { readonly baseHash: string; readonly ops: readonly LayoutOp[] }): Promise<MutationResult>;
  switchTo(id: string, options?: ChangeOptions): Promise<MutationResult>;
  /** An earlier revision as a new revision (`to`, by default the one before), so an undo of an undo works. */
  undo(options?: ChangeOptions & { readonly to?: number | undefined }): Promise<MutationResult>;
  /** Built-in ids: the shadow goes to `trash/`, and the built-in is applied when the layout is active. */
  reset(id: string, options?: ChangeOptions): Promise<MutationResult>;
  /** In memory, the newest first. */
  proposals(filter?: ProposalFilter): readonly Proposal[];
  proposal(id: string): Proposal | null;
  /** Stages a change and applies nothing. The same candidate on the same base is answered with the one that waits. */
  propose(input: ProposeInput): Promise<ProposeResult>;
  /** Apply what you saw: `proposal_stale` unless `candidateHash` is that of the proposal, which is still pending. */
  applyProposal(id: string, options: { readonly candidateHash: string }): Promise<MutationResult>;
  /** `restoreFile`: a working copy that still holds the rejected edit gets the applied layout; the edit goes to `trash/`. */
  rejectProposal(id: string, options?: { readonly restoreFile?: boolean | undefined }): Promise<void>;
  updateSettings(patch: { readonly enabled?: boolean | undefined }): Promise<CustomizeSettings>;
  /** Memory only. The routes bind and sweep; nothing in the store does. */
  readonly slots: SlotTable;
  /** In memory: the snapshot as `GET /layout` serves it, with its ETag. */
  response(): LayoutResponse;
  /**
   * Keeps the newest report of a client; `layout_invalid` for anything else. A report that says the served layout could not
   * be rendered, from a client that was seen rendering it, rolls it back; a busy mutex leaves that for the next tick.
   */
  postReport(report: unknown): Promise<{ readonly rolledBack: boolean }>;
  /** In memory: the reports of the last two minutes. */
  reports(): ReportSummary;
}

/** The revision a resize made last, so the next one of the same drag replaces it. */
interface LastResize {
  readonly seq: number;
  readonly atMs: number;
}

interface Change {
  readonly doc: LayoutDocument;
  readonly kind: Revision['kind'];
  readonly audit: CustomizeAuditAction;
  readonly resize?: boolean;
  readonly movedWorkingCopy?: boolean;
  readonly proposal?: string;
  /** Default `ui`: the person's own gesture. */
  readonly by?: Revision['by'];
  readonly rollbackOf?: number;
}

/** An error of the operating system, such as a folder that cannot be read; the errors of the store and of the engine pass. */
const isSystemError = (error: unknown): boolean =>
  error instanceof Error && 'syscall' in error && !(error instanceof McsError) && !(error instanceof CustomizeError);

const builtinDocument = (id: string): LayoutDocument | undefined => BUILTIN_LAYOUTS.find((layout) => layout.id === id);

class Store implements CustomizeStore {
  readonly name = 'customize';
  readonly slots: SlotTable;
  readonly #reports: ReturnType<typeof createReportRing>;
  readonly #guard: ReturnType<typeof createRollbackGuard>;
  readonly #respond: ReturnType<typeof createResponder>;
  readonly #options: CustomizeStoreOptions;
  readonly #fs: CustomizeFs;
  readonly #io: FilesIo;
  readonly #poller: Poller;
  readonly #env: CommitEnv;
  /** The newest layout that was read without a fault. */
  #good: ServedLayout | null = null;
  #snapshot: CustomizeSnapshot;
  #layouts: readonly LayoutListEntry[] = [];
  #lastResize: LastResize | null = null;
  #reported: CustomizeStatusCode | null = null;
  #tail: Promise<unknown> = Promise.resolve();
  #running = false;
  /** What a running store defends; `null` before the first good read and after a commit, until it is read again. */
  #trusted: Trusted | null = null;
  /** The revisions a running store vouches for; `null` for one that does not run, which trusts the files. */
  #vouched: Map<string, string> | null = null;
  /** A change by someone else was undone; said until the person applies something or rejects what it left. */
  #tampered = false;
  #settings: CustomizeSettings = DEFAULT_SETTINGS;
  #settingsCode: CustomizeStatusCode | null = null;
  #proposals: readonly Proposal[] = [];
  /** A proposal changed its status in memory and its file does not say so yet. */
  #unsettled = false;
  /** The files as the last tick saw them. */
  #signature: string | null = null;
  /** The failures of the running store that were reported and have not passed since: a code, for a tick job with its index. */
  readonly #failing = new Set<string>();
  /** What the snapshot is made of. */
  #view: { served: ServedLayout; canUndo: boolean; code: CustomizeStatusCode | null };

  constructor(options: CustomizeStoreOptions) {
    this.#options = options;
    this.slots = createSlotTable(options.clock);
    this.#reports = createReportRing(options.clock);
    this.#guard = createRollbackGuard(options.clock);
    this.#respond = createResponder(options.clock.now());
    this.#fs = { ...createNodeCustomizeFs(), ...options.fs };
    this.#io = createFilesIo({ fs: this.#fs, paths: customizePaths(options.ws) });
    this.#poller = createPoller({
      dir: this.#io.paths.dir,
      intervalMs: options.pollMs ?? DRIFT_POLL_MS,
      run: () => this.#tick(),
    });
    this.#env = {
      io: this.#io,
      ws: options.ws,
      clock: options.clock,
      report: (code) => {
        this.#report(code);
      },
    };
    this.#view = { served: builtinServed('builtin'), canUndo: false, code: null };
    this.#snapshot = this.#snapshotOf();
  }

  async start(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    await this.load();
    await this.#poller.tickNow();
    this.#poller.start(this.#options.hint ?? true);
  }

  async stop(): Promise<void> {
    this.#running = false;
    this.#trusted = null;
    this.#vouched = null;
    this.#guard.clear();
    await this.#poller.stop();
    await this.#tail;
  }

  tickNow(): Promise<void> {
    return this.#poller.tickNow();
  }

  load(): Promise<void> {
    return this.#queued(async () => {
      try {
        await this.#defend();
        let state = await resolveActive(this.#io);
        // another process may be between two files: read again with the writers locked out, and keep this if they are busy
        if (state.code !== null) state = await this.#locked(() => resolveActive(this.#io)).catch(() => state);
        await this.#adopt(state);
      } catch (error) {
        if (!isSystemError(error)) throw error;
        // a folder that cannot be read: what is served stays, and the next tick reads again although no file changed
        this.#signature = null;
        this.#report('active_unreadable');
        this.#view = { ...this.#view, code: 'active_unreadable' };
        this.#snapshot = this.#snapshotOf();
      }
    });
  }

  snapshot(): CustomizeSnapshot {
    return this.#snapshot;
  }

  layouts(): readonly LayoutListEntry[] {
    return this.#layouts;
  }

  history(): Promise<readonly RevisionSummary[]> {
    return this.#queued(async () => {
      await this.#defend();
      const { topSeq } = await resolveActive(this.#io);
      return listSummaries(this.#revisions(), topSeq);
    });
  }

  applyOps(request: { readonly baseHash: string; readonly ops: readonly LayoutOp[] }): Promise<MutationResult> {
    const { baseHash, ops } = request;
    return this.#mutate(baseHash, (state) => {
      if (ops.length > MAX_OPS_PER_BATCH) {
        throw new CustomizeError('layout_invalid', [makeFinding('op_invalid', '/ops')]);
      }
      const result = applyOps(state.served.doc, ops, this.#options.catalogue());
      if (!result.ok) throw new CustomizeError('layout_invalid', result.findings);
      return this.#commit(state, {
        doc: result.doc,
        kind: 'ops',
        audit: { action: 'apply', ops: ops.length },
        resize: ops.length > 0 && ops.every((op) => op.op === 'resize'),
      });
    });
  }

  async switchTo(id: string, options: ChangeOptions = {}): Promise<MutationResult> {
    // checked before it is near a path
    if (!isLayoutId(id)) throw new CustomizeError('layout_not_found');
    return this.#mutate(options.baseHash, async (state) => {
      // an edit of the active layout's file is a proposal that needs Apply, never a switch
      if (id === state.served.layout) return this.#unchanged();
      return this.#commit(state, { doc: await this.#layoutDocument(id), kind: 'switch', audit: { action: 'switch' } });
    });
  }

  undo(options: ChangeOptions & { readonly to?: number | undefined } = {}): Promise<MutationResult> {
    const { to, baseHash } = options;
    return this.#mutate(baseHash, async (state) => {
      const current = state.served.seq;
      if (to === undefined) {
        if (current === 0) return this.#unchanged();
        // a drag that ended where it began leaves an earlier revision with the same document: step past it
        const previous = await latestRevision(this.#revisions(), current, state.served.hash);
        return this.#commit(state, {
          doc: previous?.doc ?? DEFAULT_LAYOUT,
          kind: 'undo',
          audit: { action: 'undo', to: previous?.seq ?? 0 },
        });
      }
      if (to === current) return this.#unchanged();
      const chosen = to < current ? await revisionAt(this.#revisions(), to) : null;
      if (chosen === null) throw new CustomizeError('layout_not_found');
      return this.#commit(state, { doc: chosen.doc, kind: 'undo', audit: { action: 'undo', to } });
    });
  }

  async reset(id: string, options: ChangeOptions = {}): Promise<MutationResult> {
    const builtin = builtinDocument(id);
    if (builtin === undefined) throw new CustomizeError('layout_not_found');
    return this.#mutate(options.baseHash, async (state) => {
      const warnings = this.#warningsOf(builtin, state.served.doc);
      const shadow = (await this.#io.listLayoutIds()).includes(id);
      const commits = state.served.layout === id && state.served.hash !== layoutHashOf(normalizeLayout(builtin));
      if (!shadow && !commits) return this.#unchanged();
      if (shadow) await this.#io.moveToTrash(id, this.#options.clock.now());
      if (commits) {
        return this.#commit(state, {
          doc: builtin,
          kind: 'reset',
          audit: { action: 'reset', revision: true },
          movedWorkingCopy: shadow,
        });
      }
      await this.#auditShadowOnly(id, state.served.seq, warnings.length);
      await this.#adopt(state);
      return { applied: true, unchanged: false, snapshot: this.#snapshot, warnings };
    });
  }

  proposals(filter: ProposalFilter = {}): readonly Proposal[] {
    const all = filter.status === 'all';
    const found = this.#proposals.filter((proposal) => all || proposal.status === 'pending');
    return found.slice(0, filter.limit ?? found.length);
  }

  proposal(id: string): Proposal | null {
    return this.#proposals.find((proposal) => proposal.id === id) ?? null;
  }

  propose(input: ProposeInput): Promise<ProposeResult> {
    return this.#mutate(undefined, async (state): Promise<ProposeResult> => {
      const view = createLayoutView(this.#io, state.served);
      const draft = await draftOf(input, view, this.#options.catalogue());
      if (draft === null) return { proposal: null, existing: false, unchanged: true };
      const staged = await this.#stage(view, draft);
      await pruneProposals(this.#io, this.#fs);
      await this.#readProposals(view);
      return { ...staged, unchanged: false };
    });
  }

  applyProposal(id: string, options: { readonly candidateHash: string }): Promise<MutationResult> {
    return this.#mutate(undefined, async (state) => {
      const stored = await readProposal(this.#io, id);
      if (stored === null) throw new CustomizeError('proposal_not_found');
      const view = createLayoutView(this.#io, state.served);
      const nowMs = this.#options.clock.now();
      const proposal = await settle(stored, nowMs, view);
      const { doc } = proposal;
      if (proposal.status !== 'pending' || doc === null || options.candidateHash !== proposal.candidateHash) {
        throw new CustomizeError('proposal_stale');
      }
      if (doc.id !== proposal.base.id) {
        // a new layout whose name was taken since
        const taken = await view.current(doc.id);
        if (taken.state !== 'absent' && !(taken.state === 'known' && taken.hash === proposal.candidateHash)) {
          throw new CustomizeError('layout_invalid', [makeFinding('layout_exists', '/id')]);
        }
      }
      const result = await this.#commit(state, {
        doc,
        kind: 'apply',
        audit: { action: 'apply', ops: proposal.ops?.length ?? null },
        proposal: proposal.id,
      });
      await writeProposal(this.#io, this.#fs, {
        ...proposal,
        status: 'applied',
        resolvedAt: isoMsZ(nowMs),
        ...(result.applied ? { appliedSeq: result.snapshot.seq } : {}),
      }).catch(() => {
        // the change is committed: a proposal that could not be marked turns stale by itself
        this.#report('layout_proposal_write_failed');
      });
      await this.#readProposals(createLayoutView(this.#io, this.#view.served));
      return result;
    });
  }

  rejectProposal(id: string, options: { readonly restoreFile?: boolean | undefined } = {}): Promise<void> {
    return this.#mutate(undefined, async (state) => {
      const stored = await readProposal(this.#io, id);
      if (stored === null) throw new CustomizeError('proposal_not_found');
      // what was applied is applied
      if (stored.status === 'applied') return;
      if (stored.status !== 'rejected') {
        const resolvedAt = isoMsZ(this.#options.clock.now());
        await writeProposal(this.#io, this.#fs, { ...stored, status: 'rejected', resolvedAt });
      }
      if (options.restoreFile === true) await this.#restoreWorkingCopy(stored, state.served);
      if (stored.source === 'disk') this.#tampered = false;
      await this.#readProposals(createLayoutView(this.#io, state.served));
      this.#snapshot = this.#snapshotOf();
    });
  }

  updateSettings(patch: { readonly enabled?: boolean | undefined }): Promise<CustomizeSettings> {
    return this.#queued(() => this.#locked(() => writeSettings(this.#io, this.#fs, patch))).then(
      (settings) => {
        this.#settings = settings;
        this.#settingsCode = null;
        this.#snapshot = this.#snapshotOf();
        return settings;
      },
      (error: unknown) => {
        throw isSystemError(error) ? new CustomizeError('state_unwritable', undefined, error) : error;
      },
    );
  }

  response(): LayoutResponse {
    return this.#respond({
      snapshot: this.#snapshot,
      pending: this.proposals(),
      catalogue: this.#options.catalogue(),
      slots: this.slots.snapshot(),
      slotsVersion: this.slots.version,
    });
  }

  async postReport(value: unknown): Promise<{ readonly rolledBack: boolean }> {
    const { report, seenRendering } = this.#reports.post(value);
    const wanted =
      !report.ok &&
      seenRendering &&
      report.layoutHash === this.#view.served.hash &&
      this.#guard.request(report.layoutHash);
    return { rolledBack: wanted && (await this.#rollback()) };
  }

  reports(): ReportSummary {
    return this.#reports.summary();
  }

  // ---- the guarded rollback ----------------------------------------------------------------------------------------------

  /** One try at the rollback that is wanted; never rejects. */
  async #rollback(): Promise<boolean> {
    const hash = this.#guard.pending;
    if (hash === null) return false;
    try {
      const done = await this.#mutate(
        undefined,
        async (state) => {
          if (state.served.hash !== hash) return false;
          const failed = await markedFailures(this.#revisions(), state.topSeq);
          if (failed.has(hash)) return false;
          for (const earlier of this.#guard.failed) failed.add(earlier);
          failed.add(hash);
          const doc = await rollbackTarget(this.#revisions(), state.served, failed, this.#options.catalogue());
          if (doc === null) return false;
          const of = state.served.seq;
          const audit: CustomizeAuditAction = { action: 'rollback', of };
          const result = await this.#commit(state, { doc, kind: 'rollback', by: 'system', rollbackOf: of, audit });
          return result.applied;
        },
        // a report does not wait for another writer
        TICK_MUTEX_TIMEOUT_MS,
      );
      if (done) this.#guard.committed(hash);
      else this.#guard.drop(hash);
      return done;
    } catch (error) {
      // another writer: the rollback stays wanted and the next tick tries again
      if (error instanceof CustomizeError && error.code === 'layout_busy') return false;
      this.#guard.drop(hash);
      this.#report('layout_rollback_failed');
      return false;
    }
  }

  // ---- the poll ----------------------------------------------------------------------------------------------------------

  async #tick(): Promise<void> {
    try {
      await this.#queued(() => this.#look());
      this.#failing.delete('layout_tick_failed');
    } catch (error) {
      // the next tick reads again although no file changed, so the report ends with its cause
      this.#signature = null;
      this.#reportOnce('layout_tick_failed');
      if (isSystemError(error)) {
        this.#view = { ...this.#view, code: 'active_unreadable' };
        this.#snapshot = this.#snapshotOf();
      }
    }
    await this.#rollback();
    for (const [index, job] of (this.#options.tickJobs ?? []).entries()) {
      // said once until this job works again: the ring of errors is short, and every job runs every second
      const key = `layout_tick_job_failed:${String(index)}`;
      try {
        await job();
        this.#failing.delete(key);
      } catch {
        this.#reportOnce('layout_tick_job_failed', key);
      }
    }
  }

  /** What a tick does: the tamper check every time, and the rest when a file or the time says there is something. */
  async #look(): Promise<void> {
    await this.#defend();
    const nowMs = this.#options.clock.now();
    const signature = await scanSignature(this.#io.paths, this.#view.served.layout);
    const due =
      this.#unsettled ||
      this.#proposals.some((proposal) => proposal.status === 'pending' && Date.parse(proposal.expiresAt) <= nowMs);
    if (signature === this.#signature && !due) return;
    try {
      await this.#locked(() => this.#refresh(), TICK_MUTEX_TIMEOUT_MS);
    } catch (error) {
      // another command writes: the next tick looks again
      if (error instanceof CustomizeError && error.code === 'layout_busy') return;
      throw error;
    }
    this.#signature = signature;
  }

  /** Under the mutex: reads again, then writes what follows from the files. */
  async #refresh(): Promise<void> {
    await this.#restore();
    const state = await this.#adopt(await resolveActive(this.#io));
    try {
      await assertWritable(this.#io, state);
    } catch (error) {
      // a store that is read-only writes no proposal either, and does not try again for one
      if (error instanceof CustomizeError) {
        this.#unsettled = false;
        return;
      }
      throw error;
    }
    const view = createLayoutView(this.#io, state.served);
    const nowMs = this.#options.clock.now();
    const settled: Proposal[] = [];
    for (const proposal of await readProposals(this.#io)) {
      const now = await settle(proposal, nowMs, view);
      settled.push(now === proposal ? now : await writeProposal(this.#io, this.#fs, now));
    }
    const drift = await driftDraft(view, this.#options.catalogue());
    if (drift !== null && !wasDeclined(settled, drift)) {
      try {
        await stageProposal(this.#io, this.#fs, settled, drift, nowMs);
      } catch (error) {
        if (!(error instanceof CustomizeError)) throw error;
        this.#report(error.code);
      }
    }
    await pruneProposals(this.#io, this.#fs);
    await this.#readProposals(view);
  }

  // ---- the tamper rule ---------------------------------------------------------------------------------------------------

  /** Before anything is read from the files of a running store: a change by someone else is undone first. */
  async #defend(): Promise<void> {
    if (this.#trusted === null || (await inspectTrusted(this.#io, this.#trusted)) !== 'tampered') return;
    try {
      await this.#locked(() => this.#restore());
    } catch (error) {
      // what is served comes from memory until the files can be restored
      if (!(error instanceof CustomizeError && error.code === 'layout_busy')) throw error;
    }
  }

  /** Under the mutex. */
  async #restore(): Promise<void> {
    const trusted = this.#trusted;
    if (trusted === null || (await inspectTrusted(this.#io, trusted)) !== 'tampered') return;
    this.#tampered = true;
    this.#snapshot = this.#snapshotOf();
    const nowMs = this.#options.clock.now();
    let foreign: readonly LayoutDocument[];
    try {
      ({ foreign } = await restoreTrusted(this.#io, this.#fs, trusted, nowMs));
    } catch (error) {
      if (!isSystemError(error) && !(error instanceof CustomizeError)) throw error;
      this.#reportOnce('layout_restore_failed');
      return;
    }
    this.#failing.delete('layout_restore_failed');
    this.#report('tampered');
    this.#lastResize = null;
    // a pointer that had no bytes to write back was made anew
    if (trusted.pointer.bytes === null) this.#trusted = await captureTrusted(this.#io, trusted.served);
    const { layout, seq } = trusted.served;
    await appendCustomizeAudit(
      this.#options.ws,
      { action: 'tampered', layout, seq, by: 'system', workingCopy: false, warnings: 0 },
      nowMs,
    ).catch(() => {
      this.#report('layout_audit_failed');
    });
    for (const doc of foreign) await this.#keepForeign(doc, trusted.served);
  }

  /** A document someone else put in place waits for Apply; what cannot wait as a proposal is kept in `trash/`. */
  async #keepForeign(doc: LayoutDocument, served: ServedLayout): Promise<void> {
    const view = createLayoutView(this.#io, served);
    const nowMs = this.#options.clock.now();
    try {
      const draft = await draftOf({ source: 'person', doc }, view, this.#options.catalogue());
      if (draft === null) return;
      const found: ProposalDraft = { ...draft, source: 'disk' };
      const all = await this.#readProposals(view);
      if (!wasDeclined(all, found)) {
        await stageProposal(this.#io, this.#fs, all, found, nowMs);
        return;
      }
    } catch (error) {
      if (!(error instanceof CustomizeError) && !isSystemError(error)) throw error;
    }
    await this.#io.copyToTrash(doc.id, Buffer.from(formatLayout(doc)), nowMs).catch(() => {
      this.#report('layout_foreign_lost');
    });
  }

  async #restoreWorkingCopy(proposal: Proposal, served: ServedLayout): Promise<void> {
    if (proposal.source !== 'disk' || proposal.base.id !== served.layout) return;
    const copy = await this.#io.readLayout(served.layout);
    // a newer edit stays, and a file of a newer version is never written over
    if (copy.state === 'newer' || !holdsProposal(copy, proposal)) return;
    const nowMs = this.#options.clock.now();
    if ('bytes' in copy) await this.#io.copyToTrash(served.layout, copy.bytes, nowMs);
    else await this.#io.moveToTrash(served.layout, nowMs);
    await this.#io.writeLayout(served.doc);
  }

  // ---- the pieces of a change --------------------------------------------------------------------------------------------

  /** The history that undo and rollback may apply. */
  #revisions(): RevisionReader {
    return this.#vouched === null ? this.#io : vouchedHistory(this.#io, this.#vouched);
  }

  async #stage(view: LayoutView, draft: ProposalDraft) {
    const all = await this.#readProposals(view);
    return stageProposal(this.#io, this.#fs, all, draft, this.#options.clock.now());
  }

  async #mutate<T>(
    baseHash: string | undefined,
    change: (state: ActiveState) => Promise<T>,
    atMostMs = Number.POSITIVE_INFINITY,
  ): Promise<T> {
    return this.#queued(() =>
      this.#locked(async () => {
        await this.#restore();
        const state = await this.#adopt(await resolveActive(this.#io));
        await assertWritable(this.#io, state);
        if (baseHash !== undefined && !matchHash(state.served.hash, baseHash)) {
          throw new CustomizeError('layout_stale');
        }
        return change(state);
      }, atMostMs),
    ).catch((error: unknown) => {
      throw isSystemError(error) ? new CustomizeError('state_unwritable', undefined, error) : error;
    });
  }

  #unchanged(): MutationResult {
    return { applied: false, unchanged: true, snapshot: this.#snapshot, warnings: [] };
  }

  /** The warnings of a document that may be applied; `layout_invalid` for one with an error. */
  #warningsOf(doc: LayoutDocument, base: LayoutDocument): readonly Finding[] {
    const findings = validateLayout(doc, this.#options.catalogue(), { base });
    if (findings.some((finding) => finding.severity === 'error')) {
      throw new CustomizeError('layout_invalid', findings);
    }
    return findings.filter((finding) => finding.severity === 'warning');
  }

  async #commit(state: ActiveState, change: Change): Promise<MutationResult> {
    const doc = normalizeLayout(change.doc);
    const warnings = this.#warningsOf(doc, state.served.doc);
    if (doc.id === state.served.layout && layoutHashOf(doc) === state.served.hash) return this.#unchanged();

    const last = this.#lastResize;
    const nowMs = this.#options.clock.now();
    // one revision for a drag sequence: the resize before this one is replaced, when nothing came between them
    const replaces =
      change.resize === true &&
      last !== null &&
      state.code === null &&
      last.seq === state.served.seq &&
      doc.id === state.served.layout &&
      nowMs - last.atMs <= RESIZE_COALESCE_MS
        ? { seq: state.served.seq, hash: state.served.hash }
        : undefined;

    const next = await commitRevision(this.#env, {
      state,
      doc,
      kind: change.kind,
      by: change.by ?? 'ui',
      ...(change.rollbackOf === undefined ? {} : { rollbackOf: change.rollbackOf }),
      workingCopy: change.kind === 'reset' ? 'keep' : 'write',
      replaces,
      movedWorkingCopy: change.movedWorkingCopy === true,
      audit: change.audit,
      warnings: warnings.length,
      ...(change.proposal === undefined ? {} : { proposal: change.proposal }),
    });
    // what was committed is what is trusted from now on; only the person's own commit ends the tamper notice
    this.#trusted = null;
    this.#vouched?.set(historyFileName(next.served.seq, next.served.hash), next.served.hash);
    if (change.by !== 'system') this.#tampered = false;
    this.#lastResize = change.resize === true ? { seq: next.served.seq, atMs: nowMs } : null;
    await this.#adopt(next);
    this.#options.logger?.info('layout_commit', { code: change.kind, count: next.served.seq });
    return { applied: true, unchanged: false, snapshot: this.#snapshot, warnings };
  }

  /** The document a switch applies: the working copy, or the built-in when there is none. */
  async #layoutDocument(id: string): Promise<LayoutDocument> {
    const listed = (await this.#io.listLayoutIds()).includes(id);
    const stored = listed ? await this.#io.readLayout(id) : null;
    switch (stored?.state) {
      case 'ok':
        return stored.value;
      case 'newer':
        throw new CustomizeError('schema_newer', stored.findings);
      case 'corrupt':
        throw new CustomizeError('layout_invalid', stored.findings);
      case 'too_large':
        throw new CustomizeError('layout_invalid', [makeFinding('layout_too_large', '')]);
      case 'link':
      case 'unreadable':
        throw new CustomizeError('layout_invalid', [
          makeFinding('layout_schema', '', { message: 'the file is a link or cannot be read' }),
        ]);
      case 'absent':
      case undefined: {
        const builtin = builtinDocument(id);
        if (builtin === undefined) throw new CustomizeError('layout_not_found');
        return builtin;
      }
    }
  }

  async #auditShadowOnly(layout: string, seq: number, warnings: number): Promise<void> {
    const nowMs = this.#options.clock.now();
    await appendCustomizeAudit(
      this.#options.ws,
      { action: 'reset', revision: false, layout, seq, by: 'ui', workingCopy: true, warnings },
      nowMs,
    ).catch(() => {
      this.#report('layout_audit_failed');
    });
  }

  // ---- state in memory -----------------------------------------------------------------------------------------------

  /** Takes what was read into memory and returns the state a change starts from. */
  async #adopt(read: ActiveState): Promise<ActiveState> {
    // what a running store serves is what it trusted; otherwise the last good layout wins over files it cannot use
    const held = this.#trusted?.served ?? (read.code === null ? null : this.#good);
    const state = held === null ? read : { ...read, served: held, topSeq: Math.max(read.topSeq, held.seq) };
    if (state.code === null) this.#good = state.served;
    if (state.code !== null && state.code !== this.#reported) this.#report(state.code);
    this.#reported = state.code;

    const { served, code } = state;
    let canUndo = served.seq > 0;
    try {
      // first, so that a list that fails does not leave a running store with nothing to defend
      if (this.#running && this.#trusted === null) this.#trusted = await captureTrusted(this.#io, served);
      if (this.#running && this.#vouched === null) this.#vouched = await revisionHashes(this.#io);
      canUndo &&=
        served.hash !== builtinServed('builtin').hash ||
        (await this.#revisions().listRevisions()).some(
          (entry) => entry.seq < served.seq && entry.name !== historyFileName(entry.seq, served.hash),
        );
      const view = createLayoutView(this.#io, served);
      this.#layouts = await this.#listLayouts(view);
      await this.#adoptSettings();
      await this.#readProposals(view);
    } catch (error) {
      // a list that cannot be read never turns a change that was committed into a failure
      if (!isSystemError(error)) throw error;
      this.#report('layout_list_failed');
    }
    this.#view = { served, canUndo, code };
    this.#snapshot = this.#snapshotOf();
    return state;
  }

  #snapshotOf(): CustomizeSnapshot {
    const { served, canUndo } = this.#view;
    const code = this.#tampered ? 'tampered' : (this.#view.code ?? this.#settingsCode);
    return {
      ...served,
      canUndo,
      enabled: this.#settings.enabled,
      status: { state: code === null ? 'ok' : 'degraded', code },
    };
  }

  /** A file the store cannot use keeps the switch where it was. */
  async #adoptSettings(): Promise<void> {
    const { settings, file } = await readSettings(this.#io);
    if (settings !== null) {
      this.#settings = settings;
      this.#settingsCode = null;
      return;
    }
    const code = file.state === 'newer' ? 'schema_newer' : 'settings_unreadable';
    if (code !== this.#settingsCode) this.#report(code);
    this.#settingsCode = code;
  }

  /** The proposals as they are now, in memory; writes nothing. */
  async #readProposals(view: LayoutView): Promise<readonly Proposal[]> {
    const nowMs = this.#options.clock.now();
    const found: Proposal[] = [];
    let unsettled = false;
    for (const proposal of await readProposals(this.#io)) {
      const now = await settle(proposal, nowMs, view);
      unsettled ||= now !== proposal;
      found.push(await describedFromDocument(now, view, this.#options.catalogue()));
    }
    this.#proposals = found;
    this.#unsettled = unsettled;
    return found;
  }

  async #listLayouts(view: LayoutView): Promise<LayoutListEntry[]> {
    const active = view.served.layout;
    const files = new Set((await this.#io.listLayoutIds()).slice(0, MAX_LAYOUT_FILES));
    const ids = [...new Set([...BUILTIN_LAYOUTS.map((layout) => layout.id), ...files])].sort();
    const entries: LayoutListEntry[] = [];
    for (const id of ids) {
      const stored = files.has(id) ? await view.file(id) : null;
      let state: LayoutListEntry['state'] = 'ok';
      let findings: readonly Finding[] = [];
      let title = builtinDocument(id)?.title ?? null;
      if (stored?.state === 'ok') {
        findings = validateLayout(stored.value, this.#options.catalogue());
        state = findings.some((finding) => finding.severity === 'error') ? 'invalid' : 'ok';
        title = stored.value.title;
      } else if (stored !== null && stored.state !== 'absent') {
        state = stored.state === 'newer' ? 'newer' : 'invalid';
        findings = stored.state === 'newer' || stored.state === 'corrupt' ? stored.findings : [];
        title = null;
      }
      entries.push({
        id,
        builtin: isBuiltinLayoutId(id),
        file: files.has(id),
        active: id === active,
        state,
        title,
        findings,
      });
    }
    return entries;
  }

  #report(code: string): void {
    this.#options.logger?.warn('layout_problem', { code });
    this.#options.errors?.push({ source: 'customize', code, where: null, message: code });
  }

  /** For a failure that repeats every second: said once, until it passed. */
  #reportOnce(code: string, key = code): void {
    if (!this.#failing.has(key)) this.#report(code);
    this.#failing.add(key);
  }

  // ---- ordering ----------------------------------------------------------------------------------------------------------

  #queued<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(run, run);
    this.#tail = result.catch(() => undefined);
    return result;
  }

  async #locked<T>(run: () => Promise<T>, atMostMs = Number.POSITIVE_INFINITY): Promise<T> {
    const timeoutMs = Math.min(this.#options.mutexTimeoutMs ?? TASK_MUTEX_TIMEOUT_MS, atMostMs);
    try {
      return await withTaskMutex(this.#options.ws, run, { timeoutMs });
    } catch (error) {
      if (error instanceof McsError && error.code === 'WORKSPACE_BUSY') {
        throw new CustomizeError('layout_busy', undefined, error);
      }
      throw error;
    }
  }
}

export function openCustomizeStore(options: CustomizeStoreOptions): CustomizeStore {
  return new Store(options);
}
