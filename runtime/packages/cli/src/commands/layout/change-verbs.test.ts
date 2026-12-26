// The four verbs about a change (ADR 0129) over a scripted store: the options of `propose`, that an error stages nothing and a
// warning does not, that `--fix` applies exactly the printed patch, the waits as tables with a clock the test moves, and the
// exit code of each outcome.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { layoutHashOf } from '@mcs/engine/customize';
import { McsError, cliEnvelopeSchema, successEnvelope } from '@mcs/shared';
import {
  LayoutProposalsDataSchema,
  LayoutStageDataSchema,
  LayoutVerifyDataSchema,
  LayoutWaitDataSchema,
} from '@mcs/shared/customize';
import {
  ProposalSchema,
  applyFix,
  applyOps,
  validateLayout,
  type ClientReport,
  type LayoutDocument,
  type LayoutOp,
  type Proposal,
} from '@mcs/shared/layout';
import { FakeClock } from '@mcs/testkit';
import { afterAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
  RUNNING,
  STOPPED,
  builtinDocument,
  contextOf,
  fakeLayoutOps,
  freshState,
  type ContextOptions,
  type FakeScript,
} from '../../../test/support/fake-layout-ops.ts';
import { WAIT_POLL_MS } from '../../layout/approval-wait.ts';
import { PANEL_TYPES } from '../../layout/ops-port.ts';
import type { CommandDefinition, CommandResult } from '../../main.ts';
import { makeProposalsCommand } from './proposals.ts';
import { makeProposeCommand } from './propose.ts';
import { makeVerifyCommand } from './verify.ts';
import { makeWaitCommand } from './wait.ts';

const temp = mkdtempSync(path.join(os.tmpdir(), 'mcs-layout-change-'));
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

function fileOf(name: string, text: string): string {
  const file = path.join(temp, name);
  writeFileSync(file, text);
  return file;
}

const START = Date.parse('2026-01-02T03:04:05.000Z');
const ACTIVE = layoutHashOf(builtinDocument());
const OTHER = `sha256:${'b'.repeat(64)}`;
const ID = 'p-0a1b2c3d';

function proposalOf(over: Partial<Proposal> = {}): Proposal {
  const doc = builtinDocument();
  return ProposalSchema.parse({
    schema: 'caw.proposal/1',
    id: ID,
    status: 'pending',
    source: 'agent',
    createdAt: new Date(START).toISOString(),
    expiresAt: new Date(START + 86_400_000).toISOString(),
    base: { id: 'default', hash: ACTIVE },
    ops: null,
    doc,
    candidateHash: layoutHashOf(doc),
    request: 'name the terminal',
    assumptions: ['the only terminal'],
    changes: [{ kind: 'retitled', panel: 'terminal' }],
    findings: [],
    file: null,
    ...over,
  });
}

const staged = (over: Partial<Proposal> = {}): FakeScript => ({
  proposed: { proposal: proposalOf(over), existing: false, unchanged: false },
});

/** The `data` of a result as the envelope with its schema accepts it. */
function checked<T>(command: CommandDefinition, result: CommandResult, schema: z.ZodType<T>): T {
  const parsed = cliEnvelopeSchema(schema).parse(successEnvelope(command.name, result.data));
  if (parsed.data === null) throw new Error('no data');
  return parsed.data;
}

const textOf = (result: CommandResult): string => (result.text ?? []).join('\n');

const op = (value: LayoutOp | Record<string, unknown>): string => JSON.stringify(value);
const TITLE = op({ op: 'set', panel: 'terminal', title: 'Mine' });
const WORDS = { request: 'name the terminal' };

async function propose(script: FakeScript, options: ContextOptions) {
  const ops = fakeLayoutOps(script);
  const command = makeProposeCommand(ops);
  const result = await command.run(contextOf({ clock: new FakeClock(START), ...options }));
  return { ops, command, result, data: checked(command, result, LayoutStageDataSchema) };
}

const usageOf = async (options: ContextOptions, script: FakeScript = {}): Promise<string> => {
  const ops = fakeLayoutOps(script);
  const run = makeProposeCommand(ops).run(contextOf(options));
  const error = await run.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(McsError);
  expect((error as McsError).code).toBe('USAGE');
  expect(ops.calls).not.toContain('propose');
  return (error as McsError).message;
};

describe('layout propose: the options', () => {
  it('wants exactly one of --op, --ops-file, --doc and --example', async () => {
    expect(await usageOf({})).toMatch(/--op, --ops-file, --doc or --example/);
    for (const strings of [
      { op: TITLE, doc: 'a.json' },
      { 'ops-file': 'a.json', example: 'dev' },
      { doc: 'a.json', example: 'dev' },
    ]) {
      expect(await usageOf({ strings })).toMatch(/cannot be combined/);
    }
  });

  it('has no apply, undo, reset, switch, edit, --amend or --rebase, and says so', () => {
    const command = makeProposeCommand(fakeLayoutOps());
    expect(command.summary).toContain('no apply, undo, reset, switch, edit, amend or rebase');
    expect(Object.keys(command.options)).not.toEqual(expect.arrayContaining(['amend']));
    expect(Object.keys(command.options)).not.toEqual(expect.arrayContaining(['rebase']));
  });

  it('limits the request and the assumptions', async () => {
    const strings = { op: TITLE };
    expect(await usageOf({ strings: { ...strings, request: 'x'.repeat(501) } })).toMatch(/--request/);
    expect(await usageOf({ strings: { ...strings, request: 'two\nlines' } })).toMatch(/--request/);
    expect(await usageOf({ strings, lists: { assume: Array.from({ length: 9 }, () => 'a') } })).toMatch(/--assume/);
    expect(await usageOf({ strings, lists: { assume: ['x'.repeat(201)] } })).toMatch(/--assume/);
  });

  it('AUD-98 tells an --assume with several texts to repeat the flag, with --wait and without it', async () => {
    const strings = { op: TITLE };
    const lists = { assume: ['the only terminal'] };
    const repeat = /--assume takes one text: repeat the flag/;
    expect(await usageOf({ strings, lists, positionals: ['the second'] })).toMatch(repeat);
    expect(await usageOf({ strings, lists, positionals: ['the second', 'the third'] })).toMatch(repeat);
    expect(await usageOf({ strings, lists, flags: ['wait'], positionals: ['the second'] })).toMatch(repeat);
    expect(await usageOf({ strings, lists, flags: ['wait'], positionals: ['30', 'the second'] })).toMatch(repeat);
    expect(await usageOf({ strings, positionals: ['one', 'two'] })).toMatch(/unexpected argument 'two'/);
    expect(makeProposeCommand().synopsis).toContain('[--assume TEXT]...');
    const { data } = await propose(staged(), {
      strings: { op: TITLE, ...WORDS },
      lists,
      flags: ['wait'],
      positionals: ['5'],
    });
    expect(data.staged).toBe(true);
  });

  it('takes seconds only after --wait, from 1 to 900', async () => {
    const strings = { op: TITLE };
    expect(await usageOf({ strings, positionals: ['90'] })).toMatch(/takes no argument/);
    for (const bad of ['0', '901', 'soon', '-1', '1.5']) {
      expect(await usageOf({ strings, flags: ['wait'], positionals: [bad] })).toMatch(/--wait takes seconds/);
    }
  });
});

describe('layout propose: what is staged', () => {
  it('stages the operations with the words, prints the picture and the wait command', async () => {
    const { ops, result, data } = await propose(staged(), {
      strings: { op: TITLE, ...WORDS },
      lists: { assume: ['the only terminal'], op: [TITLE] },
    });
    expect(ops.staged).toEqual([
      {
        source: 'agent',
        ops: [{ op: 'set', panel: 'terminal', title: 'Mine' }],
        request: 'name the terminal',
        assumptions: ['the only terminal'],
      },
    ]);
    expect(data).toMatchObject({ staged: true, proposal: { id: ID }, preview: { url: null }, wait: null });
    expect(data.next).toBe(`caw layout wait ${ID} --timeout 90`);
    const text = textOf(result);
    expect(text).toContain(`proposal ${ID}  pending (expires in 24 h)  layout "default" base sha256:`);
    expect(text).toContain('request:     name the terminal');
    expect(text).toContain('assumed:     the only terminal');
    expect(text).toContain('changes:     retitled terminal');
    expect(text).toContain('wireframe 1440x900:');
    expect(text).toContain('preview: none while the app is not running');
    expect(result.exitCode ?? 0).toBe(0);
    expect(result.warnings).toEqual([expect.stringContaining('customization is off')]);
  });

  it('prints the plain preview address of a running app, and warns without a request', async () => {
    const script = { ...staged({ request: '' }), instance: RUNNING, state: freshState({ enabled: true }) };
    const { result, data } = await propose(script, { strings: { op: TITLE } });
    expect(data.preview.url).toBe(`${RUNNING.url ?? ''}/?preview=${ID}`);
    expect(textOf(result)).not.toMatch(/[?&#](code|token|ticket)=/);
    expect(result.warnings).toEqual([expect.stringContaining('--request')]);
  });

  it('stages nothing when a finding is an error, and prints it', async () => {
    const { ops, result, data } = await propose({}, { strings: { op: op({ op: 'hide', panel: 'nobody' }), ...WORDS } });
    expect(ops.calls).not.toContain('propose');
    expect(data).toMatchObject({ staged: false, proposal: null });
    expect(data.findings.map((finding) => finding.code)).toEqual(['op_target_missing']);
    expect(textOf(result)).toContain('nothing was staged');
    expect(result.exitCode).toBe(1);
  });

  it('stages nothing for an operation the vocabulary refuses', async () => {
    const { ops, data } = await propose({}, { strings: { op: op({ op: 'fly' }), ...WORDS } });
    expect(ops.calls).not.toContain('propose');
    expect(data.findings.map((finding) => finding.code)).toEqual(['op_invalid']);
  });

  it('applies with --fix exactly the patch the finding prints', async () => {
    const mistake = op({ op: 'hide', panel: 'termina' });
    const refused = await propose({}, { strings: { op: mistake, ...WORDS } });
    const [finding] = refused.data.findings;
    expect(finding?.fix).toEqual([{ op: 'replace', path: '/ops/0/panel', value: 'terminal' }]);

    const fixed = await propose(staged(), { strings: { op: mistake, ...WORDS }, flags: ['fix'] });
    const patched = applyFix({ ops: [JSON.parse(mistake)] }, finding?.fix ?? []);
    expect(patched.ok ? patched.value : null).toEqual({ ops: fixed.ops.staged[0]?.ops });
    expect(fixed.data.autofixed).toEqual([finding]);
    expect(textOf(fixed.result)).toContain(
      `autofixed:   op_target_missing /ops/0/panel  ${JSON.stringify(finding?.fix)}`,
    );
  });

  it('applies the fix of a document to the document it stages, and writes no file', async () => {
    // a mistyped key has one certain repair
    const { narrow, ...rest } = builtinDocument();
    const doc = { ...rest, id: 'work', narow: narrow };
    const text = JSON.stringify(doc);
    const file = fileOf('work.json', text);
    const refused = await propose({}, { strings: { doc: file, ...WORDS } });
    expect(refused.data.findings.map((finding) => finding.code)).toEqual(['field_unknown']);
    expect(refused.ops.calls).not.toContain('propose');

    const fixed = await propose(staged(), { strings: { doc: file, ...WORDS }, flags: ['fix'] });
    expect(fixed.ops.staged[0]?.doc).toMatchObject({ id: 'work', narrow });
    expect(fixed.ops.staged[0]?.doc).not.toHaveProperty('narow');
    expect(fixed.data.autofixed.map((finding) => finding.code)).toEqual(['field_unknown']);
  });

  // without the list of projects nothing can start the session that the terminal follows
  const hidden = (): LayoutDocument => {
    const applied = applyOps(builtinDocument(), [{ op: 'hide', panel: 'projects' }], PANEL_TYPES);
    if (!applied.ok) throw new Error('the operation was refused');
    return applied.doc;
  };
  // the list of projects is fixed at less than its minimum
  const narrowed = (): LayoutDocument => {
    const doc = builtinDocument();
    const column = doc.root.type === 'split' ? doc.root.children[0] : undefined;
    if (column === undefined) throw new Error('no first column');
    column.size = { px: 200 };
    return doc;
  };

  it.each([
    ['no_session_entry', hidden, () => ({ op: op({ op: 'hide', panel: 'projects' }) })],
    ['size_below_min', narrowed, () => ({ doc: fileOf('narrowed.json', JSON.stringify(narrowed())) })],
  ])('stages a change with the warning %s', async (code, candidate, source) => {
    const findings = validateLayout(candidate(), PANEL_TYPES, { base: builtinDocument() });
    // the built-in titles add findings of severity info; the change itself brings one warning and no error
    const notable = findings.filter((finding) => finding.severity !== 'info');
    expect(notable).toEqual([expect.objectContaining({ code, severity: 'warning' })]);

    const { ops, result, data } = await propose(staged({ doc: candidate(), findings }), {
      strings: { ...source(), ...WORDS },
    });
    expect(ops.staged).toHaveLength(1);
    expect(data.staged).toBe(true);
    expect(data.findings).toContainEqual(expect.objectContaining({ code, severity: 'warning' }));
    expect(textOf(result)).toContain('findings:    0 errors, 1 warning');
    expect(result.exitCode ?? 0).toBe(0);
  });

  it('says that there is nothing to change', async () => {
    const { result, data } = await propose({}, { strings: { op: TITLE, ...WORDS } });
    expect(data).toMatchObject({ staged: false, unchanged: true });
    expect(textOf(result)).toContain('nothing to apply');
    expect(result.exitCode ?? 0).toBe(0);
  });

  it('prints the findings of a refusal the store makes on its own', async () => {
    const refusal = new McsError('LAYOUT_INVALID', 'the layout store refused: layout_invalid', {
      details: {
        reason: 'layout_invalid',
        findings: [{ severity: 'error', code: 'layout_exists', path: '/id', message: 'm' }],
      },
    });
    const { data, result } = await propose({ proposed: refusal }, { strings: { op: TITLE, ...WORDS } });
    expect(data.findings.map((finding) => finding.code)).toEqual(['layout_exists']);
    expect(result.exitCode).toBe(1);
  });

  it('knows no example that is not installed, and refuses a name that is a path', async () => {
    const ops = fakeLayoutOps();
    const run = (example: string) => makeProposeCommand(ops).run(contextOf({ strings: { example }, skillDir: temp }));
    await expect(run('nope')).rejects.toMatchObject({ code: 'LAYOUT_NOT_FOUND' });
    await expect(run('../x')).rejects.toMatchObject({ code: 'USAGE' });
  });

  it('waits after staging, and exits as the wait does', async () => {
    const clock = new FakeClock(START);
    const ops = fakeLayoutOps({
      ...staged(),
      instance: RUNNING,
      reads: [proposalOf(), proposalOf({ status: 'applied', appliedSeq: 4 })],
    });
    const command = makeProposeCommand(ops, {
      sleep: (ms) => {
        clock.advance(ms);
        return Promise.resolve();
      },
    });
    const result = await command.run(contextOf({ strings: { op: TITLE, ...WORDS }, flags: ['wait'], clock }));
    const data = checked(command, result, LayoutStageDataSchema);
    expect(data.wait).toMatchObject({ status: 'applied', history: 4, waitedMs: WAIT_POLL_MS });
    expect(data.next).toBeNull();
    expect(result.exitCode).toBe(0);
  });

  it('names the wait, not itself, when the deadline passes', async () => {
    const { clock, sleep } = timing();
    const ops = fakeLayoutOps({ ...staged(), instance: RUNNING, reads: [proposalOf()] });
    const command = makeProposeCommand(ops, { sleep });
    const context = contextOf({ strings: { op: TITLE, ...WORDS }, flags: ['wait'], positionals: ['2'], clock });
    const result = await command.run(context);
    const data = checked(command, result, LayoutStageDataSchema);
    expect(data.wait).toMatchObject({ status: 'waiting', waitedMs: 2_000 });
    expect(data.next).toBe(`caw layout wait ${ID} --timeout 90`);
    expect(textOf(result)).toContain(`next:    caw layout wait ${ID} --timeout 90`);
    expect(textOf(result)).not.toContain('same command');
    expect(result.exitCode).toBe(4);
  });

  it('keeps the proposal it staged when the app stops under the wait', async () => {
    const { clock, sleep } = timing();
    let running = true;
    const fake = fakeLayoutOps({ ...staged(), reads: [proposalOf()] });
    const command = makeProposeCommand(
      { ...fake, instance: () => Promise.resolve(running ? RUNNING : STOPPED) },
      {
        sleep: (ms) => {
          running = false;
          return sleep(ms);
        },
      },
    );
    const context = contextOf({ strings: { op: TITLE, ...WORDS }, flags: ['wait'], positionals: ['2'], clock });
    const result = await command.run(context);
    const data = checked(command, result, LayoutStageDataSchema);
    expect(data).toMatchObject({ staged: true, proposal: { id: ID }, wait: null });
    expect(data.next).toBe(`caw layout wait ${ID} --timeout 90`);
    expect(textOf(result)).toContain(`proposal ${ID}  pending`);
    expect(textOf(result)).toContain(`next:    caw layout wait ${ID} --timeout 90`);
    expect(result.warnings?.join(' ')).toContain('the app is not running');
    expect(result.warnings?.join(' ')).toContain('start --no-open');
    expect(result.exitCode).toBe(1);
  });

  it('keeps the proposal it staged when nobody can decide', async () => {
    const { data, result } = await propose(
      { ...staged(), instance: STOPPED },
      { strings: { op: TITLE, ...WORDS }, flags: ['wait'], positionals: ['5'] },
    );
    expect(data).toMatchObject({ staged: true, wait: null });
    expect(result.exitCode).toBe(1);
    expect(result.warnings?.join(' ')).toContain('not waiting');
  });
});

/** A clock that moves only when the command sleeps. */
function timing() {
  const clock = new FakeClock(START);
  return {
    clock,
    sleep: (ms: number) => {
      clock.advance(ms);
      return Promise.resolve();
    },
  };
}

async function wait(script: FakeScript, timeout: string) {
  const { clock, sleep } = timing();
  const ops = fakeLayoutOps({ instance: RUNNING, ...script });
  const command = makeWaitCommand(ops, sleep);
  const result = await command.run(contextOf({ positionals: [ID], strings: { timeout }, clock }));
  return { ops, result, data: checked(command, result, LayoutWaitDataSchema) };
}

describe('layout wait: the states', () => {
  const applied = proposalOf({ status: 'applied', appliedSeq: 12 });
  const rejected = proposalOf({ status: 'rejected' });
  const stale = proposalOf({ status: 'stale' });
  const expired = proposalOf({ status: 'expired' });

  it.each([
    ['applied', [applied], '90', 'applied', 0, 0],
    ['rejected', [rejected], '90', 'rejected', 1, 0],
    ['expired', [expired], '90', 'expired', 1, 0],
    // a stale reading is read once more: Apply commits before it marks the proposal
    ['stale', [stale], '90', 'stale', 1, WAIT_POLL_MS],
    ['stale, then applied', [stale, applied], '90', 'applied', 0, WAIT_POLL_MS],
    ['pending, then applied', [proposalOf(), proposalOf(), applied], '90', 'applied', 0, 2 * WAIT_POLL_MS],
    ['pending, then rejected', [proposalOf(), rejected], '90', 'rejected', 1, WAIT_POLL_MS],
    ['the deadline', [proposalOf()], '2', 'waiting', 4, 2_000],
    ['one look', [proposalOf()], '0', 'waiting', 4, 0],
    ['gone for one read', [proposalOf(), null, applied], '90', 'applied', 0, 2 * WAIT_POLL_MS],
  ])('%s', async (_name, reads, timeout, status, exitCode, waitedMs) => {
    const { data, result } = await wait({ reads }, timeout);
    expect(data).toMatchObject({ proposal: ID, status, waitedMs });
    expect(result.exitCode).toBe(exitCode);
  });

  it('says what applying did', async () => {
    const { data, result } = await wait({ reads: [applied] }, '90');
    expect(data).toMatchObject({ by: 'browser', history: 12, layout: { id: 'default', previousHash: ACTIVE } });
    expect(textOf(result)).toContain('applied by the person');
    expect(textOf(result)).toContain('history #12');
    expect(textOf(result)).toContain('caw layout verify --wait 15');
  });

  it('names the wait to run again at the deadline', async () => {
    const { result } = await wait({ reads: [proposalOf()] }, '90');
    expect(textOf(result)).toContain(`proposal ${ID}  still pending after 90 s (exit 4)`);
    expect(textOf(result)).toContain(`next:    caw layout wait ${ID} --timeout 90`);
    expect(textOf(result)).not.toContain('same command');
  });

  it('does not know a proposal that is not there', async () => {
    await expect(wait({ reads: [null] }, '90')).rejects.toMatchObject({ code: 'PROPOSAL_NOT_FOUND' });
    await expect(wait({ reads: [proposalOf(), null] }, '90')).rejects.toMatchObject({ code: 'PROPOSAL_NOT_FOUND' });
  });

  it('refuses to wait for nobody, and says it when the app stops under the wait', async () => {
    await expect(wait({ instance: STOPPED, reads: [proposalOf()] }, '90')).rejects.toMatchObject({
      code: 'INSTANCE_NOT_RUNNING',
    });
    // a decided proposal needs no app
    expect((await wait({ instance: STOPPED, reads: [applied] }, '90')).data.status).toBe('applied');
    const { clock, sleep } = timing();
    let running = true;
    const ops = fakeLayoutOps({ reads: [proposalOf()] });
    const command = makeWaitCommand(
      { proposal: ops.proposal.bind(ops), instance: () => Promise.resolve(running ? RUNNING : STOPPED) },
      (ms) => {
        running = false;
        return sleep(ms);
      },
    );
    await expect(command.run(contextOf({ positionals: [ID], strings: { timeout: '2' }, clock }))).rejects.toMatchObject(
      { code: 'INSTANCE_NOT_RUNNING' },
    );
  });

  it('wants a proposal id', async () => {
    const command = makeWaitCommand(fakeLayoutOps());
    for (const positionals of [[], ['p-1'], ['../x']]) {
      await expect(command.run(contextOf({ positionals }))).rejects.toMatchObject({ code: 'USAGE' });
    }
  });
});

describe('layout proposals', () => {
  const second = proposalOf({ id: 'p-99999999', status: 'rejected', request: 'r'.repeat(200) });

  it('lists what waits, or all with their state', async () => {
    const ops = fakeLayoutOps({ stored: [proposalOf(), second] });
    const command = makeProposalsCommand(ops);
    const clock = new FakeClock(START + 180_000);
    const pending = await command.run(contextOf({ clock }));
    expect(checked(command, pending, LayoutProposalsDataSchema).proposals.map((one) => one.id)).toEqual([ID]);
    expect(textOf(pending)).toMatch(/^p-0a1b2c3d\s+pending\s+agent\s+3 min ago\s+default\s+name the terminal$/);

    const all = await command.run(contextOf({ clock, strings: { status: 'all' } }));
    expect(checked(command, all, LayoutProposalsDataSchema).proposals).toHaveLength(2);
    expect((all.text ?? [])[1]).toContain(`${'r'.repeat(77)}...`);
  });

  it('says when none waits', async () => {
    const result = await makeProposalsCommand(fakeLayoutOps()).run(contextOf());
    expect(textOf(result)).toBe('no proposal waits for the person');
  });

  it('shows one with its picture, whatever became of it', async () => {
    const command = makeProposalsCommand(fakeLayoutOps({ stored: [second], instance: RUNNING }));
    const result = await command.run(contextOf({ positionals: ['p-99999999'], clock: new FakeClock(START) }));
    const data = checked(command, result, LayoutProposalsDataSchema);
    expect(data.detail?.preview.url).toBe(`${RUNNING.url ?? ''}/?preview=p-99999999`);
    expect(textOf(result)).toContain('proposal p-99999999  rejected');
    expect(textOf(result)).toContain('wireframe 1440x900:');
    await expect(command.run(contextOf({ positionals: [ID] }))).rejects.toMatchObject({
      code: 'PROPOSAL_NOT_FOUND',
    });
    await expect(command.run(contextOf({ positionals: ['x'] }))).rejects.toMatchObject({ code: 'USAGE' });
  });
});

const client = (over: Partial<ClientReport> = {}): ClientReport => ({
  clientId: 'c-0123abcd',
  layoutHash: ACTIVE,
  ok: true,
  visibility: 'visible',
  viewport: [1440, 900],
  panels: [{ id: 'terminal', use: 'caw.terminal', status: 'mounted', attached: 1 }],
  ageSeconds: 1,
  ...over,
});

const seen = (...clients: ClientReport[]) => ({ running: true as const, hash: ACTIVE, clients });

async function verify(script: FakeScript, strings: Record<string, string> = {}) {
  const { clock, sleep } = timing();
  const command = makeVerifyCommand(fakeLayoutOps(script), sleep);
  const result = await command.run(contextOf({ strings, clock }));
  return { result, data: checked(command, result, LayoutVerifyDataSchema) };
}

describe('layout verify', () => {
  const lagging = client({ layoutHash: OTHER });
  const loading = client({ panels: [{ id: 'health', use: 'caw.health', status: 'loading' }] });
  const broken = client({ panels: [{ id: 'health', use: 'caw.health', status: 'error' }] });

  it.each([
    ['ok', [seen(client())], '0', 'ok', 0, false, 0],
    ['no client', [seen()], '0', 'no_client', 1, false, 0],
    ['no client within the wait', [seen()], '3', 'no_client', 1, false, 3_000],
    ['a mismatch without a wait', [seen(lagging)], '0', 'mismatch', 1, false, 0],
    ['a mismatch at the deadline', [seen(lagging)], '2', 'mismatch', 4, true, 2_000],
    ['a browser that catches up', [seen(lagging), seen(client())], '15', 'ok', 0, false, 1_000],
    ['a panel in error is final', [seen(broken)], '15', 'degraded', 1, false, 0],
    ['still loading at the deadline', [seen(loading)], '2', 'degraded', 4, true, 2_000],
  ])('%s', async (_name, reports, wait_, verdict, exitCode, timedOut, waitedMs) => {
    const { data, result } = await verify({ reports }, { wait: wait_ });
    expect(data).toMatchObject({ verdict, timedOut, waitedMs, expect: ACTIVE });
    expect(result.exitCode).toBe(exitCode);
  });

  it('judges against --expect and prints the clients and their problems', async () => {
    const { data, result } = await verify({ reports: seen(client()) }, { expect: OTHER.slice(0, 19) });
    expect(data.verdict).toBe('mismatch');
    expect(textOf(result)).toContain('client c-0123abcd  1440x900  visible  1 s ago');
    expect(textOf(result)).toContain('terminal mounted attached 1');
    expect(textOf(result)).toContain('hash_mismatch');
  });

  it('needs a running app and a whole hash', async () => {
    await expect(verify({})).rejects.toMatchObject({ code: 'INSTANCE_NOT_RUNNING' });
    await expect(verify({}, { expect: 'sha256:12' })).rejects.toMatchObject({ code: 'USAGE' });
  });
});
