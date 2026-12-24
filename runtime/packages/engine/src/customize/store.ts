// The customization store (ADR 0121). It opens with no server: the CLI reads it offline, and the server holds one. It has
// no actor: applying, undoing, switching and resetting are what a person does in the browser, and no CLI command calls them.
// Every change runs in one promise chain per store and under the instance mutex, and reads the files again before it
// decides, so two processes never interleave.
import {
  BUILTIN_LAYOUTS,
  DEFAULT_LAYOUT,
  MAX_LAYOUT_FILES,
  MAX_OPS_PER_BATCH,
  RESIZE_COALESCE_MS,
  applyOps,
  isBuiltinLayoutId,
  makeFinding,
  matchHash,
  normalizeLayout,
  validateLayout,
  type Finding,
  type LayoutDocument,
  type LayoutOp,
  type LocalizedText,
  type PanelCatalogue,
  type Revision,
} from '@mcs/shared/layout';
import { McsError, type Clock } from '@mcs/shared';

import type { Logger } from '../log/logger.ts';
import type { ErrorRing } from '../runtime/error-ring.ts';
import { TASK_MUTEX_TIMEOUT_MS, withTaskMutex, type WorkspaceRef } from '../workspace/paths.ts';
import { appendCustomizeAudit, type CustomizeAuditAction } from './audit.ts';
import { assertWritable, commitRevision, type CommitEnv } from './commit.ts';
import { CustomizeError, createFilesIo, layoutHashOf, type FilesIo } from './files-io.ts';
import { createNodeCustomizeFs, type CustomizeFs } from './fs.ts';
import {
  builtinServed,
  latestRevision,
  listSummaries,
  resolveActive,
  revisionAt,
  type ActiveState,
  type CustomizeStatusCode,
  type RevisionSummary,
  type ServedLayout,
} from './history.ts';
import { customizePaths, historyFileName, isLayoutId } from './paths.ts';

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
}

export interface CustomizeSnapshot extends ServedLayout {
  readonly canUndo: boolean;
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

export interface CustomizeStore {
  /** Reads the files again; never writes. While the store runs, the last good layout wins over files it cannot use. */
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
}

/** An error of the operating system, such as a folder that cannot be read; the errors of the store and of the engine pass. */
const isSystemError = (error: unknown): boolean =>
  error instanceof Error && 'syscall' in error && !(error instanceof McsError) && !(error instanceof CustomizeError);

const builtinDocument = (id: string): LayoutDocument | undefined => BUILTIN_LAYOUTS.find((layout) => layout.id === id);

class Store implements CustomizeStore {
  readonly #options: CustomizeStoreOptions;
  readonly #io: FilesIo;
  readonly #env: CommitEnv;
  /** The newest layout that was read without a fault. */
  #good: ServedLayout | null = null;
  #snapshot: CustomizeSnapshot;
  #layouts: readonly LayoutListEntry[] = [];
  #lastResize: LastResize | null = null;
  #reported: CustomizeStatusCode | null = null;
  #tail: Promise<unknown> = Promise.resolve();

  constructor(options: CustomizeStoreOptions) {
    this.#options = options;
    const fs = { ...createNodeCustomizeFs(), ...options.fs };
    this.#io = createFilesIo({ fs, paths: customizePaths(options.ws) });
    this.#env = {
      io: this.#io,
      ws: options.ws,
      clock: options.clock,
      report: (code) => {
        this.#report(code);
      },
    };
    this.#snapshot = { ...builtinServed('builtin'), canUndo: false, status: { state: 'ok', code: null } };
  }

  load(): Promise<void> {
    return this.#queued(async () => {
      try {
        let state = await resolveActive(this.#io);
        // another process may be between two files: read again with the writers locked out, and keep this if they are busy
        if (state.code !== null) state = await this.#locked(() => resolveActive(this.#io)).catch(() => state);
        await this.#adopt(state);
      } catch (error) {
        if (!isSystemError(error)) throw error;
        // a folder that cannot be read: what is served stays
        this.#report('active_unreadable');
        this.#snapshot = { ...this.#snapshot, status: { state: 'degraded', code: 'active_unreadable' } };
      }
    });
  }

  snapshot(): CustomizeSnapshot {
    return this.#snapshot;
  }

  layouts(): readonly LayoutListEntry[] {
    return this.#layouts;
  }

  async history(): Promise<readonly RevisionSummary[]> {
    const { topSeq } = await resolveActive(this.#io);
    return listSummaries(this.#io, topSeq);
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
        const previous = await latestRevision(this.#io, current, state.served.hash);
        return this.#commit(state, {
          doc: previous?.doc ?? DEFAULT_LAYOUT,
          kind: 'undo',
          audit: { action: 'undo', to: previous?.seq ?? 0 },
        });
      }
      if (to === current) return this.#unchanged();
      const chosen = to < current ? await revisionAt(this.#io, to) : null;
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

  // ---- the pieces of a change --------------------------------------------------------------------------------------------

  async #mutate(
    baseHash: string | undefined,
    change: (state: ActiveState) => Promise<MutationResult>,
  ): Promise<MutationResult> {
    return this.#queued(() =>
      this.#locked(async () => {
        const state = await this.#adopt(await resolveActive(this.#io));
        await assertWritable(this.#io, state);
        if (baseHash !== undefined && !matchHash(state.served.hash, baseHash)) {
          throw new CustomizeError('layout_stale');
        }
        return change(state);
      }),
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
      by: 'ui',
      workingCopy: change.kind === 'reset' ? 'keep' : 'write',
      replaces,
      movedWorkingCopy: change.movedWorkingCopy === true,
      audit: change.audit,
      warnings: warnings.length,
    });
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
    // last good wins: files that cannot be used do not change what a running store serves
    const state =
      read.code === null || this.#good === null
        ? read
        : { ...read, served: this.#good, topSeq: Math.max(read.topSeq, this.#good.seq) };
    if (state.code === null) this.#good = state.served;
    if (state.code !== null && state.code !== this.#reported) this.#report(state.code);
    this.#reported = state.code;

    const { served, code } = state;
    let canUndo = served.seq > 0;
    try {
      canUndo &&=
        served.hash !== builtinServed('builtin').hash ||
        (await this.#io.listRevisions()).some(
          (entry) => entry.seq < served.seq && entry.name !== historyFileName(entry.seq, served.hash),
        );
      this.#layouts = await this.#listLayouts(served.layout);
    } catch (error) {
      // a list that cannot be read never turns a change that was committed into a failure
      if (!isSystemError(error)) throw error;
      this.#report('layout_list_failed');
    }
    this.#snapshot = { ...served, canUndo, status: { state: code === null ? 'ok' : 'degraded', code } };
    return state;
  }

  async #listLayouts(active: string): Promise<LayoutListEntry[]> {
    const files = new Set((await this.#io.listLayoutIds()).slice(0, MAX_LAYOUT_FILES));
    const ids = [...new Set([...BUILTIN_LAYOUTS.map((layout) => layout.id), ...files])].sort();
    const entries: LayoutListEntry[] = [];
    for (const id of ids) {
      const stored = files.has(id) ? await this.#io.readLayout(id) : null;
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

  // ---- ordering ----------------------------------------------------------------------------------------------------------

  #queued<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(run, run);
    this.#tail = result.catch(() => undefined);
    return result;
  }

  async #locked<T>(run: () => Promise<T>): Promise<T> {
    const timeoutMs = this.#options.mutexTimeoutMs ?? TASK_MUTEX_TIMEOUT_MS;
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
