// The drift rule and the tamper rule (ADR 0121): an edited layout file is a proposal, and the applied files changed by
// anything else while the store runs are restored from memory. Every layout here is invented test data.
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { FakeClock, FIXTURE_EPOCH_MS, makeJunction, snapshotTree, useTempDirs } from '@mcs/testkit';
import {
  BOOTSTRAP_PANEL_FACTS,
  DEFAULT_LAYOUT,
  LAYOUT_MAX_BYTES,
  PROPOSALS_PENDING_MAX,
  createStaticCatalogue,
  formatLayout,
  type LayoutDocument,
  type LayoutOp,
} from '@mcs/shared/layout';
import { afterEach, describe, expect, it } from 'vitest';

import { resolveWorkspace } from '../workspace/paths.ts';
import { openCustomizeStore, type CustomizeStore, type CustomizeStoreOptions } from './index.ts';

const temp = useTempDirs();
const catalogue = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS);
const running: CustomizeStore[] = [];

afterEach(async () => {
  for (const store of running.splice(0)) await store.stop(0);
});

function rig() {
  const root = path.join(temp('customize-drift').path, 'instances');
  mkdirSync(path.join(root, 'user'), { recursive: true });
  const ws = resolveWorkspace(root, 'user');
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  const create = (over: Partial<CustomizeStoreOptions> = {}): CustomizeStore =>
    openCustomizeStore({ ws, clock, catalogue: () => catalogue, hint: false, pollMs: 3_600_000, ...over });
  return {
    ws,
    clock,
    dir: path.join(ws.dir, 'customize'),
    /** A store that was only loaded: what a CLI process has, and here also the foreign writer. */
    async loaded(): Promise<CustomizeStore> {
      const store = create();
      await store.load();
      return store;
    },
    /** The server's store: running, with the hint off; a test drives it with `tickNow`. */
    async started(over: Partial<CustomizeStoreOptions> = {}): Promise<CustomizeStore> {
      const store = create(over);
      running.push(store);
      await store.start();
      return store;
    },
  };
}
type Rig = ReturnType<typeof rig>;

const layout = (id: string, over: Partial<LayoutDocument> = {}): LayoutDocument => ({
  ...structuredClone(DEFAULT_LAYOUT),
  id,
  title: `Layout ${id}`,
  ...over,
});
/** The default layout with another width of the project list. */
const wide = (px: number): LayoutDocument => {
  const doc = structuredClone(DEFAULT_LAYOUT);
  if (doc.root.type === 'split' && doc.root.children[0] !== undefined) doc.root.children[0].size = { px };
  return doc;
};
const widthOf = (doc: LayoutDocument | null): unknown =>
  doc?.root.type === 'split' ? doc.root.children[0]?.size : undefined;
const resize = (px: number): LayoutOp => ({ op: 'resize', panel: 'projects', size: { px } });

const at = (r: Rig, ...parts: string[]): string => path.join(r.dir, ...parts);
const names = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder).sort() : []);
const read = (file: string): string => readFileSync(file, 'utf8');
const auditText = (r: Rig): string => {
  const file = path.join(r.ws.dir, 'audit', 'changes.md');
  return existsSync(file) ? read(file) : '';
};
function put(r: Rig, relative: string, text: string): string {
  const file = at(r, ...relative.split('/'));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
const edit = (r: Rig, doc: LayoutDocument): string => put(r, `layouts/${doc.id}.json`, formatLayout(doc));

const apply = (store: CustomizeStore, ...ops: LayoutOp[]) => store.applyOps({ baseHash: store.snapshot().hash, ops });

describe('LAY-L2b: drift', () => {
  it('turns an edit of the active layout file into one disk proposal that needs Apply', async () => {
    const r = rig();
    const store = await r.started();
    const served = store.snapshot().hash;
    const file = edit(r, wide(500));
    const text = read(file);
    await store.tickNow();
    await store.tickNow();
    expect(store.proposals()).toHaveLength(1);
    const p = store.proposals()[0];
    expect(p).toMatchObject({
      source: 'disk',
      status: 'pending',
      base: { id: 'default', hash: served },
      ops: null,
      changes: [{ kind: 'resized', panel: 'projects' }],
      file: { name: 'default.json' },
    });
    expect(store.snapshot().hash).toBe(served);
    expect(read(file)).toBe(text);
    const result = await store.applyProposal(p?.id ?? '', { candidateHash: p?.candidateHash ?? '' });
    expect(result).toMatchObject({ applied: true, snapshot: { seq: 1, hash: p?.candidateHash } });
    await store.tickNow();
    expect(store.proposals()).toEqual([]);
  });

  it('sees no change in an edit of the formatting alone', async () => {
    const r = rig();
    const store = await r.started();
    await apply(store, resize(400));
    const file = at(r, 'layouts', 'default.json');
    writeFileSync(file, JSON.stringify(JSON.parse(read(file))));
    await store.tickNow();
    expect(store.proposals({ status: 'all' })).toEqual([]);
  });

  it.each([
    ['not JSON', 'half an edit {', 'layout_syntax'],
    ['too large', ' '.repeat(LAYOUT_MAX_BYTES + 1), 'layout_too_large'],
    ['of another id', formatLayout(layout('other')), 'id_mismatch'],
    [
      'with a panel type that is not there',
      formatLayout({ ...wide(500), panels: { ...wide(500).panels, projects: { use: 'caw.unknown', config: {} } } }),
      'panel_type_unknown',
    ],
  ])('lists a file that is %s as a proposal that cannot be applied', async (_name, text, finding) => {
    const r = rig();
    const store = await r.started();
    put(r, 'layouts/default.json', text);
    await store.tickNow();
    await store.tickNow();
    expect(store.proposals()).toHaveLength(1);
    const p = store.proposals()[0];
    expect(p).toMatchObject({ source: 'disk', doc: null, candidateHash: null, changes: [] });
    expect(p?.findings.map((f) => f.code)).toContain(finding);
    const before = snapshotTree(r.ws.dir);
    await expect(store.applyProposal(p?.id ?? '', { candidateHash: '' })).rejects.toMatchObject({
      code: 'proposal_stale',
    });
    expect(snapshotTree(r.ws.dir)).toBe(before);
  });

  it('gives up the proposal of an edit that is gone from the file', async () => {
    const r = rig();
    const store = await r.started();
    put(r, 'layouts/default.json', 'half');
    await store.tickNow();
    edit(r, wide(500));
    await store.tickNow();
    expect(store.proposals().map((p) => widthOf(p.doc))).toEqual([{ px: 500 }]);
    edit(r, wide(510));
    await store.tickNow();
    expect(store.proposals().map((p) => widthOf(p.doc))).toEqual([{ px: 510 }]);
    edit(r, DEFAULT_LAYOUT);
    await store.tickNow();
    expect(store.proposals()).toEqual([]);
    // an edit that only went stale is proposed again when it is back
    edit(r, wide(500));
    await store.tickNow();
    expect(store.proposals()).toHaveLength(1);
  });

  it('does not propose a rejected hash again, and restores the file on request', async () => {
    const r = rig();
    const store = await r.started();
    await apply(store, resize(400));
    const file = edit(r, wide(500));
    await store.tickNow();
    const p = store.proposals()[0];
    await store.rejectProposal(p?.id ?? '');
    await store.tickNow();
    await store.tickNow();
    expect(store.proposals()).toEqual([]);
    expect(widthOf(JSON.parse(read(file)) as LayoutDocument)).toEqual({ px: 500 });

    const second = edit(r, wide(520));
    await store.tickNow();
    const other = store.proposals()[0];
    const text = read(second);
    await store.rejectProposal(other?.id ?? '', { restoreFile: true });
    expect(read(second)).toBe(formatLayout(store.snapshot().doc));
    // the edit that was thrown out is kept
    expect(names(at(r, 'trash')).map((name) => read(at(r, 'trash', name)))).toContain(text);
    await store.tickNow();
    expect(store.proposals()).toEqual([]);
  });

  it('does not propose a rejected broken file again', async () => {
    const r = rig();
    const store = await r.started();
    put(r, 'layouts/default.json', 'broken');
    await store.tickNow();
    await store.rejectProposal(store.proposals()[0]?.id ?? '');
    await store.tickNow();
    expect(store.proposals()).toEqual([]);
  });

  it('adds no disk proposal beyond the cap', async () => {
    const r = rig();
    const store = await r.started();
    for (let i = 0; i < PROPOSALS_PENDING_MAX; i += 1) {
      await store.propose({ source: 'agent', ops: [resize(300 + i)] });
    }
    edit(r, wide(900));
    await store.tickNow();
    expect(store.proposals()).toHaveLength(PROPOSALS_PENDING_MAX);
    expect(store.proposals().every((p) => p.source === 'agent')).toBe(true);
  });

  it('sees a proposal that a second store instance wrote, with fs.watch off', async () => {
    const r = rig();
    const server = await r.started();
    const cli = await r.loaded();
    const result = await cli.propose({ source: 'agent', ops: [resize(400)] });
    expect(server.proposals()).toEqual([]);
    await server.tickNow();
    expect(server.proposals()).toEqual([result.proposal]);
  });
});

/** A running store with one committed revision, and what its two engine files hold. */
async function committed() {
  const r = rig();
  const store = await r.started();
  await apply(store, resize(400));
  await store.tickNow();
  const revision = at(r, 'history', names(at(r, 'history'))[0] ?? '');
  return {
    r,
    store,
    hash: store.snapshot().hash,
    pointer: read(at(r, 'active.json')),
    revision,
    revisionText: read(revision),
  };
}

describe('LAY-L2b: the tamper rule', () => {
  it('restores a self-consistent foreign pointer and revision, proposes the document and audits it', async () => {
    const { r, store, hash, pointer, revision, revisionText } = await committed();
    // a second writer makes a commit that is consistent in every file
    const foreign = await r.loaded();
    await apply(foreign, resize(700));
    const foreignHash = foreign.snapshot().hash;
    expect(names(at(r, 'history'))).toHaveLength(2);

    await store.tickNow();
    expect(store.snapshot()).toMatchObject({ hash, seq: 1, status: { state: 'degraded', code: 'tampered' } });
    expect(read(at(r, 'active.json'))).toBe(pointer);
    expect(read(revision)).toBe(revisionText);
    expect(names(at(r, 'history'))).toEqual([path.basename(revision)]);
    expect(store.proposals()).toHaveLength(1);
    expect(store.proposals()[0]).toMatchObject({ source: 'disk', candidateHash: foreignHash, file: null });
    expect(auditText(r)).toContain('| customize.tampered\n');
    expect(auditText(r)).toContain('Restored layout default at revision 1 after a change outside the app by system');

    // once: the next ticks find the files as they were committed
    await store.tickNow();
    expect(auditText(r).match(/customize\.tampered/g)).toHaveLength(1);
    expect(store.proposals()).toHaveLength(1);
    // a restart reads the committed layout
    const restarted = await r.loaded();
    expect(restarted.snapshot()).toMatchObject({ hash, seq: 1, status: { state: 'ok' } });

    // only Apply makes it the layout, and that ends the report
    const p = store.proposals()[0];
    const result = await store.applyProposal(p?.id ?? '', { candidateHash: foreignHash });
    expect(result.snapshot).toMatchObject({ hash: foreignHash, seq: 2, status: { state: 'ok', code: null } });
  });

  it('gives the working copy the applied layout when a foreign commit is rejected with restoreFile', async () => {
    const { r, store, hash } = await committed();
    const foreign = await r.loaded();
    await apply(foreign, resize(700));
    const file = at(r, 'layouts', 'default.json');
    const foreignText = read(file);
    await store.tickNow();
    await store.tickNow();
    expect(store.proposals()).toHaveLength(1);
    const p = store.proposals()[0];
    expect(p).toMatchObject({ source: 'disk', file: null });
    await store.rejectProposal(p?.id ?? '', { restoreFile: true });
    expect(read(file)).toBe(formatLayout(store.snapshot().doc));
    expect(names(at(r, 'trash')).map((name) => read(at(r, 'trash', name)))).toContain(foreignText);
    await store.tickNow();
    expect(store.proposals()).toEqual([]);
    expect(store.snapshot()).toMatchObject({ hash, status: { state: 'ok', code: null } });
  });

  it('restores a revision file that was edited and proposes what it held', async () => {
    const { r, store, hash, revision, revisionText } = await committed();
    writeFileSync(revision, revisionText.replace('"px":400', '"px":750'));
    await store.tickNow();
    expect(read(revision)).toBe(revisionText);
    expect(store.snapshot()).toMatchObject({ hash, status: { code: 'tampered' } });
    expect(store.proposals().map((p) => widthOf(p.doc))).toEqual([{ px: 750 }]);
    expect(auditText(r)).toContain('customize.tampered');
  });

  it('serves nothing foreign to a change or a load that comes before the next tick', async () => {
    const { r, store, hash } = await committed();
    const foreign = await r.loaded();
    await apply(foreign, resize(700));
    await store.load();
    expect(store.snapshot()).toMatchObject({ hash, seq: 1 });

    const again = await r.loaded();
    await apply(again, resize(720));
    const result = await store.applyOps({ baseHash: hash, ops: [{ op: 'hide', panel: 'projects' }] });
    expect(result.snapshot.seq).toBe(2);
    expect(result.snapshot.doc.panels['projects']).toBeDefined();
    expect(JSON.stringify(result.snapshot.doc.root)).not.toContain('720');
    expect(auditText(r).match(/customize\.tampered/g)).toHaveLength(2);
  });

  it('removes a pointer that was made where none was, and proposes its document', async () => {
    const r = rig();
    const store = await r.started();
    const hash = store.snapshot().hash;
    const foreign = await r.loaded();
    await apply(foreign, resize(700));
    await store.tickNow();
    expect(existsSync(at(r, 'active.json'))).toBe(false);
    expect(names(at(r, 'history'))).toEqual([]);
    expect(store.snapshot()).toMatchObject({ hash, seq: 0, status: { code: 'tampered' } });
    expect(store.proposals().map((p) => widthOf(p.doc))).toEqual([{ px: 700 }]);
  });

  it('proposes a foreign switch to another layout so that Apply can do it', async () => {
    const { r, store, hash } = await committed();
    edit(r, { ...wide(700), id: 'dev', title: 'Layout dev' });
    const foreign = await r.loaded();
    await foreign.switchTo('dev');
    await store.tickNow();
    expect(store.snapshot()).toMatchObject({ layout: 'default', hash });
    const p = store.proposals().find((one) => one.doc?.id === 'dev');
    // the foreign writer's own file of that layout says the same: the list is against what is served
    expect(p).toMatchObject({
      source: 'disk',
      base: { id: 'dev' },
      changes: [{ kind: 'resized', panel: 'projects' }],
    });
    const result = await store.applyProposal(p?.id ?? '', { candidateHash: p?.candidateHash ?? '' });
    expect(result.snapshot).toMatchObject({ layout: 'dev', seq: 2 });
  });

  it('keeps a foreign document that cannot be proposed in trash', async () => {
    const { r, store, hash } = await committed();
    for (let i = 0; i < PROPOSALS_PENDING_MAX; i += 1) {
      await store.propose({ source: 'agent', ops: [resize(300 + i)] });
    }
    const foreign = await r.loaded();
    await apply(foreign, resize(700));
    const foreignText = formatLayout(foreign.snapshot().doc);
    await store.tickNow();
    expect(store.snapshot().hash).toBe(hash);
    expect(names(at(r, 'trash')).map((name) => read(at(r, 'trash', name)))).toContain(foreignText);
  });

  it('restores a deleted pointer and one that became a hard link, without writing through it', async () => {
    const { r, store, hash, pointer } = await committed();
    rmSync(at(r, 'active.json'));
    await store.tickNow();
    expect(read(at(r, 'active.json'))).toBe(pointer);

    const outside = put(r, 'outside.txt', 'a file of the person');
    rmSync(at(r, 'active.json'));
    linkSync(outside, at(r, 'active.json'));
    await store.tickNow();
    expect(read(outside)).toBe('a file of the person');
    expect(read(at(r, 'active.json'))).toBe(pointer);
    expect(store.snapshot().hash).toBe(hash);
  });

  it('never writes over a pointer of a newer version, and serves what it committed', async () => {
    const { r, store, hash } = await committed();
    const newer = '{"schema":"caw.active/2","shape":"unknown"}';
    put(r, 'active.json', newer);
    await store.tickNow();
    expect(read(at(r, 'active.json'))).toBe(newer);
    expect(store.snapshot()).toMatchObject({ hash, status: { state: 'degraded', code: 'schema_newer' } });
    await expect(apply(store, resize(500))).rejects.toMatchObject({ code: 'schema_newer' });
  });

  it('writes nothing into a folder that became a link, and still serves what it committed', async () => {
    const { r, store, hash } = await committed();
    const foreign = await r.loaded();
    await apply(foreign, resize(700));
    const elsewhere = at(r, 'elsewhere');
    renameSync(at(r, 'history'), elsewhere);
    makeJunction(at(r, 'history'), elsewhere);
    const before = names(elsewhere).map((name) => read(path.join(elsewhere, name)));
    await store.tickNow();
    await store.load();
    expect(store.snapshot()).toMatchObject({ hash, seq: 1, status: { state: 'degraded', code: 'tampered' } });
    expect(names(elsewhere).map((name) => read(path.join(elsewhere, name)))).toEqual(before);
    await expect(apply(store, resize(500))).rejects.toMatchObject({ code: 'state_unwritable' });
  });

  it('lists no foreign revision in the history', async () => {
    const { r, store } = await committed();
    const foreign = await r.loaded();
    await apply(foreign, resize(700));
    expect((await store.history()).map((entry) => entry.seq)).toEqual([1]);
  });

  it('trusts the files on a cold start', async () => {
    const { r, store } = await committed();
    await store.stop(0);
    const foreign = await r.loaded();
    await apply(foreign, resize(700));
    const restarted = await r.started();
    expect(restarted.snapshot()).toMatchObject({ seq: 2, status: { state: 'ok', code: null } });
  });
});
