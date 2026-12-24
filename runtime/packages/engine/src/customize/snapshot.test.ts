// What `GET /layout` serves and its ETag (ADR 0122). Every layout here is invented test data.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { FakeClock, FIXTURE_EPOCH_MS, useTempDirs } from '@mcs/testkit';
import {
  BOOTSTRAP_PANEL_FACTS,
  DEFAULT_LAYOUT,
  LayoutGetResponseSchema,
  createStaticCatalogue,
  formatLayout,
  type PanelCatalogue,
} from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { resolveWorkspace } from '../workspace/paths.ts';
import { openCustomizeStore, type CustomizeStore } from './index.ts';
import { matchesEtag } from './snapshot.ts';

const temp = useTempDirs();
const full = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS);
const ETAG_RE = /^W\/"(\d+)-([0-9a-f]{12})"$/u;

async function rig(catalogue: () => PanelCatalogue = () => full) {
  const root = path.join(temp('customize-snapshot').path, 'instances');
  mkdirSync(path.join(root, 'user'), { recursive: true });
  const ws = resolveWorkspace(root, 'user');
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  const store = openCustomizeStore({ ws, clock, catalogue });
  await store.load();
  return { ws, clock, store, dir: path.join(ws.dir, 'customize') };
}

/** The answer after a step, which must be valid and must have a new ETag. */
async function changes(store: CustomizeStore, step: () => unknown): Promise<string> {
  const before = store.response();
  await step();
  const after = store.response();
  expect(after.etag).not.toBe(before.etag);
  expect(after.body.revision).toBeGreaterThan(before.body.revision);
  expect(LayoutGetResponseSchema.safeParse(after.body).error?.issues ?? []).toEqual([]);
  return after.etag;
}

async function keeps(store: CustomizeStore, step: () => unknown): Promise<void> {
  const before = store.response();
  await step();
  expect(store.response()).toEqual(before);
}

describe('LAY-L2c: the response of the snapshot', () => {
  it('serves the first run', async () => {
    const { store } = await rig();
    const { etag, body } = store.response();
    expect(LayoutGetResponseSchema.parse(body)).toEqual(body);
    expect(body).toMatchObject({
      enabled: false,
      seq: 0,
      source: 'builtin',
      panels: { projects: { available: true }, terminal: { available: true } },
      pending: null,
      pendingCount: 0,
      driftOnDisk: false,
      slots: {},
      status: { state: 'ok', code: null },
      canUndo: false,
    });
    expect(body.document.id).toBe('default');
    const [, revision, hash12] = ETAG_RE.exec(etag) ?? [];
    expect(Number(revision)).toBe(body.revision);
    expect(hash12).toBe(body.hash.slice('sha256:'.length, 'sha256:'.length + 12));
  });

  it('keeps the ETag while nothing visible changes', async () => {
    const { store, clock } = await rig();
    await keeps(store, () => undefined);
    await keeps(store, () => store.load());
    await keeps(store, () => store.tickNow());
    await keeps(store, () => {
      clock.advance(10_000);
    });
    await keeps(store, () => store.postReport({ clientId: 'c-aaaa' }).catch(() => undefined));
  });

  it('changes the ETag with each visible change', async () => {
    const { store, dir } = await rig();
    const seen = new Set([store.response().etag]);
    const note = async (step: () => unknown) => seen.add(await changes(store, step));

    await note(() => store.updateSettings({ enabled: true }));
    await note(() => store.applyOps({ baseHash: store.snapshot().hash, ops: [{ op: 'hide', panel: 'projects' }] }));
    expect(store.response().body).toMatchObject({ source: 'user', seq: 1, canUndo: true });

    await note(() => store.propose({ source: 'agent', request: 'Show it', ops: [{ op: 'show', panel: 'projects' }] }));
    expect(store.response().body).toMatchObject({
      pending: {
        source: 'agent',
        request: 'Show it',
        changes: expect.arrayContaining([{ kind: 'shown', panel: 'projects' }]) as unknown,
      },
      pendingCount: 1,
      driftOnDisk: false,
    });
    const pending = store.proposals()[0];
    await note(() => store.rejectProposal(pending?.id ?? ''));

    await note(() => store.slots.bind('a', 'api-1'));
    expect(store.response().body.slots).toEqual({ a: { bound: true } });
    // another session in the same slot: the page must read the slots again
    await note(() => store.slots.bind('a', 'api-2'));
    await note(() => store.slots.sweep([]));

    await note(async () => {
      writeFileSync(path.join(dir, 'layouts', 'default.json'), formatLayout(DEFAULT_LAYOUT));
      await store.tickNow();
    });
    expect(store.response().body).toMatchObject({ pending: { source: 'disk' }, driftOnDisk: true });

    await note(async () => {
      writeFileSync(path.join(dir, 'active.json'), '{');
      await store.load();
    });
    expect(store.response().body.status).toMatchObject({ state: 'degraded' });
    expect(seen.size).toBe(10);
  });

  it('says which panels cannot run here, and why', async () => {
    let off = false;
    const facts = BOOTSTRAP_PANEL_FACTS.map((one) =>
      one.id === 'caw.terminal' ? { ...one, available: false, reason: 'disabled' as const } : one,
    );
    const { store } = await rig(() => (off ? createStaticCatalogue(facts) : full));
    await changes(store, () => {
      off = true;
    });
    expect(store.response().body.panels['terminal']).toEqual({ available: false, reason: 'disabled' });
    off = false;
    const none = await rig(() => createStaticCatalogue([]));
    expect(none.store.response().body.panels['terminal']).toEqual({ available: false });
  });

  it('shows the newest of the proposals that wait, without its document', async () => {
    const { store, clock } = await rig();
    await store.propose({ source: 'agent', request: 'first', ops: [{ op: 'hide', panel: 'projects' }] });
    clock.advance(1_000);
    await store.propose({
      source: 'agent',
      request: 'second',
      ops: [{ op: 'move', panel: 'projects', side: 'right' }],
    });
    const { body } = store.response();
    expect(body).toMatchObject({ pendingCount: 2, pending: { request: 'second' } });
    expect(Object.keys(body.pending ?? {})).not.toContain('doc');
    expect(body.pending?.findings).toEqual({ errors: 0, warnings: 0 });
  });

  it('a new store never repeats an ETag of an earlier one', async () => {
    const first = await rig();
    await first.store.updateSettings({ enabled: true });
    const earlier = first.store.response().etag;
    first.clock.advance(1_000);
    const second = openCustomizeStore({ ws: first.ws, clock: first.clock, catalogue: () => full });
    await second.load();
    expect(second.response().etag).not.toBe(earlier);
  });
});

describe('LAY-L2c: If-None-Match', () => {
  const etag = 'W/"14-5be2907c14aa"';

  it('compares the header as a list, weakly', () => {
    expect(matchesEtag(etag, etag)).toBe(true);
    expect(matchesEtag('"14-5be2907c14aa"', etag)).toBe(true);
    expect(matchesEtag(`W/"13-000000000000" , ${etag}`, etag)).toBe(true);
    expect(matchesEtag('*', etag)).toBe(true);
  });

  it('does not match another tag or no header', () => {
    expect(matchesEtag(undefined, etag)).toBe(false);
    expect(matchesEtag('', etag)).toBe(false);
    expect(matchesEtag('W/"15-5be2907c14aa"', etag)).toBe(false);
    expect(matchesEtag('14-5be2907c14aa', etag)).toBe(false);
  });
});
