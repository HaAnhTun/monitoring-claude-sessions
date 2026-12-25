// `layout propose`, `proposals` and `wait` through the real built CLI over the real store, with the app stopped (ADR 0129). The
// text of each walkthrough of the design is a golden file, byte for byte apart from the random proposal id. The person is
// played by the engine store, as a browser's session routes drive it.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveWorkspace } from '@mcs/engine';
import { openCustomizeStore, type CustomizeStore } from '@mcs/engine/customize';
import { CliEnvelopeSchema, cliEnvelopeSchema, systemClock } from '@mcs/shared';
import { LayoutProposalsDataSchema, LayoutStageDataSchema } from '@mcs/shared/customize';
import { BUILTIN_PANELS, DEFAULT_LAYOUT, catalogueFromDefinitions, type LayoutDocument } from '@mcs/shared/layout';
import { hermeticEnv, killAllTracked, runCli, snapshotTree, useTempDirs } from '@mcs/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

vi.setConfig({ testTimeout: 240_000 });

const makeTemp = useTempDirs();

afterEach(async () => {
  await killAllTracked();
}, 120_000);

/** The default layout with the token panel at the bottom: the `dev` layout of the walkthroughs. */
const DEV: LayoutDocument = {
  ...DEFAULT_LAYOUT,
  id: 'dev',
  title: { en: 'Development' },
  root: {
    type: 'split',
    dir: 'column',
    children: [
      { size: { weight: 3 }, node: DEFAULT_LAYOUT.root },
      { size: { px: 220 }, node: { type: 'panel', id: 'tokens' } },
    ],
  },
  panels: { ...DEFAULT_LAYOUT.panels, tokens: { use: 'caw.tokens.usage', config: { range: '24h' } } },
};

interface Sandbox {
  readonly root: string;
  readonly mcsHome: string;
  readonly env: Record<string, string>;
  readonly customize: string;
  /** The ids of the proposals in the order they were seen, for the goldens. */
  readonly ids: string[];
  store(): Promise<CustomizeStore>;
}

/** A home where `dev` is applied and customization is on. */
async function sandbox(): Promise<Sandbox> {
  const root = makeTemp('layout-stage').path;
  const env = hermeticEnv(root);
  const mcsHome = join(root, 'mcs-home');
  for (const name of ['mcs-home', 'home', 'claude-home']) mkdirSync(join(root, name), { recursive: true });
  const instances = join(mcsHome, 'instances');
  // the app folder as a person makes it: by setting something, without ever starting
  const configured = await runCli(['config', 'set', 'server.port', '18999'], { mcsHome, env });
  expect(configured.code, configured.stderr).toBe(0);
  mkdirSync(join(instances, 'user', 'customize', 'layouts'), { recursive: true });
  writeFileSync(join(instances, 'user', 'customize', 'layouts', 'dev.json'), JSON.stringify(DEV));
  const catalogue = catalogueFromDefinitions(BUILTIN_PANELS);
  const store = async (): Promise<CustomizeStore> => {
    const opened = openCustomizeStore({
      ws: resolveWorkspace(instances, 'user'),
      clock: systemClock,
      catalogue: () => catalogue,
    });
    await opened.load();
    return opened;
  };
  const person = await store();
  await person.updateSettings({ enabled: true });
  await person.switchTo('dev');
  return { root, mcsHome, env, customize: join(instances, 'user', 'customize'), ids: [], store };
}

const caw = (sb: Sandbox, args: readonly string[]) => runCli(args, { mcsHome: sb.mcsHome, env: sb.env });

/** The text with each proposal id replaced by its place in the test. */
function stable(sb: Sandbox, text: string): string {
  return text.replace(/\bp-[0-9a-z]{8}\b/g, (id) => {
    if (!sb.ids.includes(id)) sb.ids.push(id);
    return `p-${String(sb.ids.indexOf(id) + 1).padStart(8, '0')}`;
  });
}

const golden = (name: string): string => join(import.meta.dirname, 'golden', 'layout', `${name}.txt`);

async function expectGolden(sb: Sandbox, name: string, stdout: string): Promise<void> {
  await expect(stable(sb, stdout)).toMatchFileSnapshot(golden(name));
}

function dataOf<T>(stdout: string, schema: z.ZodType<T>): T {
  const { data } = cliEnvelopeSchema(schema).parse(JSON.parse(stdout));
  if (data === null) throw new Error(`no data: ${stdout}`);
  return data;
}

const errorCodeOf = (stdout: string): string | undefined => CliEnvelopeSchema.parse(JSON.parse(stdout)).error?.code;

const op = (value: object): string => JSON.stringify(value);

const idOf = (text: string): string => {
  const id = /\bp-[0-9a-z]{8}\b/.exec(text)?.[0];
  if (id === undefined) throw new Error(`no proposal id: ${text}`);
  return id;
};

const W1 = [
  'layout',
  'propose',
  '--op',
  op({ op: 'add', use: 'caw.monitor', beside: 'tokens', side: 'right' }),
  '--request',
  'Create a panel showing all active agents and their current status.',
  '--assume',
  'caw.monitor lists sessions, not agents',
];
const moveOp = (panel: string, beside: string, side: string) => [
  'layout',
  'propose',
  '--op',
  op({ op: 'move', panel, beside, side }),
  '--request',
  'Move Token Analytics to the right side of the terminal.',
];
const MOVE = [
  ...moveOp('tokens', 'projects', 'bottom'),
  '--assume',
  'three panels do not fit side by side, so it goes under the project list',
];

async function personApplies(sb: Sandbox, id: string): Promise<void> {
  const person = await sb.store();
  const proposal = person.proposal(id);
  if (proposal?.candidateHash === null || proposal === null) throw new Error('no candidate');
  await person.applyProposal(id, { candidateHash: proposal.candidateHash });
}

describe('the walkthroughs, byte for byte', () => {
  it('W1 and W2: a panel is added, two moves are refused, a panel is moved; then the waits', async () => {
    const sb = await sandbox();

    const w1 = await caw(sb, W1);
    expect(w1.code, w1.stderr).toBe(0);
    await expectGolden(sb, 'w1-add-panel', w1.stdout);

    const before = snapshotTree(sb.root);
    const mistake = await caw(sb, moveOp('caw.tokens.usage', 'terminal', 'right'));
    expect(mistake.code, mistake.stderr).toBe(1);
    await expectGolden(sb, 'w2-mistake', mistake.stdout);
    const wide = await caw(sb, moveOp('tokens', 'terminal', 'right'));
    expect(wide.code, wide.stderr).toBe(1);
    await expectGolden(sb, 'w2-too-wide', wide.stdout);
    expect(snapshotTree(sb.root), 'an error stages nothing').toBe(before);

    const w2 = await caw(sb, MOVE);
    expect(w2.code, w2.stderr).toBe(0);
    await expectGolden(sb, 'w2-move', w2.stdout);

    // the person applies the first: it is reported, and the second went stale
    const first = idOf(w1.stdout);
    await personApplies(sb, first);
    const applied = await caw(sb, ['layout', 'wait', first]);
    expect(applied.code, applied.stderr).toBe(0);
    await expectGolden(sb, 'wait-applied', applied.stdout);
    const stale = await caw(sb, ['layout', 'wait', idOf(w2.stdout)]);
    expect(stale.code).toBe(1);
    await expectGolden(sb, 'wait-stale', stale.stdout);

    // a stale proposal is answered by proposing again
    const again = await caw(sb, [...MOVE, '--json']);
    expect(again.code, again.stderr).toBe(0);
    const data = dataOf(again.stdout, LayoutStageDataSchema);
    expect(data).toMatchObject({ staged: true, proposal: { status: 'pending', layout: 'dev' } });
    expect(data.proposal?.id).not.toBe(idOf(w2.stdout));

    // the person says no
    const person = await sb.store();
    await person.rejectProposal(data.proposal?.id ?? '');
    const rejected = await caw(sb, ['layout', 'wait', data.proposal?.id ?? '']);
    expect(rejected.code).toBe(1);
    await expectGolden(sb, 'wait-rejected', rejected.stdout);
  });

  it('W3: a new layout as a whole document, refused with two errors, then staged', async () => {
    const sb = await sandbox();
    const terminal = (slot: string) => ({ use: 'caw.terminal', config: { bind: 'slot', slot } });
    const leaf = (id: string) => ({ size: { weight: 1 }, node: { type: 'panel', id } });
    const four = {
      schema: DEFAULT_LAYOUT.schema,
      id: 'four-agents',
      title: { en: 'Four agents' },
      root: {
        type: 'split',
        dir: 'row',
        children: [leaf('projects'), leaf('a'), leaf('b'), leaf('c'), leaf('d'), leaf('tokens')],
      },
      panels: {
        projects: { use: 'caw.projects' },
        a: terminal('a'),
        b: terminal('b'),
        c: terminal('c'),
        d: terminal('d'),
        tokens: { use: 'caw.token-analytics' },
      },
    };
    const file = join(sb.root, 'four-agents.json');
    writeFileSync(file, JSON.stringify(four));
    const words = ['--request', 'Create a workspace for running multiple agents.'];

    const before = snapshotTree(sb.root);
    const refused = await caw(sb, ['layout', 'propose', '--doc', file, ...words]);
    expect(refused.code).toBe(1);
    await expectGolden(sb, 'w3-errors', refused.stdout);
    expect(snapshotTree(sb.root)).toBe(before);

    // two terminals side by side do not fit the reference width, so each tab group gets a row of its own
    const row = (first: string, items: string[]) => ({
      size: { weight: 1 },
      node: {
        type: 'split',
        dir: 'row',
        children: [leaf(first), { size: { weight: 3 }, node: { type: 'tabs', active: items[0], items } }],
      },
    });
    writeFileSync(
      file,
      JSON.stringify({
        ...four,
        root: { type: 'split', dir: 'column', children: [row('projects', ['a', 'b']), row('tokens', ['c', 'd'])] },
        panels: { ...four.panels, tokens: { use: 'caw.tokens.usage' } },
      }),
    );
    const staged = await caw(sb, [
      'layout',
      'propose',
      '--doc',
      file,
      ...words,
      '--assume',
      'four slots a to d, two visible at a time',
    ]);
    expect(staged.code, staged.stderr).toBe(0);
    await expectGolden(sb, 'w3-new-layout', staged.stdout);
  });

  it('W4 and W5: a panel and a style that do not exist are refused; W6: a panel is changed', async () => {
    const sb = await sandbox();
    const before = snapshotTree(sb.root);
    const git = await caw(sb, [
      'layout',
      'propose',
      '--op',
      op({ op: 'add', use: 'caw.git', beside: 'tokens', side: 'right' }),
      '--request',
      'Add a Git panel with changed files and recent commits.',
    ]);
    expect(git.code).toBe(1);
    await expectGolden(sb, 'w4-refused', git.stdout);
    const style = await caw(sb, [
      'layout',
      'propose',
      '--op',
      op({ op: 'set', panel: 'terminal', config: { theme: 'dark' } }),
      '--request',
      'Change the visual style to a minimal dark developer workspace.',
    ]);
    expect(style.code).toBe(1);
    await expectGolden(sb, 'w5-style-refused', style.stdout);
    expect(snapshotTree(sb.root), 'a refusal writes nothing').toBe(before);

    const ops = join(sb.root, 'ops.json');
    writeFileSync(
      ops,
      JSON.stringify([
        { op: 'resize', panel: 'tokens', size: { px: 320 } },
        { op: 'set', panel: 'tokens', config: { range: '7d' } },
      ]),
    );
    const modify = await caw(sb, [
      'layout',
      'propose',
      '--ops-file',
      ops,
      '--request',
      'Show a week of tokens in a taller panel.',
    ]);
    expect(modify.code, modify.stderr).toBe(0);
    await expectGolden(sb, 'w6-modify', modify.stdout);
  });
});

describe('the verbs with the app stopped', () => {
  it('stages a change that has a warning', async () => {
    const sb = await sandbox();
    const hide = ['--op', op({ op: 'hide', panel: 'projects' }), '--request', 'Hide the project list.'];
    const run = await caw(sb, ['layout', 'propose', ...hide, '--json']);
    expect(run.code, run.stderr).toBe(0);
    const data = dataOf(run.stdout, LayoutStageDataSchema);
    expect(data).toMatchObject({ staged: true, proposal: { status: 'pending' } });
    expect(data.findings).toContainEqual(expect.objectContaining({ code: 'no_session_entry', severity: 'warning' }));
  });

  it('lists and shows proposals, never applies, and prints no login URL or code', async () => {
    const sb = await sandbox();
    const staged = await caw(sb, W1);
    expect(staged.code, staged.stderr).toBe(0);
    const id = idOf(staged.stdout);
    const active = readFileSync(join(sb.customize, 'active.json'));

    const list = await caw(sb, ['layout', 'proposals', '--json']);
    expect(list.code, list.stderr).toBe(0);
    expect(dataOf(list.stdout, LayoutProposalsDataSchema).proposals.map((one) => one.id)).toEqual([id]);
    const shown = await caw(sb, ['layout', 'proposals', id]);
    expect(shown.stdout).toContain('wireframe 1440x900:');

    // nobody can decide while the app is stopped
    const waiting = await caw(sb, ['layout', 'wait', id, '--timeout', '5', '--json']);
    expect(waiting.code).toBe(1);
    expect(errorCodeOf(waiting.stdout)).toBe('INSTANCE_NOT_RUNNING');
    const verify = await caw(sb, ['layout', 'verify', '--json']);
    expect(errorCodeOf(verify.stdout)).toBe('INSTANCE_NOT_RUNNING');
    const both = await caw(sb, [...W1, '--wait', '5']);
    expect(both.code).toBe(1);
    expect(both.stdout).toContain(id);
    expect(both.stderr).toContain('not waiting');
    const missing = await caw(sb, ['layout', 'wait', 'p-00000000', '--json']);
    expect(errorCodeOf(missing.stdout)).toBe('PROPOSAL_NOT_FOUND');

    for (const run of [staged, list, shown, waiting, verify, both]) {
      expect(run.stdout + run.stderr).not.toMatch(/[?&#](code|token|ticket)=/);
    }
    expect(readFileSync(join(sb.customize, 'active.json')).equals(active)).toBe(true);
  });

  it('has no apply, undo, reset, switch or edit, and no --amend or --rebase, and the help says so', async () => {
    const sb = await sandbox();
    for (const verb of ['apply', 'undo', 'reset', 'switch', 'edit']) {
      const run = await caw(sb, ['layout', verb]);
      expect(run.code, verb).toBe(2);
    }
    for (const flag of ['--amend', '--rebase']) {
      const run = await caw(sb, ['layout', 'propose', flag, 'p-00000000']);
      expect(run.code, flag).toBe(2);
    }
    const help = await caw(sb, ['layout', 'propose', '--help']);
    expect(help.code, help.stderr).toBe(0);
    expect(help.stdout).toContain('no apply, undo, reset, switch, edit, amend or rebase');
    for (const name of ['proposals', 'wait', 'verify']) {
      const page = await caw(sb, ['layout', name, '--help']);
      expect(page.code, page.stderr).toBe(0);
      const task = await caw(sb, ['layout', name, '--task', 'x', '--json']);
      expect(task.code, name).toBe(2);
    }
  });
});
