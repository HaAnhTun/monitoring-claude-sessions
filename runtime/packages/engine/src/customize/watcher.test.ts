// The running store (ADR 0121): the 1 s poll, the tick jobs, last good wins with the cold-start fallback and the settings
// that are read while the app runs. Every layout here is invented test data.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { FakeClock, FIXTURE_EPOCH_MS, snapshotTree, useTempDirs } from '@mcs/testkit';
import { BOOTSTRAP_PANEL_FACTS, DRIFT_POLL_MS, createStaticCatalogue, type LayoutOp } from '@mcs/shared/layout';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RuntimeComponent } from '../runtime/instance-runtime.ts';
import { resolveWorkspace } from '../workspace/paths.ts';
import { createNodeCustomizeFs, openCustomizeStore, type CustomizeStore, type CustomizeStoreOptions } from './index.ts';

const temp = useTempDirs();
const catalogue = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS);
const running: CustomizeStore[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const store of running.splice(0)) await store.stop(0);
});

function rig() {
  const root = path.join(temp('customize-watcher').path, 'instances');
  mkdirSync(path.join(root, 'user'), { recursive: true });
  const ws = resolveWorkspace(root, 'user');
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  const codes: string[] = [];
  const create = (over: Partial<CustomizeStoreOptions> = {}): CustomizeStore =>
    openCustomizeStore({
      ws,
      clock,
      catalogue: () => catalogue,
      errors: { push: (entry) => void codes.push(entry.code) },
      hint: false,
      pollMs: 3_600_000,
      ...over,
    });
  return {
    ws,
    codes,
    dir: path.join(ws.dir, 'customize'),
    create,
    async started(over: Partial<CustomizeStoreOptions> = {}): Promise<CustomizeStore> {
      const store = create(over);
      running.push(store);
      await store.start();
      return store;
    },
  };
}
type Rig = ReturnType<typeof rig>;

const resize = (px: number): LayoutOp => ({ op: 'resize', panel: 'projects', size: { px } });
const at = (r: Rig, ...parts: string[]): string => path.join(r.dir, ...parts);
const apply = (store: CustomizeStore, ...ops: LayoutOp[]) => store.applyOps({ baseHash: store.snapshot().hash, ops });
const settings = (r: Rig, text: string): void => {
  mkdirSync(r.dir, { recursive: true });
  writeFileSync(at(r, 'settings.json'), text);
};
const enabled = (value: boolean): string => JSON.stringify({ schema: 'caw.customize/1', enabled: value });

describe('LAY-L2b: the running store', () => {
  it('is a runtime component that writes nothing on a first run', async () => {
    const r = rig();
    const before = snapshotTree(r.ws.dir);
    const store = await r.started();
    const component: RuntimeComponent = store;
    expect(component.name).toBe('customize');
    await store.tickNow();
    expect(snapshotTree(r.ws.dir)).toBe(before);
    await store.start();
    await store.stop(0);
    await store.stop(0);
  });

  it(`looks at the files every ${String(DRIFT_POLL_MS)} ms until it is stopped`, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const r = rig();
    let ticks = 0;
    let next = Promise.withResolvers<undefined>();
    const store = await r.started({
      pollMs: undefined,
      tickJobs: [
        () => {
          ticks += 1;
          next.resolve(undefined);
        },
      ],
    });
    expect(ticks).toBe(1);
    for (const expected of [2, 3]) {
      // the next timer is armed once the tick before it is over
      await vi.waitFor(() => {
        expect(vi.getTimerCount()).toBe(1);
      });
      next = Promise.withResolvers<undefined>();
      await vi.advanceTimersByTimeAsync(DRIFT_POLL_MS);
      await next.promise;
      expect(ticks).toBe(expected);
    }
    await store.stop(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('runs every tick job on each tick, and a job that fails stops neither the tick nor the next job', async () => {
    const r = rig();
    const ran: string[] = [];
    const store = await r.started({
      tickJobs: [
        () => {
          ran.push('first');
          throw new Error('a job that fails');
        },
        async () => {
          await Promise.resolve();
          ran.push('second');
        },
      ],
    });
    await store.tickNow();
    await store.tickNow();
    expect(ran).toEqual(['first', 'second', 'first', 'second', 'first', 'second']);
    // once, although it failed on every tick: the ring of errors keeps room for others
    expect(r.codes).toEqual(['layout_tick_job_failed']);
  });

  it('reports a tick job that fails again after it recovered, and each failing job for itself', async () => {
    const r = rig();
    let fail = true;
    const store = await r.started({
      tickJobs: [
        () => {
          if (fail) throw new Error('a job that fails for a while');
        },
        () => {
          throw new Error('a job that always fails');
        },
      ],
    });
    await store.tickNow();
    expect(r.codes).toEqual(['layout_tick_job_failed', 'layout_tick_job_failed']);
    fail = false;
    await store.tickNow();
    fail = true;
    await store.tickNow();
    await store.tickNow();
    expect(r.codes).toEqual(['layout_tick_job_failed', 'layout_tick_job_failed', 'layout_tick_job_failed']);
  });

  it.each([
    ['tick', (store: CustomizeStore) => store.tickNow()],
    ['load', (store: CustomizeStore) => store.load()],
  ])('clears the report of a %s that could not read its folder once it can again', async (_name, look) => {
    const r = rig();
    const node = createNodeCustomizeFs();
    let fail = false;
    const store = await r.started({
      fs: {
        dirState: (dir) => {
          if (!fail) return node.dirState(dir);
          fail = false;
          return Promise.reject(Object.assign(new Error('refused'), { code: 'EACCES', syscall: 'lstat' }));
        },
      },
    });
    await apply(store, resize(400));
    await store.tickNow();
    fail = true;
    await look(store);
    expect(store.snapshot().status).toEqual({ state: 'degraded', code: 'active_unreadable' });
    await store.tickNow();
    expect(store.snapshot().status).toEqual({ state: 'ok', code: null });
  });

  it('reads the enabled switch while it runs', async () => {
    const r = rig();
    const store = await r.started();
    expect(store.snapshot().enabled).toBe(false);
    settings(r, enabled(true));
    await store.tickNow();
    expect(store.snapshot().enabled).toBe(true);
    settings(r, enabled(false));
    await store.tickNow();
    expect(store.snapshot().enabled).toBe(false);
  });

  it('writes the switch and nothing else into settings.json', async () => {
    const r = rig();
    const store = await r.started();
    await expect(store.updateSettings({ enabled: true })).resolves.toEqual({
      schema: 'caw.customize/1',
      enabled: true,
    });
    expect(store.snapshot().enabled).toBe(true);
    expect(JSON.parse(readFileSync(at(r, 'settings.json'), 'utf8'))).toEqual({
      schema: 'caw.customize/1',
      enabled: true,
    });
    const offline = r.create();
    await offline.load();
    expect(offline.snapshot().enabled).toBe(true);
  });

  it('keeps the last switch over a settings file it cannot use, and never writes over a newer one', async () => {
    const r = rig();
    settings(r, enabled(true));
    const store = await r.started();
    settings(r, '{"schema":');
    await store.tickNow();
    expect(store.snapshot()).toMatchObject({
      enabled: true,
      status: { state: 'degraded', code: 'settings_unreadable' },
    });
    const newer = '{"schema":"caw.customize/2","enabled":false}';
    settings(r, newer);
    await store.tickNow();
    await expect(store.updateSettings({ enabled: false })).rejects.toMatchObject({ code: 'schema_newer' });
    expect(readFileSync(at(r, 'settings.json'), 'utf8')).toBe(newer);
    settings(r, enabled(false));
    await store.tickNow();
    expect(store.snapshot()).toMatchObject({ enabled: false, status: { state: 'ok', code: null } });
  });

  it('lets the last good layout win over a corrupt pointer while it runs, and reports it', async () => {
    const r = rig();
    const store = await r.started();
    await apply(store, resize(400));
    const hash = store.snapshot().hash;
    writeFileSync(at(r, 'active.json'), 'not a pointer');
    await store.tickNow();
    expect(store.snapshot()).toMatchObject({ hash, seq: 1, status: { state: 'degraded' } });
    expect(r.codes).toContain('tampered');
  });

  it('falls back on a cold start and leaves the files as they are', async () => {
    const r = rig();
    const first = await r.started();
    await apply(first, resize(400));
    await apply(first, { op: 'hide', panel: 'projects' });
    await first.stop(0);
    writeFileSync(at(r, 'active.json'), 'not a pointer');
    const store = await r.started();
    await store.tickNow();
    expect(store.snapshot()).toMatchObject({
      seq: 2,
      source: 'fallback',
      status: { state: 'degraded', code: 'active_unreadable' },
    });
    expect(readFileSync(at(r, 'active.json'), 'utf8')).toBe('not a pointer');
    expect(existsSync(path.join(r.ws.dir, 'customize', 'proposals'))).toBe(false);
  });
});
