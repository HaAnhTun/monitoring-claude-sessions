// The security probes of the data panels against the customization store (CAW-141): a proposer that names what a panel may not
// read, and a process of the same user that widens a panel in the files. Real files, a real running store. Each `AUD-nn` is a
// row of docs/design/data-panels-security-audit.md. Every layout, request and name here is invented test data.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { FakeClock, FIXTURE_EPOCH_MS, snapshotTree, useTempDirs } from '@mcs/testkit';
import {
  BUILTIN_PANELS,
  CHANGES_MAX,
  DEFAULT_LAYOUT,
  MAX_PANELS,
  PENDING_CHANGES_MAX,
  catalogueFromDefinitions,
  diffLayouts,
  formatLayout,
  normalizeLayout,
  type LayoutDocument,
  type LayoutOp,
  type PanelInstance,
  type Proposal,
} from '@mcs/shared/layout';
import { afterEach, describe, expect, it } from 'vitest';

import { resolveWorkspace } from '../workspace/paths.ts';
import { CustomizeError, layoutHashOf, openCustomizeStore, type CustomizeStore } from './index.ts';

const temp = useTempDirs();
const catalogue = catalogueFromDefinitions(BUILTIN_PANELS);
const running: CustomizeStore[] = [];

afterEach(async () => {
  for (const store of running.splice(0)) await store.stop(0);
});

/** A running store over a temp folder, as the server has it; a test drives its look at the files with `tickNow`. */
async function rig() {
  const base = temp('data-audit').path;
  const root = path.join(base, 'instances');
  mkdirSync(path.join(root, 'user'), { recursive: true });
  const ws = resolveWorkspace(root, 'user');
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  const store = openCustomizeStore({ ws, clock, catalogue: () => catalogue, hint: false, pollMs: 3_600_000 });
  running.push(store);
  await store.start();
  const dir = path.join(ws.dir, 'customize');
  const put = (relative: string, text: string): void => {
    const file = path.join(dir, ...relative.split('/'));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const audit = (): string => {
    const file = path.join(ws.dir, 'audit', 'changes.md');
    return existsSync(file) ? readFileSync(file, 'utf8') : '';
  };
  return { ws, store, dir, put, audit };
}

type Config = Record<string, unknown>;

/** A data panel that reads only numbers: the one an attacker widens. */
const USAGE: Config = {
  source: 'usage',
  query: { groupBy: 'model' },
  view: { kind: 'table', columns: [{ field: 'key', render: 'text', title: 'Model' }] },
};
const EVENTS: Config = {
  source: 'events',
  view: { kind: 'list', primary: { field: 'summary', render: 'text' } },
};

const columns = (field: string, extra: Config = {}): Config => ({
  source: 'sessions',
  view: { kind: 'table', columns: [{ field, render: 'text', title: 'T', ...extra }] },
});
const queried = (query: Config, source = 'sessions'): Config => ({ ...columns('label'), source, query });

/** What no proposal may carry, with the finding it gets. */
const OFF_LIST: readonly (readonly [name: string, config: Config, code: string])[] = [
  ['a transcript route as source', { ...columns('label'), source: 'transcript' }, 'source_unknown'],
  ['a reader route as source', { ...columns('label'), source: 'getEvent' }, 'source_unknown'],
  ['a route path as source', { ...columns('label'), source: '/api/v3/search/transcripts' }, 'source_unknown'],
  ['the session key', queried({ session: 'f1f1f1f1-0000-4000-8000-00000000000a' }), 'query_key_not_allowed'],
  ['the project key', queried({ project: 'FIXTURE-project' }), 'query_key_not_allowed'],
  ['the workItem key', queried({ workItem: 1 }, 'usage'), 'query_key_not_allowed'],
  ['the agent key', queried({ agent: 'agentfixture0001' }, 'tools'), 'query_key_not_allowed'],
  ['the cursor key', queried({ cursor: 'FIXTURE' }), 'query_key_not_allowed'],
  ['the from key', queried({ from: '2026-01-01T00:00:00.000Z' }), 'query_key_not_allowed'],
  ['the to key', queried({ to: '2026-01-01T00:00:00.000Z' }), 'query_key_not_allowed'],
  ['groupBy session', queried({ groupBy: 'session' }, 'usage'), 'query_invalid'],
  ['groupBy project', queried({ groupBy: 'project' }, 'usage'), 'query_invalid'],
  ['an event search', queried({ q: 'password' }, 'events'), 'query_key_not_allowed'],
  ['an excluded field', columns('projectId'), 'field_excluded'],
  [
    'the free details of an event',
    { ...EVENTS, view: { kind: 'list', primary: { field: 'details', render: 'text' } } },
    'field_excluded',
  ],
  [
    'the transcript position of an event',
    { ...EVENTS, view: { kind: 'list', primary: { field: 'transcriptRef.offset', render: 'number' } } },
    'field_excluded',
  ],
  ['an unknown field', columns('systemPrompt'), 'field_unknown'],
  ['a member of every object', columns('constructor'), 'field_unknown'],
  ['a link to a URL', columns('label', { link: { session: 'label' } }), 'link_invalid'],
  ['a second top-level key', { ...columns('label'), route: 'getEvent' }, 'field_unknown'],
  ['a refresh under the floor', { ...columns('label'), refreshSeconds: 1 }, 'config_invalid'],
];

// written as code points: the characters themselves would be invisible in this file
const RLO = String.fromCodePoint(0x202e);
const ZERO_WIDTH = String.fromCodePoint(0x200b);

const hidden: readonly (readonly [string, (text: string) => Config])[] = [
  ['a column title', (text) => ({ ...columns('label'), view: columnsTitled(text) })],
  ['the empty text', (text) => ({ ...columns('label'), empty: text })],
  ['a search', (text) => queried({ q: text })],
  [
    'a tile label',
    (text) => ({ source: 'sessions', view: { kind: 'stats', tiles: [{ label: text, value: { agg: 'count' } }] } }),
  ],
  [
    'the value of a where',
    (text) => ({
      source: 'sessions',
      view: {
        kind: 'stats',
        tiles: [{ label: 'T', value: { agg: 'count' }, where: { field: 'label', equals: text } }],
      },
    }),
  ],
];
const columnsTitled = (title: string) => ({ kind: 'table', columns: [{ field: 'label', render: 'text', title }] });

/** The default layout with the data panels stacked in a tab group beside the terminal. */
function withData(panels: Readonly<Record<string, Config>>, id = 'default'): LayoutDocument {
  const doc = structuredClone(DEFAULT_LAYOUT);
  const ids = Object.keys(panels);
  for (const [panel, config] of Object.entries(panels)) {
    doc.panels[panel] = { use: 'caw.data', config: config as PanelInstance['config'] };
  }
  const [list] = doc.root.type === 'split' ? doc.root.children : [];
  const [first = 'data'] = ids;
  if (list !== undefined) {
    list.node = {
      type: 'split',
      dir: 'column',
      children: [
        { size: { weight: 1 }, node: list.node },
        {
          size: { weight: 1 },
          node: ids.length > 1 ? { type: 'tabs', active: first, items: ids } : { type: 'panel', id: first },
        },
      ],
    };
  }
  return { ...doc, id };
}

async function refusalOf(work: Promise<unknown>): Promise<{ code: string; findings: string[] }> {
  try {
    await work;
  } catch (error) {
    if (!(error instanceof CustomizeError)) throw error;
    return { code: error.code, findings: (error.findings ?? []).map((finding) => finding.code) };
  }
  return { code: 'no_error', findings: [] };
}

const added = (id: string, config: Config): LayoutOp => ({
  op: 'add',
  use: 'caw.data',
  id,
  side: 'bottom',
  config: config as PanelInstance['config'],
});

describe('AUD: what a proposer may not name', () => {
  it('AUD-50 refuses every off-allow-list source, key and field at propose and at apply, and writes nothing', async () => {
    const r = await rig();
    const { store } = r;
    const before = snapshotTree(r.ws.dir);
    for (const [name, config, code] of OFF_LIST) {
      for (const input of [{ doc: withData({ data: config }) }, { ops: [added('data', config)] }]) {
        const refused = await refusalOf(store.propose({ source: 'agent', ...input }));
        expect(refused.code, name).toBe('layout_invalid');
        expect(refused.findings, name).toContain(code);
      }
      const applied = await refusalOf(
        store.applyOps({ baseHash: store.snapshot().hash, ops: [added('data', config)] }),
      );
      expect(applied.code, name).toBe('layout_invalid');
    }
    expect(store.proposals({ status: 'all' })).toEqual([]);
    expect(snapshotTree(r.ws.dir)).toEqual(before);
  });

  it('AUD-51 refuses hidden characters in every string of a data config that a person or a filter reads', async () => {
    const { store } = await rig();
    for (const [name, config] of hidden) {
      for (const character of [RLO, ZERO_WIDTH, '\n']) {
        const doc = withData({ data: config(`ab${character}cd`) });
        const refused = await refusalOf(store.propose({ source: 'agent', doc }));
        expect(refused.code, `${name} ${String(character.codePointAt(0))}`).toBe('layout_invalid');
      }
      // markup is words: it is taken and drawn as text
      const markup = await store.propose({ source: 'agent', doc: withData({ data: config('<b>x</b>') }) });
      expect(markup.proposal?.status, name).toBe('pending');
    }
    const huge = withData({ data: { ...columns('label'), empty: 'x'.repeat(10_000) } });
    expect((await refusalOf(store.propose({ source: 'agent', doc: huge }))).findings).toContain('config_too_large');
  });
});

describe('AUD: files that widen a data panel', () => {
  /** A person applied the panel that reads numbers. */
  async function applied() {
    const r = await rig();
    await r.store.applyOps({ baseHash: r.store.snapshot().hash, ops: [added('figures', USAGE)] });
    const { hash, doc: document } = r.store.snapshot();
    const widened = (config: Config): LayoutDocument => {
      const doc = structuredClone(document);
      doc.panels['figures'] = { use: 'caw.data', config: config as PanelInstance['config'] };
      return doc;
    };
    return { ...r, hash, widened };
  }

  it('AUD-52 turns a hand edit into a disk proposal: an off-list one cannot be applied, a wider one says so', async () => {
    const { store, put, hash, widened } = await applied();

    for (const [name, config, code] of OFF_LIST) {
      put('layouts/default.json', formatLayout(widened(config)));
      await store.tickNow();
      const [proposal] = store.proposals();
      expect(proposal?.source, name).toBe('disk');
      expect(proposal?.candidateHash, name).toBeNull();
      expect(
        proposal?.findings.map((finding) => finding.code),
        name,
      ).toContain(code);
      expect(store.snapshot().hash, name).toBe(hash);
    }

    put('layouts/default.json', formatLayout(widened(EVENTS)));
    await store.tickNow();
    const [proposal] = store.proposals();
    expect(proposal).toMatchObject({ source: 'disk', status: 'pending' });
    // the line that says what the panel reads hangs on this change
    expect(proposal?.changes).toContainEqual({ kind: 'configured', panel: 'figures' });
    expect(store.snapshot().hash).toBe(hash);
    expect(store.snapshot().doc.panels['figures']?.config['source']).toBe('usage');
  });

  it('AUD-53 believes no claim of a proposal file that hides the widening of a data panel', async () => {
    const { store, dir, put, hash, widened } = await applied();
    const staged = await store.propose({ source: 'agent', ops: [{ op: 'hide', panel: 'projects' }] });
    const pid = staged.proposal?.id ?? '';
    const file = path.join(dir, 'proposals', `${pid}.json`);
    const doc = normalizeLayout(widened(EVENTS));
    const forged: Proposal = {
      ...(JSON.parse(readFileSync(file, 'utf8')) as Proposal),
      doc,
      candidateHash: layoutHashOf(doc),
      ops: null,
      changes: [],
      permissions: [],
    };
    put(`proposals/${pid}.json`, JSON.stringify(forged));
    await store.tickNow();

    expect(store.proposal(pid)?.changes).toContainEqual({ kind: 'configured', panel: 'figures' });
    expect(store.snapshot().hash).toBe(hash);
  });

  it('AUD-54 serves no widened panel that a rewritten pointer and revision name while it runs', async () => {
    const { store, put, audit, hash, widened } = await applied();
    const doc = normalizeLayout(widened(EVENTS));
    const foreign = layoutHashOf(doc);
    const at = new Date(FIXTURE_EPOCH_MS).toISOString();
    const revision = {
      schema: 'caw.revision/1',
      seq: 9,
      layout: 'default',
      hash: foreign,
      kind: 'ops',
      by: 'ui',
      at,
      doc,
    };
    put(`history/000009-${foreign.slice(7, 15)}.json`, JSON.stringify(revision));
    put(
      'active.json',
      JSON.stringify({ schema: 'caw.active/1', layout: 'default', hash: foreign, seq: 9, appliedAt: at, by: 'ui' }),
    );
    await store.tickNow();

    expect(store.snapshot().hash).toBe(hash);
    expect(store.snapshot().doc.panels['figures']?.config['source']).toBe('usage');
    expect(audit()).toContain('customize.tampered');
    expect(store.proposals()[0]?.changes).toContainEqual({ kind: 'configured', panel: 'figures' });
  });
});

describe('AUD: the lines a person reads before Apply', () => {
  it('AUD-55 cuts no added or configured data panel from the changes of a proposal, at the panel limit', () => {
    const panels = Array.from({ length: MAX_PANELS - 2 }, (_, i) => `data-${String(i)}`);
    const all = (config: Config) => Object.fromEntries(panels.map((id) => [id, config]));
    const base = withData(all(USAGE));
    const next = withData(all(EVENTS));
    // every panel changes what it can change at once: what it reads, its title, its place
    for (const id of panels) {
      const instance = next.panels[id];
      if (instance !== undefined) instance.title = `New ${id}`;
    }
    const tabs = next.root.type === 'split' ? next.root.children[0]?.node : undefined;
    const group = tabs?.type === 'split' ? tabs.children[1]?.node : undefined;
    if (group?.type === 'tabs') group.items.reverse();

    const changes = diffLayouts(base, next);
    expect(changes.length).toBeGreaterThan(PENDING_CHANGES_MAX);
    expect(changes.length).toBeLessThanOrEqual(CHANGES_MAX);
    expect(changes.filter((change) => change.kind === 'configured')).toHaveLength(panels.length);
  });
});
