// The core of the customization store (ADR 0121): revisions, the commit protocol, undo, switch, reset, the crash table and
// what a rejection leaves behind. Every layout here is invented test data.
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { FakeClock, FIXTURE_EPOCH_MS, makeJunction, snapshotTree, useTempDirs } from '@mcs/testkit';
import {
  BOOTSTRAP_PANEL_FACTS,
  DEFAULT_LAYOUT,
  HISTORY_KEEP,
  JSON_MAX_DEPTH,
  JSON_MAX_NODES,
  LAYOUT_MAX_BYTES,
  RESIZE_COALESCE_MS,
  TRASH_KEEP,
  createStaticCatalogue,
  formatLayout,
  type JsonValue,
  type LayoutDocument,
  type LayoutOp,
  type PanelTypeFacts,
} from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { withTaskMutex, resolveWorkspace, type WorkspaceRef } from '../workspace/paths.ts';
import { createNodeCustomizeFs, type CustomizeFs } from './fs.ts';
import { CustomizeError, openCustomizeStore, type CustomizeStore, type CustomizeStoreOptions } from './index.ts';

const temp = useTempDirs();
const catalogue = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS);
const CANARY = 'CANARY-title-and-request-text';

interface Rig {
  readonly ws: WorkspaceRef;
  readonly clock: FakeClock;
  readonly dir: string;
  open(over?: Partial<CustomizeStoreOptions>): CustomizeStore;
}

function rig(): Rig {
  const root = path.join(temp('customize-store').path, 'instances');
  mkdirSync(path.join(root, 'user'), { recursive: true });
  const ws = resolveWorkspace(root, 'user');
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  return {
    ws,
    clock,
    dir: path.join(ws.dir, 'customize'),
    open: (over = {}) => openCustomizeStore({ ws, clock, catalogue: () => catalogue, ...over }),
  };
}

const layout = (id: string, over: Partial<LayoutDocument> = {}): LayoutDocument => ({
  ...structuredClone(DEFAULT_LAYOUT),
  id,
  title: `Layout ${id}`,
  ...over,
});

/** A sizeable change of the default: the project list grows or shrinks. */
const resize = (px: number): LayoutOp => ({ op: 'resize', panel: 'projects', size: { px } });
const park: LayoutOp = { op: 'hide', panel: 'projects' };
const show: LayoutOp = { op: 'show', panel: 'projects' };
/** A change that is never a resize, so each one is a revision of its own. */
const toggle = (i: number): LayoutOp => (i % 2 === 0 ? park : show);

const at = (r: Rig, ...parts: string[]): string => path.join(r.dir, ...parts);
const names = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder).sort() : []);
const json = (file: string): Record<string, unknown> =>
  JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
const auditText = (r: Rig): string => {
  const file = path.join(r.ws.dir, 'audit', 'changes.md');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};

function putLayout(r: Rig, doc: LayoutDocument, name = doc.id): string {
  mkdirSync(at(r, 'layouts'), { recursive: true });
  const file = at(r, 'layouts', `${name}.json`);
  writeFileSync(file, formatLayout(doc));
  return file;
}

function putText(r: Rig, relative: string, text: string): string {
  const file = at(r, ...relative.split('/'));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

/** One `resize` on the current layout, the way the browser sends it. */
async function step(store: CustomizeStore, ...ops: LayoutOp[]): Promise<void> {
  const result = await store.applyOps({ baseHash: store.snapshot().hash, ops });
  expect(result.applied).toBe(true);
}

async function rejection(promise: Promise<unknown>): Promise<CustomizeError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(CustomizeError);
  return error as CustomizeError;
}

const widthOf = (store: CustomizeStore): unknown => {
  const { root } = store.snapshot().doc;
  return root.type === 'split' ? root.children[0]?.size : undefined;
};

describe('LAY-L2a: the first run', () => {
  it('serves the built-in default at seq 0 without writing anything', async () => {
    const r = rig();
    const before = snapshotTree(r.ws.dir);
    const store = r.open();
    await store.load();
    expect(store.snapshot()).toMatchObject({
      layout: 'default',
      seq: 0,
      source: 'builtin',
      canUndo: false,
      status: { state: 'ok', code: null },
    });
    expect(store.snapshot().hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(store.layouts()).toMatchObject([{ id: 'default', builtin: true, file: false, active: true, state: 'ok' }]);
    await expect(store.history()).resolves.toEqual([]);
    expect(snapshotTree(r.ws.dir)).toBe(before);
  });
});

describe("LAY-L2a: applying the person's own operations", () => {
  it('writes the revision, the working copy, the pointer and one audit line', async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    const result = await store.applyOps({ baseHash: store.snapshot().hash.slice(0, 19), ops: [resize(400)] });
    expect(result).toMatchObject({ applied: true, snapshot: { layout: 'default', seq: 1, source: 'revision' } });
    const { hash } = result.snapshot;
    expect(names(at(r, 'history'))).toEqual([`000001-${hash.slice(7, 15)}.json`]);
    expect(json(at(r, 'active.json'))).toEqual({
      schema: 'caw.active/1',
      layout: 'default',
      hash,
      seq: 1,
      appliedAt: '2026-01-01T00:00:00.000Z',
      by: 'ui',
    });
    expect(json(at(r, 'history', `000001-${hash.slice(7, 15)}.json`))).toMatchObject({
      schema: 'caw.revision/1',
      seq: 1,
      layout: 'default',
      kind: 'ops',
      by: 'ui',
      hash,
    });
    expect(readFileSync(at(r, 'layouts', 'default.json'), 'utf8')).toBe(formatLayout(result.snapshot.doc));
    expect(auditText(r)).toContain('## 2026-01-01T00:00:00Z | customize.apply\n');
    expect(auditText(r)).toContain('- Summary: Applied layout default as revision 1 (1 ops) by ui\n');
    expect(auditText(r)).toContain('- Files changed: customize/layouts/default.json, customize/active.json\n');
    expect(store.layouts()).toMatchObject([{ id: 'default', builtin: true, file: true, active: true }]);

    const second = r.open();
    await second.load();
    expect(second.snapshot()).toEqual(store.snapshot());
  });

  it('writes nothing for a change that changes nothing', async () => {
    const r = rig();
    const store = r.open();
    const before = snapshotTree(r.ws.dir);
    await store.load();
    const same = await store.applyOps({ baseHash: store.snapshot().hash, ops: [] });
    expect(same).toMatchObject({ applied: false, unchanged: true });
    expect(snapshotTree(r.ws.dir)).toBe(before);
  });

  it('LAY-L2a: a stale base, a refused op and a semantic error leave every byte as it was (I3)', async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    await step(store, resize(400));
    const before = snapshotTree(r.ws.dir);
    const hash = store.snapshot().hash;

    const stale = await rejection(store.applyOps({ baseHash: `sha256:${'0'.repeat(64)}`, ops: [resize(500)] }));
    expect(stale.code).toBe('layout_stale');

    const missing = await rejection(store.applyOps({ baseHash: hash, ops: [{ op: 'hide', panel: 'nobody' }] }));
    expect(missing.code).toBe('layout_invalid');
    expect(missing.findings?.map((f) => f.code)).toContain('op_target_missing');

    const twice = await rejection(
      store.applyOps({
        baseHash: hash,
        ops: [{ op: 'add', use: 'caw.terminal', id: 'second', beside: 'terminal', side: 'right' }],
      }),
    );
    expect(twice.code).toBe('layout_invalid');
    expect(twice.findings?.map((f) => f.code)).toContain('terminal_bind_duplicate');

    const flood = await rejection(
      store.applyOps({ baseHash: hash, ops: Array.from({ length: 65 }, () => resize(400)) }),
    );
    expect(flood.code).toBe('layout_invalid');

    expect(snapshotTree(r.ws.dir)).toBe(before);
    expect(store.snapshot().hash).toBe(hash);
  });
});

describe('LAY-L2a: what a switch refuses leaves every byte as it was (I3)', () => {
  const broken: [string, (r: Rig) => void, string, string | null][] = [
    ['syntax', (r) => void putText(r, 'layouts/bad.json', '{"schema":'), 'layout_invalid', 'layout_syntax'],
    ['schema', (r) => void putText(r, 'layouts/bad.json', '{"schema":"caw.layout/1"}'), 'layout_invalid', null],
    [
      'semantic',
      (r) => {
        const doc = layout('bad');
        doc.panels['projects'] = { use: 'caw.unknown', config: {} };
        putLayout(r, doc);
      },
      'layout_invalid',
      'panel_type_unknown',
    ],
    ['another id', (r) => void putLayout(r, layout('other'), 'bad'), 'layout_invalid', 'id_mismatch'],
    [
      'oversize',
      (r) => void putText(r, 'layouts/bad.json', ' '.repeat(LAYOUT_MAX_BYTES + 1)),
      'layout_invalid',
      'layout_too_large',
    ],
    [
      'hard link',
      (r) => {
        const outside = putText(r, 'outside.txt', formatLayout(layout('bad')));
        mkdirSync(at(r, 'layouts'), { recursive: true });
        linkSync(outside, at(r, 'layouts', 'bad.json'));
      },
      'layout_invalid',
      null,
    ],
    [
      'junction folder',
      (r) => {
        mkdirSync(at(r, 'elsewhere'), { recursive: true });
        writeFileSync(at(r, 'elsewhere', 'bad.json'), formatLayout(layout('bad')));
        makeJunction(at(r, 'layouts'), at(r, 'elsewhere'));
      },
      'state_unwritable',
      null,
    ],
  ];

  it.each(broken)('LAY-L2a: %s', async (_name, arrange, code, finding) => {
    const r = rig();
    arrange(r);
    const store = r.open();
    await store.load();
    const before = snapshotTree(r.ws.dir);
    const error = await rejection(store.switchTo('bad'));
    expect(error.code).toBe(code);
    if (finding !== null) expect(error.findings?.map((f) => f.code)).toContain(finding);
    expect(snapshotTree(r.ws.dir)).toBe(before);
  });

  it('says layout_not_found for a name that no file and no built-in has, and never joins a path from it', async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    for (const id of ['missing', '../active', 'CON', 'con', 'Default', 'a/b', '']) {
      expect((await rejection(store.switchTo(id))).code).toBe('layout_not_found');
    }
  });
});

describe('LAY-L2a: switch', () => {
  it('commits the working copy as a new revision and leaves the file as the person wrote it', async () => {
    const r = rig();
    const file = putText(r, 'layouts/dev.json', `${JSON.stringify(layout('dev'))}\n`);
    const store = r.open();
    await store.load();
    const text = readFileSync(file, 'utf8');
    const result = await store.switchTo('dev');
    expect(result.snapshot).toMatchObject({ layout: 'dev', seq: 1, canUndo: true });
    expect(readFileSync(file, 'utf8')).toBe(text);
    expect(auditText(r)).toContain('| customize.switch\n');
    expect(auditText(r)).toContain('Switched to layout dev as revision 1 by ui');

    const back = await store.switchTo('default');
    expect(back.snapshot).toMatchObject({ layout: 'default', seq: 2 });
    expect(existsSync(at(r, 'layouts', 'default.json'))).toBe(false);
  });

  it('treats the active layout as unchanged even when its file was edited: an edit needs Apply', async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    await step(store, resize(400));
    putLayout(r, layout('default'));
    const before = snapshotTree(r.ws.dir);
    await expect(store.switchTo('default')).resolves.toMatchObject({ applied: false, unchanged: true });
    expect(snapshotTree(r.ws.dir)).toBe(before);
    expect(widthOf(store)).toEqual({ px: 400 });
  });

  it('refuses a switch on a stale base', async () => {
    const r = rig();
    putLayout(r, layout('dev'));
    const store = r.open();
    await store.load();
    const error = await rejection(store.switchTo('dev', { baseHash: `sha256:${'f'.repeat(64)}` }));
    expect(error.code).toBe('layout_stale');
  });

  it('keeps a copy of an edited or unreadable working copy before it is written over', async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    await step(store, resize(400));
    const file = at(r, 'layouts', 'default.json');
    writeFileSync(file, 'half an edit {');
    await step(store, resize(420));
    const kept = names(at(r, 'trash'));
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(/^default-[0-9a-f]+\.json$/);
    expect(readFileSync(at(r, 'trash', kept[0] ?? ''), 'utf8')).toBe('half an edit {');
    expect(readFileSync(file, 'utf8')).toBe(formatLayout(store.snapshot().doc));
    await step(store, resize(440));
    expect(names(at(r, 'trash'))).toHaveLength(1);
  });
});

describe('LAY-L2a: undo is a new revision', () => {
  it('undoes the last change, and an undo of the undo brings it back', async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    await step(store, resize(400));
    await step(store, park);
    const parked = store.snapshot().hash;
    const first = await store.undo();
    expect(first.snapshot.seq).toBe(3);
    expect(widthOf(store)).toEqual({ px: 400 });
    await store.undo();
    expect(store.snapshot()).toMatchObject({ seq: 4, hash: parked });
    expect((await store.history()).map((entry) => [entry.seq, entry.kind])).toEqual([
      [4, 'undo'],
      [3, 'undo'],
      [2, 'ops'],
      [1, 'ops'],
    ]);
    expect(auditText(r)).toContain('| customize.undo\n');
    expect(auditText(r)).toContain('Undid to revision 1 of layout default as revision 3 by ui');
    expect(readFileSync(at(r, 'layouts', 'default.json'), 'utf8')).toBe(formatLayout(store.snapshot().doc));
  });

  it('goes back to the chosen revision, and to the built-in from the first one', async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    const builtin = store.snapshot().hash;
    await expect(store.undo()).resolves.toMatchObject({ applied: false, unchanged: true });
    await step(store, resize(400));
    await step(store, resize(500), park);
    await store.undo({ to: 1 });
    expect(widthOf(store)).toEqual({ px: 400 });
    expect((await rejection(store.undo({ to: 99 }))).code).toBe('layout_not_found');
    expect((await rejection(store.undo({ to: 0 }))).code).toBe('layout_not_found');

    const fresh = rig();
    const other = fresh.open();
    await other.load();
    await step(other, resize(400));
    const back = await other.undo();
    expect(back.snapshot).toMatchObject({ layout: 'default', seq: 2, hash: builtin });
  });

  it('undoes a switch', async () => {
    const r = rig();
    putLayout(r, layout('dev'));
    putLayout(r, layout('ops'));
    const store = r.open();
    await store.load();
    await store.switchTo('dev');
    await store.switchTo('ops');
    const result = await store.undo();
    expect(result.snapshot).toMatchObject({ layout: 'dev', seq: 3 });
  });
});

describe('LAY-L2a: reset', () => {
  it('moves the shadow of a built-in to trash and serves the built-in again', async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    const builtin = store.snapshot().hash;
    await step(store, resize(400));
    const shadow = readFileSync(at(r, 'layouts', 'default.json'), 'utf8');
    const result = await store.reset('default');
    expect(result).toMatchObject({ applied: true, snapshot: { layout: 'default', seq: 2, hash: builtin } });
    expect(existsSync(at(r, 'layouts', 'default.json'))).toBe(false);
    const kept = names(at(r, 'trash'));
    expect(kept).toHaveLength(1);
    expect(readFileSync(at(r, 'trash', kept[0] ?? ''), 'utf8')).toBe(shadow);
    expect((await store.history())[0]).toMatchObject({ kind: 'reset' });
    expect(auditText(r)).toContain('| customize.reset\n');
    expect(auditText(r)).toContain(
      '- Summary: Reset layout default as revision 2 by ui\n- Reason: not given\n' +
        '- Files changed: customize/layouts/default.json, customize/active.json\n',
    );
    await expect(store.reset('default')).resolves.toMatchObject({ applied: false, unchanged: true });
  });

  it('only moves the shadow of a built-in that is not active', async () => {
    const r = rig();
    putLayout(r, layout('dev'));
    const store = r.open();
    await store.load();
    await store.switchTo('dev');
    putLayout(r, layout('default'));
    const result = await store.reset('default');
    expect(result).toMatchObject({ applied: true, snapshot: { layout: 'dev', seq: 1 } });
    expect(existsSync(at(r, 'layouts', 'default.json'))).toBe(false);
    expect(names(at(r, 'trash'))).toHaveLength(1);
    expect(auditText(r)).toContain('Reset layout default');
  });

  it('knows built-in ids only', async () => {
    const r = rig();
    putLayout(r, layout('dev'));
    const store = r.open();
    await store.load();
    expect((await rejection(store.reset('dev'))).code).toBe('layout_not_found');
    expect(existsSync(at(r, 'layouts', 'dev.json'))).toBe(true);
  });

  it(`keeps at most ${String(TRASH_KEEP)} files in trash, the newest ones`, async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    const kept: string[] = [];
    for (let i = 0; i < TRASH_KEEP + 3; i += 1) {
      r.clock.advance(1);
      putLayout(r, layout('default', { title: `Shadow ${String(i)}` }));
      await store.reset('default');
      kept.push(`Shadow ${String(i)}`);
    }
    const titles = names(at(r, 'trash')).map((name) => json(at(r, 'trash', name))['title']);
    expect(titles).toEqual(kept.slice(-TRASH_KEEP));
  });
});

// A panel type that takes any config (`checkConfig` is optional in the port), so a document can hold many values.
const FREE_PANEL: PanelTypeFacts = {
  id: 'test.free',
  available: true,
  single: false,
  sessionClass: false,
  sessionEntry: false,
  minWidthPx: null,
  permissions: [],
  bindingOf: () => null,
  defaultConfig: () => ({}),
};
const freeCatalogue = createStaticCatalogue([...BOOTSTRAP_PANEL_FACTS, FREE_PANEL]);

/** `levels` arrays, one inside the other: under a key of the document the innermost one is at depth `levels + 1`. */
const nested = (levels: number): JsonValue => (levels === 1 ? [] : [nested(levels - 1)]);

const valuesOf = (value: unknown): number =>
  typeof value === 'object' && value !== null
    ? Object.values(value).reduce<number>((sum, inner) => sum + valuesOf(inner), 1)
    : 1;

/** A valid document of exactly `values` JSON values: two parked panels share them, each within its config size. */
function sized(id: string, values: number): LayoutDocument {
  const doc = layout(id);
  const rows = (length: number): JsonValue => Array.from({ length }, () => 0);
  doc.panels['first'] = { use: FREE_PANEL.id, config: { rows: [] } };
  doc.panels['second'] = { use: FREE_PANEL.id, config: { rows: [] } };
  const missing = values - valuesOf(doc);
  doc.panels['first'] = { use: FREE_PANEL.id, config: { rows: rows(Math.floor(missing / 2)) } };
  doc.panels['second'] = { use: FREE_PANEL.id, config: { rows: rows(Math.ceil(missing / 2)) } };
  expect(valuesOf(doc)).toBe(values);
  return doc;
}

describe('LAY-L2a: a document at a JSON limit reads back after the commit', () => {
  const edges: [string, () => LayoutDocument][] = [
    ['the deepest document', () => ({ ...layout('edge'), 'x-note': nested(JSON_MAX_DEPTH - 1) })],
    ['the largest number of values', () => sized('edge', JSON_MAX_NODES)],
  ];

  it.each(edges)('LAY-L2a: %s', async (_name, make) => {
    const r = rig();
    putLayout(r, make());
    const store = r.open({ catalogue: () => freeCatalogue });
    await store.load();
    const result = await store.switchTo('edge');
    expect(result).toMatchObject({ applied: true, snapshot: { seq: 1, source: 'revision' } });

    const second = r.open({ catalogue: () => freeCatalogue });
    await second.load();
    expect(second.snapshot()).toMatchObject({
      layout: 'edge',
      hash: result.snapshot.hash,
      seq: 1,
      source: 'revision',
      status: { state: 'ok', code: null },
    });
    await expect(second.history()).resolves.toMatchObject([{ seq: 1, hash: result.snapshot.hash }]);
  });

  const over: [string, () => string][] = [
    ['one level too deep', () => formatLayout({ ...layout('edge'), 'x-note': nested(JSON_MAX_DEPTH) })],
    ['one value too many', () => formatLayout(sized('edge', JSON_MAX_NODES + 1))],
    [
      // the schema adds `narrow`: the file is at the limit and the document that would be committed is not
      'too many values once the defaults are in place',
      () => JSON.stringify({ ...sized('edge', JSON_MAX_NODES + 1), narrow: undefined }),
    ],
  ];

  it.each(over)('LAY-L2a: refuses %s and writes nothing', async (_name, text) => {
    const r = rig();
    putText(r, 'layouts/edge.json', text());
    const store = r.open({ catalogue: () => freeCatalogue });
    await store.load();
    const before = snapshotTree(r.ws.dir);
    const error = await rejection(store.switchTo('edge'));
    expect(error.code).toBe('layout_invalid');
    expect(error.findings?.map((f) => f.code)).toContain('json_too_deep');
    expect(snapshotTree(r.ws.dir)).toBe(before);
  });
});

describe('LAY-L2a: history', () => {
  it(`is pruned to ${String(HISTORY_KEEP)} revisions and keeps the active one`, async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    for (let i = 0; i < HISTORY_KEEP + 5; i += 1) await step(store, toggle(i));
    const files = names(at(r, 'history'));
    expect(files).toHaveLength(HISTORY_KEEP);
    expect(files[0]?.startsWith('000006-')).toBe(true);
    expect(files.at(-1)?.startsWith(`0000${String(HISTORY_KEEP + 5)}-`)).toBe(true);
    expect(await store.history()).toHaveLength(HISTORY_KEEP);
  });

  it('LAY-L2a: a drag sequence of resizes is one revision, and undo returns to before the drag', async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    await step(store, park);
    await step(store, show);
    const beforeDrag = store.snapshot();
    for (const px of [400, 410, 420]) {
      r.clock.advance(RESIZE_COALESCE_MS);
      await step(store, resize(px));
    }
    expect(store.snapshot().seq).toBe(5);
    expect((await store.history()).map((entry) => entry.seq)).toEqual([5, 2, 1]);
    await store.undo();
    expect(store.snapshot().hash).toBe(beforeDrag.hash);
  });

  it('starts a new revision after the window, after another kind of change and after another writer', async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    await step(store, resize(400));
    r.clock.advance(RESIZE_COALESCE_MS + 1);
    await step(store, resize(410));
    await step(store, park);
    await step(store, show);
    await step(store, resize(420));
    expect((await store.history()).map((entry) => entry.seq)).toEqual([5, 4, 3, 2, 1]);

    const other = r.open();
    await other.load();
    await step(other, resize(425));
    await store.load();
    await step(store, resize(430));
    expect((await store.history()).map((entry) => entry.seq)).toEqual([7, 6, 5, 4, 3, 2, 1]);
  });

  it('undoes past a drag that ended where it began', async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    const builtin = store.snapshot().hash;
    await step(store, { op: 'set', panel: 'terminal', title: 'Shell' });
    const start = store.snapshot();
    await step(store, resize(400));
    await step(store, resize(320));
    expect(store.snapshot().hash).toBe(start.hash);
    await store.undo();
    expect(store.snapshot().hash).toBe(builtin);
  });

  it('LAY-L2a: a drag from the first run undoes to the built-in', async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    const builtin = store.snapshot().hash;
    await step(store, resize(400));
    await step(store, resize(410));
    expect((await store.history()).map((entry) => entry.seq)).toEqual([2]);
    expect(store.snapshot().canUndo).toBe(true);
    await store.undo();
    expect(store.snapshot().hash).toBe(builtin);
  });
});

describe('LAY-L2a: a file the store cannot use', () => {
  it('copies a corrupt pointer to .bad once, before it is written over', async () => {
    const r = rig();
    const first = r.open();
    await first.load();
    await step(first, resize(400));
    writeFileSync(at(r, 'active.json'), 'not json');

    const store = r.open();
    await store.load();
    expect(store.snapshot()).toMatchObject({
      source: 'fallback',
      seq: 1,
      status: { state: 'degraded', code: 'active_unreadable' },
    });
    expect(widthOf(store)).toEqual({ px: 400 });
    expect(existsSync(at(r, 'active.json.bad'))).toBe(false);
    await step(store, park);
    expect(readFileSync(at(r, 'active.json.bad'), 'utf8')).toBe('not json');
    expect(store.snapshot()).toMatchObject({ seq: 2, source: 'revision', status: { state: 'ok', code: null } });

    writeFileSync(at(r, 'active.json'), 'broken again');
    const again = r.open();
    await again.load();
    await step(again, show);
    expect(readFileSync(at(r, 'active.json.bad'), 'utf8')).toBe('not json');
  });

  it('falls back to the previous valid revision on a cold start, then to the built-in', async () => {
    const r = rig();
    const first = r.open();
    await first.load();
    await step(first, resize(400));
    await step(first, park);
    const [older, newest] = names(at(r, 'history'));
    writeFileSync(at(r, 'history', newest ?? ''), '{}');

    const store = r.open();
    await store.load();
    expect(store.snapshot()).toMatchObject({ seq: 1, source: 'fallback', status: { code: 'active_unreadable' } });
    expect(widthOf(store)).toEqual({ px: 400 });

    writeFileSync(at(r, 'history', older ?? ''), '{}');
    const none = r.open();
    await none.load();
    expect(none.snapshot()).toMatchObject({ seq: 0, source: 'fallback', layout: 'default' });
    await step(none, park);
    expect(none.snapshot()).toMatchObject({ seq: 3, source: 'revision' });
  });

  it('does not serve a revision whose document does not match its hash', async () => {
    const r = rig();
    const first = r.open();
    await first.load();
    await step(first, resize(400));
    const [only] = names(at(r, 'history'));
    const file = at(r, 'history', only ?? '');
    writeFileSync(file, readFileSync(file, 'utf8').replace('400', '900'));
    const store = r.open();
    await store.load();
    expect(store.snapshot()).toMatchObject({ seq: 0, source: 'fallback', status: { code: 'active_unreadable' } });
  });

  it('keeps the last good snapshot while it runs', async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    await step(store, resize(400));
    const good = store.snapshot();
    writeFileSync(at(r, 'active.json'), '[');
    await store.load();
    expect(store.snapshot()).toEqual({ ...good, status: { state: 'degraded', code: 'active_unreadable' } });
  });

  it('refuses every change while the pointer is a hard link, and writes nothing', async () => {
    const r = rig();
    const outside = putText(r, 'outside.txt', 'not a pointer of this store');
    linkSync(outside, at(r, 'active.json'));
    const store = r.open();
    await store.load();
    expect(store.snapshot()).toMatchObject({ source: 'fallback', status: { code: 'active_unreadable' } });
    const before = snapshotTree(r.ws.dir);
    const error = await rejection(store.applyOps({ baseHash: store.snapshot().hash, ops: [resize(400)] }));
    expect(error.code).toBe('state_unwritable');
    expect(snapshotTree(r.ws.dir)).toBe(before);
  });

  it('keeps the other revisions when the pointer was removed by hand', async () => {
    const r = rig();
    const first = r.open();
    await first.load();
    for (let i = 0; i < 4; i += 1) await step(first, toggle(i));
    rmSync(at(r, 'active.json'));
    const store = r.open();
    await store.load();
    expect(store.snapshot()).toMatchObject({ seq: 0, source: 'builtin' });
    await step(store, resize(500));
    expect(names(at(r, 'history')).map((name) => name.slice(0, 6))).toEqual(['000001', '000002', '000003', '000004']);
  });

  it('never writes over a pointer of a newer version and refuses every change', async () => {
    const r = rig();
    putLayout(r, layout('dev'));
    putText(r, 'active.json', '{"schema":"caw.active/2","shape":"unknown"}');
    const store = r.open();
    await store.load();
    expect(store.snapshot()).toMatchObject({ source: 'fallback', status: { state: 'degraded', code: 'schema_newer' } });
    const before = snapshotTree(r.ws.dir);
    for (const change of [
      () => store.applyOps({ baseHash: store.snapshot().hash, ops: [resize(400)] }),
      () => store.switchTo('dev'),
      () => store.reset('default'),
    ]) {
      expect((await rejection(change())).code).toBe('schema_newer');
    }
    expect(snapshotTree(r.ws.dir)).toBe(before);
  });

  it('never writes over a layout of a newer version', async () => {
    const r = rig();
    const newer = '{"schema":"caw.layout/2","id":"dev"}';
    putText(r, 'layouts/dev.json', newer);
    const store = r.open();
    await store.load();
    expect(store.layouts().find((entry) => entry.id === 'dev')).toMatchObject({ state: 'newer' });
    expect((await rejection(store.switchTo('dev'))).code).toBe('schema_newer');
    await step(store, resize(400));
    putText(r, 'layouts/default.json', '{"schema":"caw.layout/2","id":"default"}');
    const before = snapshotTree(r.ws.dir);
    const error = await rejection(store.applyOps({ baseHash: store.snapshot().hash, ops: [resize(410)] }));
    expect(error.code).toBe('schema_newer');
    expect(snapshotTree(r.ws.dir)).toBe(before);
    expect(readFileSync(at(r, 'layouts', 'dev.json'), 'utf8')).toBe(newer);
  });
});

describe('LAY-L2a: the list of layouts', () => {
  it('lists the built-ins and the files with their state, at most 24 files', async () => {
    const r = rig();
    putLayout(r, layout('dev'));
    putText(r, 'layouts/broken.json', 'no');
    putText(r, 'layouts/notes.txt', 'ignored');
    putText(r, 'layouts/UPPER.json', 'ignored');
    const store = r.open();
    await store.load();
    expect(store.layouts().map((entry) => [entry.id, entry.state, entry.builtin, entry.file])).toEqual([
      ['broken', 'invalid', false, true],
      ['default', 'ok', true, false],
      ['dev', 'ok', false, true],
    ]);
    for (let i = 0; i < 30; i += 1) putLayout(r, layout(`l${String(i).padStart(2, '0')}`));
    await store.load();
    expect(store.layouts().filter((entry) => entry.file)).toHaveLength(24);
  });
});

describe('LAY-L2a: the audit trail carries no text of a document', () => {
  it('writes ids, numbers and fixed words only', async () => {
    const r = rig();
    putLayout(r, layout('dev', { title: CANARY, description: CANARY, 'x-request': CANARY }));
    const store = r.open();
    await store.load();
    await store.switchTo('dev');
    await step(store, park);
    await store.undo();
    await store.switchTo('default');
    expect(auditText(r)).toContain('customize.switch');
    expect(auditText(r)).not.toContain('CANARY');
  });
});

describe('LAY-L2a: two writers', () => {
  it('exactly one of two stores wins the same base through the real mutex', async () => {
    const r = rig();
    const a = r.open();
    const b = r.open();
    await a.load();
    await b.load();
    const base = a.snapshot().hash;
    const outcomes = await Promise.allSettled([
      a.applyOps({ baseHash: base, ops: [resize(400)] }),
      b.applyOps({ baseHash: base, ops: [resize(500)] }),
    ]);
    const won = outcomes.filter((o) => o.status === 'fulfilled');
    const lost = outcomes.filter((o) => o.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0]?.reason as CustomizeError).code).toBe('layout_stale');
    expect(names(at(r, 'history'))).toHaveLength(1);
    expect(auditText(r).match(/customize\.apply/g)).toHaveLength(1);
  });

  it('says layout_busy when another command holds the instance mutex for too long', async () => {
    const r = rig();
    const store = r.open({ mutexTimeoutMs: 50 });
    await store.load();
    const held = Promise.withResolvers<undefined>();
    const taken = Promise.withResolvers<undefined>();
    const holder = withTaskMutex(r.ws, async () => {
      taken.resolve(undefined);
      await held.promise;
    });
    await taken.promise;
    const error = await rejection(store.applyOps({ baseHash: store.snapshot().hash, ops: [resize(400)] }));
    expect(error.code).toBe('layout_busy');
    held.resolve(undefined);
    await holder;
    await step(store, resize(400));
  });
});

/** A file system that dies at one write: every later write fails too, as for a process that is gone. */
function dying(dies: (op: 'write' | 'remove', file: string) => 'before' | 'after' | null): CustomizeFs {
  const real = createNodeCustomizeFs();
  let dead = false;
  const guard = async (op: 'write' | 'remove', file: string, run: () => Promise<void>): Promise<void> => {
    if (dead) throw new Error('the process is gone');
    const when = dies(op, file);
    if (when === 'after') await run();
    if (when !== null) {
      dead = true;
      throw new Error('the process is gone');
    }
    await run();
  };
  return {
    ...real,
    writeAtomic: (file, data) => guard('write', file, () => real.writeAtomic(file, data)),
    remove: (file) => guard('remove', file, () => real.remove(file)),
  };
}

const inFolder = (file: string, name: string): boolean => path.basename(path.dirname(file)) === name;

describe('LAY-L2a: the crash table', () => {
  /** A store with one committed revision. */
  async function committed(): Promise<{ r: Rig; base: string }> {
    const r = rig();
    const store = r.open();
    await store.load();
    await step(store, resize(400));
    return { r, base: store.snapshot().hash };
  }

  async function reopened(r: Rig): Promise<CustomizeStore> {
    const store = r.open();
    await store.load();
    expect(store.snapshot().status).toEqual({ state: 'ok', code: null });
    return store;
  }

  async function crashOn(r: Rig, base: string, fs: CustomizeFs): Promise<void> {
    const store = r.open({ fs });
    await store.load();
    await store.applyOps({ baseHash: base, ops: [park] }).catch(() => undefined);
  }

  it('after the revision file: the extra revision is ignored and its number is used again', async () => {
    const { r, base } = await committed();
    await crashOn(
      r,
      base,
      dying((op, file) => (op === 'write' && inFolder(file, 'history') ? 'after' : null)),
    );
    expect(names(at(r, 'history'))).toHaveLength(2);
    const store = await reopened(r);
    expect(store.snapshot()).toMatchObject({ seq: 1, hash: base });
    expect((await store.history()).map((entry) => entry.seq)).toEqual([1]);
    await step(store, resize(500));
    expect(names(at(r, 'history')).map((name) => name.slice(0, 6))).toEqual(['000001', '000002']);
  });

  it('after the working copy: the old revision is served and the file holds the new text', async () => {
    const { r, base } = await committed();
    await crashOn(
      r,
      base,
      dying((op, file) => (op === 'write' && inFolder(file, 'layouts') ? 'after' : null)),
    );
    const store = await reopened(r);
    expect(store.snapshot()).toMatchObject({ seq: 1, hash: base });
    expect(readFileSync(at(r, 'layouts', 'default.json'), 'utf8')).not.toBe(formatLayout(store.snapshot().doc));
    await step(store, resize(500));
    expect(store.snapshot().seq).toBe(2);
    expect(names(at(r, 'trash'))).toHaveLength(1);
  });

  it('before the rename of the pointer completes: the old pointer is intact and the temp file is removed', async () => {
    const { r, base } = await committed();
    const temporary = at(r, 'active.json.4242.0123abcd.tmp');
    await crashOn(
      r,
      base,
      dying((op, file) => {
        if (op !== 'write' || path.basename(file) !== 'active.json') return null;
        writeFileSync(temporary, 'half a pointer');
        return 'before';
      }),
    );
    const store = await reopened(r);
    expect(store.snapshot()).toMatchObject({ seq: 1, hash: base });
    await step(store, resize(500));
    expect(existsSync(temporary)).toBe(false);
  });

  it('after the commit: the change is applied, and pruning repeats at the next apply', async () => {
    const r = rig();
    const store = r.open();
    await store.load();
    for (let i = 0; i < HISTORY_KEEP; i += 1) await step(store, toggle(i));
    const crashing = r.open({ fs: dying((op) => (op === 'remove' ? 'before' : null)) });
    await crashing.load();
    await step(crashing, resize(900));
    expect(names(at(r, 'history'))).toHaveLength(HISTORY_KEEP + 1);
    const next = await reopened(r);
    expect(next.snapshot().seq).toBe(HISTORY_KEEP + 1);
    await step(next, resize(910));
    expect(names(at(r, 'history'))).toHaveLength(HISTORY_KEEP);
  });

  it('applies a change while an old file that should be removed cannot be', async () => {
    const r = rig();
    const locked = createNodeCustomizeFs();
    const store = r.open({
      fs: { remove: () => Promise.reject(Object.assign(new Error('held open'), { syscall: 'unlink' })) },
    });
    await store.load();
    putText(r, 'active.json.4242.0123abcd.tmp', 'left by a crash');
    for (let i = 0; i < TRASH_KEEP; i += 1) {
      await locked.keepCopy(at(r, 'trash', `default-${String(i).padStart(20, '0')}.json`), Buffer.from('old'));
    }
    putText(r, 'layouts/default.json', 'half an edit {');
    await step(store, resize(400));
    expect(names(at(r, 'trash'))).toHaveLength(TRASH_KEEP + 1);
    expect(store.snapshot()).toMatchObject({ seq: 1, status: { state: 'ok', code: null } });
  });

  it('says state_unwritable when the revision cannot be written, and keeps the old state', async () => {
    const { r, base } = await committed();
    const store = r.open({ fs: dying((_op, file) => (inFolder(file, 'history') ? 'before' : null)) });
    await store.load();
    const before = snapshotTree(r.ws.dir);
    const error = await rejection(store.applyOps({ baseHash: base, ops: [park] }));
    expect(error.code).toBe('state_unwritable');
    expect(snapshotTree(r.ws.dir)).toBe(before);
  });

  it('keeps a committed change when the audit line cannot be written, and reports the code', async () => {
    const r = rig();
    const codes: string[] = [];
    const store = r.open({ errors: { push: (entry) => void codes.push(entry.code) } });
    await store.load();
    writeFileSync(path.join(r.ws.dir, 'audit'), 'a file where the folder must be');
    await step(store, resize(400));
    expect(codes).toEqual(['layout_audit_failed']);
    rmSync(path.join(r.ws.dir, 'audit'));
  });
});
