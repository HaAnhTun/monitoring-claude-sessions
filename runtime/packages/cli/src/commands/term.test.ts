// TC-CTL-106: `term status`, `ls`, `audit` and `pause` (ADR 0119): their option tables, what they pass to the operations,
// the lines they print and the `data` of their envelope. All act on the app only.
import type { OpContext, opsTerm } from '@mcs/engine';
import {
  CLI_NAME,
  TermAuditDataSchema,
  TermListDataSchema,
  TermPauseDataSchema,
  TermStatusDataSchema,
  type ControlAuditLine,
  type TermAuditData,
  type TermListData,
  type TermStatusData,
} from '@mcs/shared';
import { describe, expect, it } from 'vitest';

import type { CommandContext, CommandDefinition } from '../main.ts';
import { makeCommands } from './term.ts';

const AT = '2026-12-25T10:00:00.000Z';
const STATE = {
  readiness: 'blocked',
  reason: 'permission',
  lifecycle: 'waiting_input',
  rule: 'S-6a',
  basis: null,
  confidence: null,
} as const;

function contextOf(values: Record<string, string> = {}): CommandContext {
  const text = (name: string): string | undefined => values[name];
  return {
    op: { repo: 'R' } as unknown as OpContext,
    args: {
      positionals: [],
      string: text,
      strings: (name) => (text(name) === undefined ? [] : [values[name] ?? '']),
      flag: () => false,
      int: (name) => (text(name) === undefined ? undefined : Number(values[name])),
    },
    deps: {},
    json: false,
    globalOptions: {},
    catalog: { all: () => Promise.resolve([]), find: () => Promise.resolve(null) },
  };
}

const WHOAMI: NonNullable<TermStatusData['whoami']> = {
  mode: 'on',
  grant: {
    id: 'g_0123456789ab',
    label: 'nightly',
    kind: 'script',
    subject: null,
    verbs: ['observe', 'prompt'],
    budgets: { maxChildren: 3, maxLive: 2, maxPrompts: 50, promptsPerMinute: 6 },
    used: { children: 1, live: 1, prompts: 4, uses: 9 },
    expiresAt: AT,
    idleExpiresAt: null,
  },
  launchUnprompted: true,
  promptsEnabled: true,
};

const SESSIONS: TermListData = {
  sessions: [
    {
      name: 'app-1',
      role: 'child',
      folder: 'app',
      startedAt: AT,
      state: STATE,
      note: 'two\nlines \u001b]0;x\u0007',
      lastPrompt: { token: 'pt_1_0123456789ab', at: AT },
    },
  ],
};

const LINE: ControlAuditLine = {
  v: 1,
  seq: 7,
  t: AT,
  grant: 'g_0123456789ab',
  label: 'nightly',
  subject: null,
  verb: 'prompt',
  session: 'app-1',
  outcome: 'ok',
  bytes: 12,
  fp: '0123456789ab',
  count: 1,
  prev: null,
};

function ops(over: Partial<typeof opsTerm> = {}) {
  const inputs: unknown[] = [];
  return {
    inputs,
    ops: {
      status: () =>
        Promise.resolve({ data: { mode: 'on' as const, grants: 1, whoami: WHOAMI }, warnings: ['careful'] }),
      list: () => Promise.resolve(SESSIONS),
      audit: (_ctx: OpContext, input: { last: number }) => {
        inputs.push(input);
        return Promise.resolve({ lines: [LINE], total: 7, chain: { checked: 7, broken: 0, first: null } });
      },
      pause: () => Promise.resolve({ mode: 'paused' as const }),
      ...over,
    },
  };
}

const run = (command: CommandDefinition, values?: Record<string, string>) => command.run(contextOf(values));

describe('TC-CTL-106 the reading commands of term', () => {
  const commands = makeCommands(ops().ops);

  it('are commands of the app only, with no task option', () => {
    expect(Object.values(commands).map((c) => c.name)).toEqual(['term status', 'term ls', 'term audit', 'term pause']);
    for (const command of Object.values(commands)) {
      expect(command.userOnly, command.name).toBe(true);
      expect(command.defaultScope, command.name).toBe('user');
      expect(command.machineOutput, command.name).toBe(true);
      expect(Object.keys(command.options), command.name).not.toContain('task');
    }
  });

  it('prints the switch and the grant, and exits 0 also when control is off', async () => {
    const result = await run(commands.status);
    expect(TermStatusDataSchema.parse(result.data)).toBeDefined();
    expect(result.exitCode).toBeUndefined();
    expect(result.warnings).toEqual(['careful']);
    const text = (result.text ?? []).join('\n');
    expect(text).toContain('agent control: on, 1 grant');
    expect(text).toContain('nightly');
    expect(text).toContain('observe, prompt');
    expect(text).toContain('prompts 4/50');
    expect(text).toContain('new sessions would start without permission prompts, or with hooks off');
    const off = await run(
      makeCommands(
        ops({ status: () => Promise.resolve({ data: { mode: 'off', grants: 0, whoami: null }, warnings: [] }) }).ops,
      ).status,
    );
    expect(off.text).toEqual(['agent control: off, 0 grants']);
    expect(off.exitCode).toBeUndefined();
  });

  it('lists a session on one line, with the note on its own line and labelled as untrusted', async () => {
    const result = await run(commands.ls);
    expect(TermListDataSchema.parse(result.data)).toBeDefined();
    const lines = result.text ?? [];
    expect(lines[0]).toContain('app-1');
    expect(lines[0]).toContain('blocked (permission)');
    expect(lines[0]).toContain('pt_1_0123456789ab');
    expect(lines[1]).toMatch(/^\s+note \(untrusted\): two lines/);
    expect(lines).toHaveLength(2);
    const none = await run(makeCommands(ops({ list: () => Promise.resolve({ sessions: [] }) }).ops).ls);
    expect(none.text).toEqual(['no sessions in the scope of this grant']);
  });

  it('reads --last lines of the audit, 50 without it', async () => {
    const fake = ops();
    const audit = makeCommands(fake.ops).audit;
    expect(audit.options['last']?.integer).toEqual([1, 200]);
    const result = await run(audit, { last: '3' });
    await run(audit);
    expect(fake.inputs).toEqual([{ last: 3 }, { last: 50 }]);
    expect(TermAuditDataSchema.parse(result.data)).toBeDefined();
    expect(result.text?.[0]).toContain('prompt');
    expect(result.text?.[0]).toContain('app-1');
    expect(result.text?.[0]).toContain('nightly');
    const none = { lines: [], total: 0, chain: { checked: 0, broken: 0, first: null } };
    const empty = await run(makeCommands(ops({ audit: () => Promise.resolve(none) }).ops).audit);
    expect(empty.text).toEqual(['no audit lines']);
    expect(empty.warnings).toEqual([]);
  });

  it('TC-AUDSEC-46 says whether the chain of the audit holds, and warns where it does not', async () => {
    const holds = await run(commands.audit);
    expect(holds.text?.at(-1)).toBe('chain: 7 lines kept, each follows the line before it');
    expect(holds.warnings).toEqual([]);

    const audit = (chain: TermAuditData['chain']) =>
      makeCommands(ops({ audit: () => Promise.resolve({ lines: [LINE], total: 7, chain }) }).ops).audit;
    const broken = await run(audit({ checked: 7, broken: 2, first: { file: 'control.1.jsonl', line: 3 } }));
    expect(broken.text).toHaveLength(1);
    expect(broken.warnings).toEqual([
      'the chain of the audit is broken: 2 of 7 lines are unreadable or do not follow the line before them, the first is line 3 of control.1.jsonl',
    ]);
    expect(TermAuditDataSchema.parse(broken.data).chain?.broken).toBe(2);
    const unread = await run(audit(null));
    expect(unread.warnings).toEqual(['the chain of the audit was not checked: its files could not be read']);
  });

  it('says what a pause does', async () => {
    const result = await run(commands.pause);
    expect(TermPauseDataSchema.parse(result.data)).toEqual({ mode: 'paused' });
    expect(result.text?.join(' ')).toContain('every grant is revoked');
    expect(commands.pause.summary).not.toContain(`${CLI_NAME} `);
  });
});
