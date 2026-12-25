// The one binding of `LayoutOps` to the engine (ADR 0129). Files and proposals go through the customization store
// (`@mcs/engine/customize`), which works with no server; the app is only read, through the two reader routes. The command
// line writes no file of the store itself, and a refusal of the store becomes one of the CLI codes here.
import path from 'node:path';

import {
  USER_INSTANCE_SLUG,
  ensureUserInstance,
  readInstanceFile,
  resolveWorkspace,
  userRootOf,
  type OpContext,
  type WorkspaceRef,
} from '@mcs/engine';
import {
  CustomizeError,
  createNodeCustomizeFs,
  customizePaths,
  layoutHashOf,
  openCustomizeStore,
  type CustomizeErrorCode,
  type CustomizeStore,
} from '@mcs/engine/customize';
import { McsError, type CliErrorCode } from '@mcs/shared';
import {
  BUILTIN_LAYOUTS,
  LAYOUT_MAX_BYTES,
  LayoutIdSchema,
  makeFinding,
  normalizeLayout,
  parseLayoutText,
  type FindingCode,
} from '@mcs/shared/layout';

import { PANEL_TYPES, type LayoutFile, type LayoutOps } from './ops-port.ts';
import { connectLayoutServer, type LayoutServerDeps } from './report-client.ts';

/** A command does not wait as long as the app for another writer. */
const MUTEX_TIMEOUT_MS = 5_000;
const FINDINGS_SHOWN = 3;

const CODES: Readonly<Record<CustomizeErrorCode, CliErrorCode>> = {
  layout_disabled: 'CONFIG_INVALID',
  layout_invalid: 'LAYOUT_INVALID',
  layout_not_found: 'LAYOUT_NOT_FOUND',
  layout_stale: 'PROPOSAL_STALE',
  proposal_not_found: 'PROPOSAL_NOT_FOUND',
  proposal_stale: 'PROPOSAL_STALE',
  proposal_limit: 'LAYOUT_INVALID',
  schema_newer: 'LAYOUT_INVALID',
  state_unwritable: 'WORKSPACE_INVALID',
  layout_busy: 'WORKSPACE_BUSY',
  slots_full: 'WORKSPACE_BUSY',
};

/** A refusal of the store as the error a command reports; anything else is passed on as it is. */
export function cliErrorOfStore(error: unknown): unknown {
  if (!(error instanceof CustomizeError)) return error;
  const findings = error.findings?.slice(0, FINDINGS_SHOWN);
  return new McsError(CODES[error.code], `the layout store refused: ${error.code}`, {
    details: { reason: error.code, ...(findings === undefined ? {} : { findings }) },
    cause: error,
  });
}

// the same folder `ensureUserInstance` makes
const workspaceOf = (ctx: OpContext): WorkspaceRef => resolveWorkspace(userRootOf(ctx.env), USER_INSTANCE_SLUG);

async function withStore<T>(ctx: OpContext, run: (store: CustomizeStore, ws: WorkspaceRef) => Promise<T>): Promise<T> {
  const ws = workspaceOf(ctx);
  // never started: it polls nothing and writes nothing until it is asked for a change
  const store = openCustomizeStore({
    ws,
    clock: ctx.clock,
    catalogue: () => PANEL_TYPES,
    mutexTimeoutMs: MUTEX_TIMEOUT_MS,
  });
  try {
    await store.load();
    return await run(store, ws);
  } catch (error) {
    throw cliErrorOfStore(error);
  }
}

const invalid = (code: FindingCode, at: string, message?: string): LayoutFile => ({
  kind: 'invalid',
  findings: [makeFinding(code, at, message === undefined ? {} : { message })],
});

const UNUSABLE = 'the file is a link or cannot be read';

function builtinFile(id: string): LayoutFile {
  const builtin = BUILTIN_LAYOUTS.find((layout) => layout.id === id);
  return builtin === undefined
    ? { kind: 'absent' }
    : { kind: 'ok', origin: 'builtin', document: normalizeLayout(builtin) };
}

/** The file of a layout, read the way the store reads it: no link, no hard link, no more than the limit. */
async function readLayoutFile(ws: WorkspaceRef, id: string): Promise<LayoutFile> {
  // checked before it is near a path
  if (!LayoutIdSchema.safeParse(id).success) return { kind: 'absent' };
  const fs = createNodeCustomizeFs();
  const paths = customizePaths(ws);
  for (const folder of [paths.dir, paths.layouts]) {
    const state = await fs.dirState(folder);
    if (state === 'link') return invalid('layout_schema', '', UNUSABLE);
    if (state === 'absent') return builtinFile(id);
  }
  const read = await fs.read(path.join(paths.layouts, `${id}.json`), LAYOUT_MAX_BYTES);
  if (read.kind === 'absent') return builtinFile(id);
  if (read.kind === 'too_large') return invalid('layout_too_large', '');
  if (read.kind !== 'ok') return invalid('layout_schema', '', UNUSABLE);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(read.bytes);
  } catch {
    return invalid('layout_syntax', '');
  }
  const parsed = parseLayoutText(text);
  if (!parsed.ok) return { kind: 'invalid', findings: parsed.findings };
  return parsed.doc.id === id ? { kind: 'ok', origin: 'file', document: parsed.doc } : invalid('id_mismatch', '/id');
}

export function makeLayoutOps(server: LayoutServerDeps = {}): LayoutOps {
  return {
    state: (ctx) =>
      withStore(ctx, async (store, ws) => {
        const snapshot = store.snapshot();
        const history = snapshot.seq > 0 ? await store.history() : [];
        const revision = history.find((entry) => entry.seq === snapshot.seq);
        const ok = snapshot.status.state === 'ok';
        const pending = store.proposals();
        let driftOnDisk = pending.some((one) => one.source === 'disk' && one.base.id === snapshot.layout);
        // a store that was not started makes no proposal of an edited file, so the file is compared here
        if (ok && !driftOnDisk) {
          const copy = await readLayoutFile(ws, snapshot.layout);
          driftOnDisk =
            copy.kind === 'invalid' ||
            (copy.kind === 'ok' && copy.origin === 'file' && layoutHashOf(copy.document) !== snapshot.hash);
        }
        return {
          home: customizePaths(ws).dir,
          applied: {
            id: snapshot.layout,
            hash: snapshot.hash,
            seq: snapshot.seq,
            source: snapshot.source,
            document: snapshot.doc,
            appliedAt: revision?.at ?? null,
            by: revision?.by ?? 'builtin',
          },
          load: { ok, code: snapshot.status.code },
          enabled: snapshot.enabled,
          layouts: store.layouts(),
          pending,
          driftOnDisk,
        };
      }),

    async instance(ctx) {
      const ws = workspaceOf(ctx);
      const initialized = (await readInstanceFile(ws)) !== null;
      const app = await connectLayoutServer(ws, ctx.runtimeDir, server);
      if (app === null) return { initialized, running: false, url: null, viewers: null, boundSlots: null };
      const [report, layout] = await Promise.all([app.report(), app.layout()]);
      return {
        initialized,
        running: true,
        url: app.url,
        viewers: report.ok ? report.value.clients.length : null,
        boundSlots: layout.ok ? Object.keys(layout.value.slots).sort() : null,
      };
    },

    read: (ctx, id) => readLayoutFile(workspaceOf(ctx), id),

    async propose(ctx, input) {
      // as `config set` does: a person who never started the app gets its folder
      await ensureUserInstance(ctx);
      return withStore(ctx, (store) => store.propose(input));
    },

    proposal: (ctx, id) => withStore(ctx, (store) => Promise.resolve(store.proposal(id))),

    proposals: (ctx) => withStore(ctx, (store) => Promise.resolve(store.proposals({ status: 'all' }))),

    async reports(ctx) {
      const app = await connectLayoutServer(workspaceOf(ctx), ctx.runtimeDir, server);
      if (app === null) return { running: false };
      const read = await app.report();
      if (read.ok) return { running: true, hash: read.value.hash, clients: read.value.clients };
      if (read.reason === 'unreachable') return { running: false };
      throw new McsError('API_ERROR', 'the app did not answer the read of the render reports', {
        details: { reason: read.reason },
      });
    },
  };
}

export const REAL_LAYOUT_OPS: LayoutOps = makeLayoutOps();
