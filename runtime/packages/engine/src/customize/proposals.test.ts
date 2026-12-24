// Proposals (ADR 0121): what may be staged, the state table by a fake clock, idempotence, the cap and apply-what-you-saw.
// Every layout here is invented test data.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { FakeClock, FIXTURE_EPOCH_MS, snapshotTree, useTempDirs } from '@mcs/testkit';
import {
  BOOTSTRAP_PANEL_FACTS,
  DEFAULT_LAYOUT,
  PROPOSALS_KEEP,
  PROPOSALS_PENDING_MAX,
  PROPOSAL_TTL_MS,
  createStaticCatalogue,
  formatLayout,
  type LayoutDocument,
  type LayoutOp,
  type PanelCatalogue,
  type PanelTypeFacts,
  type Proposal,
} from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { resolveWorkspace } from '../workspace/paths.ts';
import { CustomizeError, openCustomizeStore, type CustomizeStore, type ProposeResult } from './index.ts';

const temp = useTempDirs();
const catalogue = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS);
const CANARY = 'CANARY-title-and-request-text';
/** A panel type that asks for a permission, which the two of the default layout do not. */
const NOTES: PanelTypeFacts = {
  id: 'test.notes',
  available: true,
  single: false,
  sessionClass: false,
  sessionEntry: false,
  minWidthPx: null,
  permissions: ['test.read'],
  bindingOf: () => null,
  defaultConfig: () => ({}),
};

function rig() {
  const root = path.join(temp('customize-proposals').path, 'instances');
  mkdirSync(path.join(root, 'user'), { recursive: true });
  const ws = resolveWorkspace(root, 'user');
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  return {
    ws,
    clock,
    dir: path.join(ws.dir, 'customize'),
    async open(panels: PanelCatalogue = catalogue): Promise<CustomizeStore> {
      const store = openCustomizeStore({ ws, clock, catalogue: () => panels });
      await store.load();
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
const resize = (px: number): LayoutOp => ({ op: 'resize', panel: 'projects', size: { px } });
const at = (r: Rig, ...parts: string[]): string => path.join(r.dir, ...parts);
const names = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder).sort() : []);
const auditText = (r: Rig): string => {
  const file = path.join(r.ws.dir, 'audit', 'changes.md');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};
const putLayout = (r: Rig, doc: LayoutDocument): void => {
  mkdirSync(at(r, 'layouts'), { recursive: true });
  writeFileSync(at(r, 'layouts', `${doc.id}.json`), formatLayout(doc));
};

function staged(result: ProposeResult): Proposal {
  if (result.proposal === null) throw new Error('nothing was staged');
  return result.proposal;
}
const propose = async (store: CustomizeStore, px: number): Promise<Proposal> =>
  staged(await store.propose({ source: 'agent', ops: [resize(px)] }));
const apply = (store: CustomizeStore, p: Proposal) =>
  store.applyProposal(p.id, { candidateHash: p.candidateHash ?? '' });

async function rejection(promise: Promise<unknown>): Promise<CustomizeError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(CustomizeError);
  return error as CustomizeError;
}

describe('LAY-L2b: propose', () => {
  it('stages the operations with the candidate, its changes and its base, and applies nothing', async () => {
    const r = rig();
    const store = await r.open();
    const served = store.snapshot().hash;
    const result = await store.propose({
      source: 'agent',
      ops: [resize(400)],
      request: 'Wider project list',
      assumptions: ['The project names are long'],
    });
    expect(result).toMatchObject({ existing: false, unchanged: false });
    const p = staged(result);
    expect(p).toMatchObject({
      schema: 'caw.proposal/1',
      status: 'pending',
      source: 'agent',
      createdAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-02T00:00:00.000Z',
      base: { id: 'default', hash: served },
      ops: [resize(400)],
      changes: [{ kind: 'resized', panel: 'projects' }],
      request: 'Wider project list',
      assumptions: ['The project names are long'],
      file: null,
    });
    expect(p.id).toMatch(/^p-[0-9a-z]{8}$/);
    expect(p.as).toBeUndefined();
    expect(p.candidateHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(names(at(r, 'proposals'))).toEqual([`${p.id}.json`]);
    expect(store.proposals()).toEqual([p]);
    expect(store.proposal(p.id)).toEqual(p);
    expect(store.proposal('p-00000000')).toBeNull();
    expect(store.snapshot()).toMatchObject({ seq: 0, hash: served });
    expect(existsSync(at(r, 'active.json'))).toBe(false);
    expect(existsSync(at(r, 'layouts'))).toBe(false);
  });

  it('is idempotent by candidateHash, also for a whole document that says the same', async () => {
    const r = rig();
    const store = await r.open();
    const first = await propose(store, 400);
    const again = await store.propose({ source: 'person', ops: [resize(400)], request: 'other words' });
    expect(again).toMatchObject({ existing: true });
    expect(staged(again).id).toBe(first.id);
    const whole = await store.propose({ source: 'agent', doc: first.doc });
    expect(staged(whole).id).toBe(first.id);
    expect(names(at(r, 'proposals'))).toHaveLength(1);
  });

  it('stages a whole document with another id as a new layout', async () => {
    const r = rig();
    const store = await r.open();
    const p = staged(await store.propose({ source: 'agent', doc: layout('review') }));
    expect(p).toMatchObject({ base: { id: 'default' }, as: 'review', ops: null, doc: { id: 'review' } });
    const result = await apply(store, p);
    expect(result).toMatchObject({ applied: true, snapshot: { layout: 'review', seq: 1 } });
    expect(existsSync(at(r, 'layouts', 'review.json'))).toBe(true);
  });

  it('stages the operations under another name with `as`', async () => {
    const r = rig();
    const store = await r.open();
    const p = staged(await store.propose({ source: 'agent', as: 'wide', ops: [resize(500)] }));
    expect(p).toMatchObject({ as: 'wide', doc: { id: 'wide' } });
  });

  it('lists what a document of another layout changes against the served one, not against its own file', async () => {
    const r = rig();
    const doc = layout('dev', { panels: { ...DEFAULT_LAYOUT.panels, notes: { use: NOTES.id, config: {} } } });
    // the file of that layout already says the same, as after an agent wrote it before it proposed
    putLayout(r, doc);
    const store = await r.open(createStaticCatalogue([...BOOTSTRAP_PANEL_FACTS, NOTES]));
    const p = staged(await store.propose({ source: 'agent', doc }));
    expect(p).toMatchObject({
      base: { id: 'dev' },
      changes: [{ kind: 'added', panel: 'notes' }],
      permissions: ['test.read'],
    });
    await expect(apply(store, p)).resolves.toMatchObject({ applied: true, snapshot: { layout: 'dev' } });
  });

  it('says unchanged and stages nothing for the served layout as it is', async () => {
    const r = rig();
    const store = await r.open();
    const before = snapshotTree(r.ws.dir);
    await expect(store.propose({ source: 'agent', doc: DEFAULT_LAYOUT })).resolves.toEqual({
      proposal: null,
      existing: false,
      unchanged: true,
    });
    expect(snapshotTree(r.ws.dir)).toBe(before);
  });

  it('persists nothing for a candidate that cannot be applied', async () => {
    const r = rig();
    putLayout(r, layout('dev'));
    const store = await r.open();
    const before = snapshotTree(r.ws.dir);
    const deep = `${'['.repeat(5_000)}${']'.repeat(5_000)}`;
    const cases: [Parameters<CustomizeStore['propose']>[0], string, string | null][] = [
      [{ source: 'agent', ops: [{ op: 'hide', panel: 'nobody' }] }, 'layout_invalid', 'op_target_missing'],
      [
        {
          source: 'agent',
          ops: [{ op: 'add', use: 'caw.terminal', id: 'second', beside: 'terminal', side: 'right' }],
        },
        'layout_invalid',
        'terminal_bind_duplicate',
      ],
      [{ source: 'agent', ops: [] }, 'layout_invalid', 'op_invalid'],
      [{ source: 'agent', ops: Array.from({ length: 65 }, () => resize(400)) }, 'layout_invalid', 'op_invalid'],
      [{ source: 'agent' }, 'layout_invalid', 'layout_schema'],
      [{ source: 'agent', ops: [resize(400)], doc: DEFAULT_LAYOUT }, 'layout_invalid', 'layout_schema'],
      [{ source: 'agent', doc: { schema: 'caw.layout/1' } }, 'layout_invalid', null],
      [{ source: 'agent', doc: JSON.parse(deep) as unknown }, 'layout_invalid', 'json_too_deep'],
      [{ source: 'agent', ops: [resize(400)], request: 'a\u202eb' }, 'layout_invalid', 'layout_schema'],
      [{ source: 'agent', base: '../active', ops: [resize(400)] }, 'layout_not_found', null],
      [{ source: 'agent', base: 'missing', ops: [resize(400)] }, 'layout_not_found', null],
      [{ source: 'agent', as: 'CON', ops: [resize(400)] }, 'layout_not_found', null],
      [{ source: 'agent', as: 'dev', ops: [resize(400)] }, 'layout_invalid', 'layout_exists'],
    ];
    for (const [input, code, finding] of cases) {
      const error = await rejection(store.propose(input));
      expect([error.code, finding]).toEqual([code, finding]);
      if (finding !== null) expect(error.findings?.map((f) => f.code)).toContain(finding);
    }
    expect(snapshotTree(r.ws.dir)).toBe(before);
  });

  it(`refuses a flood at the cap of ${String(PROPOSALS_PENDING_MAX)} pending`, async () => {
    const r = rig();
    const store = await r.open();
    const made: Proposal[] = [];
    for (let i = 0; i < PROPOSALS_PENDING_MAX; i += 1) made.push(await propose(store, 300 + i));
    const error = await rejection(store.propose({ source: 'agent', ops: [resize(900)] }));
    expect(error.code).toBe('proposal_limit');
    expect(names(at(r, 'proposals'))).toHaveLength(PROPOSALS_PENDING_MAX);
    // the one that is there already is still answered
    expect((await propose(store, 300)).id).toBe(made[0]?.id);
    await store.rejectProposal(made[1]?.id ?? '');
    await expect(propose(store, 900)).resolves.toMatchObject({ status: 'pending' });
    expect(store.proposals()).toHaveLength(PROPOSALS_PENDING_MAX);
    expect(store.proposals({ status: 'all' })).toHaveLength(PROPOSALS_PENDING_MAX + 1);
    expect(store.proposals({ limit: 3 })).toHaveLength(3);
  });

  it('has no amend and no rebase', async () => {
    const store = await rig().open();
    expect('amend' in store).toBe(false);
    expect('rebase' in store).toBe(false);
    expect('amendProposal' in store).toBe(false);
  });

  it(`keeps at most ${String(PROPOSALS_KEEP)} files, and never drops a pending one`, async () => {
    const r = rig();
    const store = await r.open();
    const waiting = await propose(store, 400);
    // many resolved ones, all newer than the one that waits
    for (let i = 0; i < PROPOSALS_KEEP + 5; i += 1) {
      const id = `p-${String(i).padStart(8, '0')}`;
      const createdAt = `2026-01-01T00:00:01.${String(i).padStart(3, '0')}Z`;
      writeFileSync(
        at(r, 'proposals', `${id}.json`),
        JSON.stringify({ ...waiting, id, createdAt, status: 'rejected' }),
      );
    }
    await store.tickNow();
    const kept = names(at(r, 'proposals'));
    expect(kept).toHaveLength(PROPOSALS_KEEP);
    expect(kept).toContain(`${waiting.id}.json`);
    expect(kept).not.toContain('p-00000000.json');
    expect(kept).toContain('p-00000054.json');
    expect(store.proposals().map((p) => p.id)).toEqual([waiting.id]);
  });
});

describe('LAY-L2b: the proposal state table', () => {
  it('pending to applied: the revision names the proposal, and it cannot be applied twice', async () => {
    const r = rig();
    const store = await r.open();
    const p = await propose(store, 400);
    const result = await apply(store, p);
    expect(result).toMatchObject({ applied: true, snapshot: { seq: 1, hash: p.candidateHash } });
    expect(store.proposal(p.id)).toMatchObject({ status: 'applied', appliedSeq: 1 });
    expect(store.proposals()).toEqual([]);
    expect((await store.history())[0]).toMatchObject({ kind: 'apply', proposal: p.id });
    expect(auditText(r)).toContain('Applied layout default as revision 1 (1 ops) by ui');
    expect((await rejection(apply(store, p))).code).toBe('proposal_stale');
  });

  it('pending to rejected: it stays rejected and changes nothing', async () => {
    const r = rig();
    const store = await r.open();
    const p = await propose(store, 400);
    await store.rejectProposal(p.id);
    expect(store.proposal(p.id)).toMatchObject({ status: 'rejected', resolvedAt: '2026-01-01T00:00:00.000Z' });
    expect((await rejection(apply(store, p))).code).toBe('proposal_stale');
    await store.rejectProposal(p.id);
    expect(store.proposal(p.id)).toMatchObject({ status: 'rejected' });
    expect((await rejection(store.rejectProposal('p-00000000'))).code).toBe('proposal_not_found');
    expect((await rejection(store.rejectProposal('../active'))).code).toBe('proposal_not_found');
  });

  it('pending to stale: the layout it would replace moved, and proposing again works', async () => {
    const r = rig();
    const store = await r.open();
    const p = await propose(store, 400);
    await store.applyOps({ baseHash: store.snapshot().hash, ops: [resize(500)] });
    expect(store.proposal(p.id)).toMatchObject({ status: 'stale' });
    expect((await rejection(apply(store, p))).code).toBe('proposal_stale');
    expect(store.snapshot().seq).toBe(1);
    const again = await propose(store, 400);
    expect(again.id).not.toBe(p.id);
    await expect(apply(store, again)).resolves.toMatchObject({ applied: true });
  });

  it('pending to expired after 24 hours by the clock', async () => {
    const r = rig();
    const store = await r.open();
    const p = await propose(store, 400);
    r.clock.advance(PROPOSAL_TTL_MS - 1);
    await store.tickNow();
    expect(store.proposal(p.id)).toMatchObject({ status: 'pending' });
    r.clock.advance(1);
    await store.tickNow();
    expect(store.proposal(p.id)).toMatchObject({ status: 'expired', resolvedAt: '2026-01-02T00:00:00.000Z' });
    expect(readFileSync(at(r, 'proposals', `${p.id}.json`), 'utf8')).toContain('"status":"expired"');
    expect((await rejection(apply(store, p))).code).toBe('proposal_stale');
  });

  it('expires at apply time too, with no tick in between, and load writes nothing', async () => {
    const r = rig();
    const store = await r.open();
    const p = await propose(store, 400);
    r.clock.advance(PROPOSAL_TTL_MS);
    const before = snapshotTree(r.ws.dir);
    const offline = await r.open();
    expect(offline.proposal(p.id)).toMatchObject({ status: 'expired' });
    expect(snapshotTree(r.ws.dir)).toBe(before);
    expect((await rejection(apply(store, p))).code).toBe('proposal_stale');
    expect(store.snapshot().seq).toBe(0);
  });
});

describe('LAY-L2b: apply what you saw', () => {
  it('refuses another candidateHash and leaves every byte as it was', async () => {
    const r = rig();
    const store = await r.open();
    const p = await propose(store, 400);
    const before = snapshotTree(r.ws.dir);
    const error = await rejection(store.applyProposal(p.id, { candidateHash: `sha256:${'0'.repeat(64)}` }));
    expect(error.code).toBe('proposal_stale');
    expect((await rejection(store.applyProposal('p-00000000', { candidateHash: '' }))).code).toBe('proposal_not_found');
    expect(snapshotTree(r.ws.dir)).toBe(before);
  });

  it('never serves a proposal file whose document is not the one of its candidateHash', async () => {
    const r = rig();
    const store = await r.open();
    const p = await propose(store, 400);
    const file = at(r, 'proposals', `${p.id}.json`);
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll('"px":400', '"px":900'));
    await store.load();
    expect(store.proposal(p.id)).toBeNull();
    expect((await rejection(apply(store, p))).code).toBe('proposal_not_found');
    expect(store.snapshot().seq).toBe(0);
  });

  it('refuses a new layout whose name was taken since', async () => {
    const r = rig();
    const store = await r.open();
    const p = staged(await store.propose({ source: 'agent', as: 'wide', ops: [resize(500)] }));
    putLayout(r, layout('wide'));
    const error = await rejection(apply(store, p));
    expect(error.code).toBe('layout_invalid');
    expect(error.findings?.map((f) => f.code)).toEqual(['layout_exists']);
    expect(store.snapshot().seq).toBe(0);
  });

  it('writes no request, assumption or title into the audit trail', async () => {
    const r = rig();
    const store = await r.open();
    const doc = layout('review', { title: CANARY, description: CANARY });
    const p = staged(await store.propose({ source: 'agent', doc, request: CANARY, assumptions: [CANARY] }));
    await apply(store, p);
    expect(auditText(r)).toContain('customize.apply');
    expect(auditText(r)).not.toContain('CANARY');
  });
});
