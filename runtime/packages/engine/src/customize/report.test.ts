// The render report ring and the guarded rollback (ADR 0122, invariant I8). Every layout and report here is invented.
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { FakeClock, FIXTURE_EPOCH_MS, useTempDirs } from '@mcs/testkit';
import {
  BOOTSTRAP_PANEL_FACTS,
  DEFAULT_LAYOUT,
  REPORT_MAX_CLIENTS,
  REPORT_TTL_MS,
  createStaticCatalogue,
  normalizeLayout,
  type LayoutOp,
  type RenderReport,
} from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { resolveWorkspace, withTaskMutex, type WorkspaceRef } from '../workspace/paths.ts';
import { createNodeCustomizeFs, type CustomizeFs } from './fs.ts';
import { CustomizeError, layoutHashOf, openCustomizeStore, type CustomizeStore } from './index.ts';
import { createReportRing } from './report.ts';

const temp = useTempDirs();
const catalogue = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS);
const BUILTIN_HASH = layoutHashOf(normalizeLayout(DEFAULT_LAYOUT));
const HASH = `sha256:${'a'.repeat(64)}`;
const CANARY = 'CANARY-message';

const report = (clientId: string, layoutHash: string, over: Partial<RenderReport> = {}): RenderReport => ({
  clientId,
  layoutHash,
  ok: true,
  visibility: 'visible',
  viewport: [1440, 900],
  panels: [{ id: 'terminal', use: 'caw.terminal', status: 'mounted', attached: 1 }],
  ...over,
});

describe('LAY-L2c: the report ring', () => {
  const ring = () => {
    const clock = new FakeClock(FIXTURE_EPOCH_MS);
    return { clock, ring: createReportRing(clock) };
  };
  const clients = (summary: ReturnType<ReturnType<typeof createReportRing>['summary']>): string[] =>
    summary.clients.map((client) => client.clientId);

  it('keeps the newest report of each client, with its age, the newest first', () => {
    const r = ring();
    r.ring.post(report('c-aaaa', HASH));
    r.clock.advance(5_000);
    r.ring.post(report('c-bbbb', HASH));
    r.ring.post(report('c-aaaa', HASH, { ok: false }));
    r.clock.advance(2_500);
    expect(r.ring.summary().clients).toEqual([
      { ...report('c-aaaa', HASH, { ok: false }), ageSeconds: 2 },
      { ...report('c-bbbb', HASH), ageSeconds: 2 },
    ]);
  });

  it('holds 8 clients and lets the one that was silent longest go', () => {
    const r = ring();
    for (let i = 0; i < REPORT_MAX_CLIENTS; i += 1) r.ring.post(report(`c-000${String(i)}`, HASH));
    r.ring.post(report('c-0000', HASH));
    r.ring.post(report('c-last', HASH));
    expect(r.ring.summary().clients).toHaveLength(REPORT_MAX_CLIENTS);
    expect(clients(r.ring.summary())).toContain('c-0000');
    expect(clients(r.ring.summary())).not.toContain('c-0001');
  });

  it('drops a report that is older than 2 minutes', () => {
    const r = ring();
    r.ring.post(report('c-aaaa', HASH));
    r.clock.advance(REPORT_TTL_MS);
    expect(r.ring.summary().clients).toMatchObject([{ clientId: 'c-aaaa', ageSeconds: 120 }]);
    r.clock.advance(1);
    expect(r.ring.summary().clients).toEqual([]);
  });

  it('refuses everything that is not the report, so no message is kept', () => {
    const r = ring();
    const bad: unknown[] = [
      { ...report('c-aaaa', HASH), message: CANARY },
      report('c-aaaa', HASH, {
        panels: [
          {
            id: 'terminal',
            use: 'caw.terminal',
            status: 'error',
            error: { code: 'panel_off', count: 1, message: CANARY },
          } as never,
        ],
      }),
      null,
      'c-aaaa',
    ];
    for (const value of bad) {
      expect(() => r.ring.post(value)).toThrow(CustomizeError);
    }
    expect(r.ring.summary().clients).toEqual([]);
  });

  it('says whether the client was seen rendering that hash while visible, before this report', () => {
    const r = ring();
    const failed = report('c-aaaa', HASH, { ok: false });
    const seen = (value: RenderReport): boolean => r.ring.post(value).seenRendering;
    // nobody, a hidden rendering, another hash and a failure are no rendering
    expect(seen(failed)).toBe(false);
    expect(seen(failed)).toBe(false);
    expect(seen(report('c-aaaa', HASH, { visibility: 'hidden' }))).toBe(false);
    expect(seen(failed)).toBe(false);
    expect(seen(report('c-aaaa', BUILTIN_HASH))).toBe(false);
    expect(seen(failed)).toBe(false);
    expect(seen(report('c-aaaa', HASH))).toBe(false);
    expect(seen(failed)).toBe(true);
    // a later hidden report keeps what was seen, and another client has seen nothing
    r.ring.post(report('c-aaaa', HASH, { visibility: 'hidden' }));
    expect(seen(failed)).toBe(true);
    expect(seen(report('c-bbbb', HASH, { ok: false }))).toBe(false);
    r.clock.advance(REPORT_TTL_MS + 1);
    expect(seen(failed)).toBe(false);
  });
});

// ---- the guarded rollback ----------------------------------------------------------------------------------------------

interface Rig {
  readonly ws: WorkspaceRef;
  readonly clock: FakeClock;
  readonly dir: string;
  readonly codes: string[];
  open(fs?: Partial<CustomizeFs>): Promise<CustomizeStore>;
}

function rig(): Rig {
  const root = path.join(temp('customize-report').path, 'instances');
  mkdirSync(path.join(root, 'user'), { recursive: true });
  const ws = resolveWorkspace(root, 'user');
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  const codes: string[] = [];
  return {
    ws,
    clock,
    dir: path.join(ws.dir, 'customize'),
    codes,
    async open(fs) {
      const store = openCustomizeStore({
        ws,
        clock,
        catalogue: () => catalogue,
        errors: { push: (entry) => codes.push(entry.code) },
        ...(fs === undefined ? {} : { fs }),
      });
      await store.load();
      return store;
    },
  };
}

const apply = async (store: CustomizeStore, ...ops: LayoutOp[]): Promise<string> => {
  const result = await store.applyOps({ baseHash: store.snapshot().hash, ops });
  expect(result.applied).toBe(true);
  return result.snapshot.hash;
};
const HIDE: LayoutOp = { op: 'hide', panel: 'projects' };
const RIGHT: LayoutOp = { op: 'move', panel: 'projects', side: 'right' };
const WIDE: LayoutOp = { op: 'resize', panel: 'projects', size: { px: 500 } };

/** The client renders the applied layout, then says it could not. */
async function fail(store: CustomizeStore, clientId = 'c-aaaa'): Promise<boolean> {
  const { hash } = store.snapshot();
  await store.postReport(report(clientId, hash));
  return (await store.postReport(report(clientId, hash, { ok: false }))).rolledBack;
}

const audit = (r: Rig): string => {
  const file = path.join(r.ws.dir, 'audit', 'changes.md');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};
const revisions = (r: Rig): string[] =>
  existsSync(path.join(r.dir, 'history')) ? readdirSync(path.join(r.dir, 'history')).sort() : [];
const newestRevision = (r: Rig): unknown =>
  JSON.parse(readFileSync(path.join(r.dir, 'history', revisions(r).at(-1) ?? ''), 'utf8')) as unknown;

describe('LAY-L2c: the guarded rollback', () => {
  it('goes back to the previous revision once, as a revision of its own by the system', async () => {
    const r = rig();
    const store = await r.open();
    const good = await apply(store, HIDE);
    const bad = await apply(store, { op: 'show', panel: 'projects' }, RIGHT);

    expect(await fail(store)).toBe(true);
    expect(store.snapshot()).toMatchObject({ hash: good, seq: 3, canUndo: true });
    expect(newestRevision(r)).toMatchObject({ seq: 3, kind: 'rollback', by: 'system', rollbackOf: 2, hash: good });
    expect(audit(r)).toContain('| customize.rollback\n');
    expect(audit(r)).toContain('- Summary: Rolled back revision 2 as revision 3 of layout default by system\n');

    // the report that already caused it changes nothing more
    await expect(store.postReport(report('c-aaaa', bad, { ok: false }))).resolves.toEqual({ rolledBack: false });
    expect(store.snapshot().seq).toBe(3);
  });

  it('commits the built-in when there is no previous revision', async () => {
    const r = rig();
    const store = await r.open();
    await apply(store, HIDE);
    expect(await fail(store)).toBe(true);
    expect(store.snapshot()).toMatchObject({ hash: BUILTIN_HASH, seq: 2, layout: 'default' });
  });

  it('has nothing to go back to when the built-in itself fails', async () => {
    const r = rig();
    const store = await r.open();
    expect(await fail(store)).toBe(false);
    expect(store.snapshot()).toMatchObject({ hash: BUILTIN_HASH, seq: 0 });
    expect(revisions(r)).toEqual([]);
  });

  it('ignores a forged ok:false of an unknown client and a forged ok:true', async () => {
    const r = rig();
    const store = await r.open();
    await apply(store, HIDE);
    const hash = await apply(store, { op: 'show', panel: 'projects' }, WIDE);
    await store.postReport(report('c-real', hash));

    for (let i = 0; i < 3; i += 1) {
      await expect(store.postReport(report('c-fake', hash, { ok: false }))).resolves.toEqual({ rolledBack: false });
    }
    await expect(store.postReport(report('c-fake', hash))).resolves.toEqual({ rolledBack: false });
    await expect(store.postReport(report('c-real', BUILTIN_HASH, { ok: false }))).resolves.toEqual({
      rolledBack: false,
    });
    await store.tickNow();
    expect(store.snapshot()).toMatchObject({ hash, seq: 2 });
  });

  it('needs the rendering to be fresh and visible', async () => {
    const r = rig();
    const store = await r.open();
    const hash = await apply(store, HIDE);
    await store.postReport(report('c-aaaa', hash, { visibility: 'hidden' }));
    await expect(store.postReport(report('c-aaaa', hash, { ok: false }))).resolves.toEqual({ rolledBack: false });
    await store.postReport(report('c-bbbb', hash));
    r.clock.advance(REPORT_TTL_MS + 1);
    await expect(store.postReport(report('c-bbbb', hash, { ok: false }))).resolves.toEqual({ rolledBack: false });
    expect(store.snapshot().seq).toBe(1);
  });

  it('rolls back at most once in 60 seconds', async () => {
    const r = rig();
    const store = await r.open();
    await apply(store, HIDE);
    await apply(store, { op: 'show', panel: 'projects' }, RIGHT);
    expect(await fail(store)).toBe(true);
    const third = await apply(store, { op: 'show', panel: 'projects' }, WIDE);

    r.clock.advance(59_999);
    expect(await fail(store)).toBe(false);
    await store.tickNow();
    expect(store.snapshot().hash).toBe(third);

    r.clock.advance(1);
    expect(await fail(store)).toBe(true);
    expect(store.snapshot().hash).not.toBe(third);
  });

  it('never goes back to a layout that failed (no loop)', async () => {
    const r = rig();
    const store = await r.open();
    const first = await apply(store, HIDE);
    await apply(store, { op: 'show', panel: 'projects' }, RIGHT);
    expect(await fail(store)).toBe(true);
    expect(store.snapshot().hash).toBe(first);
    r.clock.advance(60_000);
    // the layout before the failed one fails too: the failed one is skipped and the built-in is committed
    expect(await fail(store)).toBe(true);
    expect(store.snapshot().hash).toBe(BUILTIN_HASH);
    r.clock.advance(60_000);
    expect(await fail(store)).toBe(false);
  });

  it('keeps the marker for a new store instance (I8)', async () => {
    const r = rig();
    const store = await r.open();
    const good = await apply(store, HIDE);
    const bad = await apply(store, { op: 'show', panel: 'projects' }, RIGHT);
    expect(await fail(store)).toBe(true);

    const next = await r.open();
    // the person applies the failed layout again
    await next.undo({ to: 2 });
    expect(next.snapshot().hash).toBe(bad);
    expect(await fail(next)).toBe(false);
    expect(next.snapshot().hash).toBe(bad);

    // and the rollback of another layout does not land on it
    await next.undo({ to: 1 });
    expect(next.snapshot().hash).toBe(good);
    expect(await fail(next)).toBe(true);
    expect(next.snapshot().hash).toBe(BUILTIN_HASH);
  });

  it('remembers the hash only after the commit: a busy mutex is tried again', async () => {
    const r = rig();
    const store = openCustomizeStore({ ws: r.ws, clock: r.clock, catalogue: () => catalogue, mutexTimeoutMs: 20 });
    await store.load();
    await apply(store, HIDE);
    const bad = store.snapshot().hash;

    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = (): void => undefined;
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const holder = withTaskMutex(r.ws, async () => {
      entered();
      await held;
    });
    await inside;

    expect(await fail(store)).toBe(false);
    await store.tickNow();
    expect(store.snapshot().hash).toBe(bad);
    release();
    await holder;

    await store.tickNow();
    expect(store.snapshot()).toMatchObject({ hash: BUILTIN_HASH, seq: 2 });
  });

  it('drops a waiting rollback when the person changed the layout first', async () => {
    const r = rig();
    const store = openCustomizeStore({ ws: r.ws, clock: r.clock, catalogue: () => catalogue, mutexTimeoutMs: 20 });
    await store.load();
    await apply(store, HIDE);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = (): void => undefined;
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const holder = withTaskMutex(r.ws, async () => {
      entered();
      await held;
    });
    await inside;
    expect(await fail(store)).toBe(false);
    release();
    await holder;

    const next = await apply(store, { op: 'show', panel: 'projects' }, RIGHT);
    await store.tickNow();
    expect(store.snapshot()).toMatchObject({ hash: next, seq: 2 });
  });

  it('tries again with the next report when the commit failed, and says so with a code', async () => {
    const r = rig();
    let failing = false;
    const node = createNodeCustomizeFs();
    const store = await r.open({
      writeAtomic: (file, data) => (failing ? Promise.reject(new Error('disk')) : node.writeAtomic(file, data)),
    });
    await apply(store, HIDE);
    failing = true;
    expect(await fail(store)).toBe(false);
    expect(store.snapshot().seq).toBe(1);
    expect(r.codes).toContain('layout_rollback_failed');
    failing = false;
    expect(await fail(store)).toBe(true);
    expect(store.snapshot()).toMatchObject({ hash: BUILTIN_HASH, seq: 2 });
  });

  it('gives the summary of what was posted', async () => {
    const r = rig();
    const store = await r.open();
    await store.postReport(report('c-aaaa', BUILTIN_HASH));
    r.clock.advance(3_000);
    expect(store.reports()).toEqual({ clients: [{ ...report('c-aaaa', BUILTIN_HASH), ageSeconds: 3 }] });
    await expect(store.postReport({ ...report('c-aaaa', BUILTIN_HASH), message: CANARY })).rejects.toThrow(
      CustomizeError,
    );
  });
});
