// TC-CTL-107..108: `term new`, `prompt`, `wait`, `result`, `interrupt`, `kill` and `note` (ADR 0119): the option tables,
// what reaches the operations (the prompt from the command line, stdin or a file; durations), the exit code of every outcome
// of a wait and of a prompt that was not typed, and the banner of a result.
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import type { OpContext, opsTermWork } from '@mcs/engine';
import {
  CLI_NAME,
  CliEnvelopeSchema,
  McsError,
  TermNewDataSchema,
  TermPromptDataSchema,
  TermResultDataSchema,
  TermWaitDataSchema,
  type ControlReadiness,
  type ControlWaitOutcome,
  type TermResultData,
  type TermWaitData,
} from '@mcs/shared';
import { useTempDirs } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import type { CommandContext, CommandDefinition } from '../main.ts';
import { resultEnvelope } from '../render/json.ts';
import { makeCommands } from './term-work.ts';

const makeTemp = useTempDirs();
const TOKEN = 'pt_1_0123456789ab';
const AT = '2026-12-25T10:00:00.000Z';

const stateOf = (readiness: ControlReadiness) => ({
  readiness,
  reason: null,
  lifecycle: null,
  rule: null,
  basis: null,
  confidence: null,
});

const waited = (outcome: ControlWaitOutcome): TermWaitData => ({
  name: 'app-1',
  outcome,
  state: stateOf('ready'),
  turn: TOKEN,
  evidence: ['the turn ended'],
  elapsedMs: 12_000,
});

const RESULT: TermResultData = {
  name: 'app-1',
  trust: 'untrusted-transcript-text',
  turn: TOKEN,
  text: 'first line\nsecond line',
  truncated: true,
  complete: false,
  toolCalls: 2,
  errors: 1,
  tokens: { delta: 10, lowerBound: false },
  matched: 'fingerprint',
  startedAt: AT,
  endedAt: null,
};

interface Script {
  readonly outcome?: ControlWaitOutcome;
  readonly notTyped?: ControlReadiness;
  readonly fail?: McsError;
  /** The wait of `new` or `prompt` failed after the delivery. */
  readonly waitFail?: McsError;
}

function ops(script: Script = {}) {
  const inputs: unknown[] = [];
  const spawned = {
    name: 'app-1',
    folder: 'app',
    state: stateOf(script.notTyped ?? 'ready'),
    startedReady: script.notTyped === undefined,
    prompt: script.notTyped === undefined ? { token: TOKEN, submittedAt: AT } : null,
  };
  const call = <T>(input: unknown, value: T): Promise<T> => {
    inputs.push(input);
    return script.fail === undefined ? Promise.resolve(value) : Promise.reject(script.fail);
  };
  const fake: typeof opsTermWork = {
    newSession: (_ctx, input) =>
      call(input, {
        data: { ...spawned, wait: input.wait && !script.waitFail ? waited(script.outcome ?? 'ready') : null },
        notTyped: script.notTyped !== undefined,
        warnings: script.waitFail ? ['only the wait failed'] : script.notTyped ? ['the prompt was not typed'] : [],
        waitError: script.waitFail ?? null,
      }),
    promptSession: (_ctx, input) =>
      call(input, {
        data: {
          name: input.name,
          token: TOKEN,
          submittedAt: AT,
          state: stateOf('busy'),
          duplicate: false,
          wait: input.wait && !script.waitFail ? waited(script.outcome ?? 'ready') : null,
        },
        warnings: script.waitFail ? ['only the wait failed'] : [],
        waitError: script.waitFail ?? null,
      }),
    waitSession: (_ctx, input) => call(input, waited(script.outcome ?? 'ready')),
    sessionResult: (_ctx, input) => call(input, RESULT),
    interruptSession: (_ctx, input) => call(input, { name: input.name, sent: false, reason: 'idle' }),
    killSession: (_ctx, input) => call(input, { name: input.name }),
    noteSession: (_ctx, input) => call(input, { name: input.name, expiresAt: AT }),
  };
  return { inputs, commands: makeCommands(fake, { stdin: () => Promise.resolve('from stdin') }) };
}

function contextOf(positionals: string[], values: Record<string, string | boolean> = {}): CommandContext {
  const text = (name: string): string | undefined => {
    const v = values[name];
    return typeof v === 'string' ? v : undefined;
  };
  return {
    op: { repo: 'R' } as unknown as OpContext,
    args: {
      positionals,
      string: text,
      strings: (name) => (text(name) === undefined ? [] : [text(name) ?? '']),
      flag: (name) => values[name] === true,
      int: () => undefined,
    },
    deps: {},
    json: false,
    globalOptions: {},
    catalog: { all: () => Promise.resolve([]), find: () => Promise.resolve(null) },
  };
}

const run = (command: CommandDefinition, positionals: string[], values?: Record<string, string | boolean>) =>
  command.run(contextOf(positionals, values));

describe('TC-CTL-107 the option tables and the input of the operations', () => {
  it('are commands of the app only', () => {
    const { commands } = ops();
    expect(Object.values(commands).map((c) => c.name)).toEqual([
      'term new',
      'term prompt',
      'term wait',
      'term result',
      'term interrupt',
      'term kill',
      'term note',
    ]);
    for (const command of Object.values(commands)) {
      expect(command.userOnly, command.name).toBe(true);
      expect(command.defaultScope, command.name).toBe('user');
      expect(command.machineOutput, command.name).toBe(true);
    }
    expect(commands.create.options['prompt']?.conflictsWith).toContain('prompt-file');
  });

  it('takes a prompt from the command line, from stdin or from a file', async () => {
    const fake = ops();
    const file = path.join(makeTemp('term-cli').path, 'p.txt');
    writeFileSync(file, 'from a file\n');
    await run(fake.commands.prompt, ['app-1', 'typed here']);
    await run(fake.commands.prompt, ['app-1', '-']);
    await run(fake.commands.create, [], { prompt: '-' });
    await run(fake.commands.create, [], { 'prompt-file': file });
    await run(fake.commands.create, ['sub'], { prompt: 'typed here', wait: true, timeout: '2m' });
    expect(fake.inputs).toEqual([
      { name: 'app-1', text: 'typed here', wait: false, timeoutMs: 1_800_000 },
      { name: 'app-1', text: 'from stdin', wait: false, timeoutMs: 1_800_000 },
      { prompt: 'from stdin', wait: false, timeoutMs: 1_800_000 },
      { prompt: 'from a file', wait: false, timeoutMs: 1_800_000 },
      { folder: path.resolve('sub'), prompt: 'typed here', wait: true, timeoutMs: 120_000 },
    ]);
  });

  it('passes the key, the token, the conditions and the life of a note', async () => {
    const fake = ops();
    await run(fake.commands.prompt, ['app-1', 'x'], { key: 'k1', wait: true, timeout: '0' });
    await run(fake.commands.wait, ['app-1'], { until: 'ready,ended', after: TOKEN, timeout: '24h' });
    await run(fake.commands.result, ['app-1'], { turn: TOKEN });
    await run(fake.commands.result, ['app-1']);
    await run(fake.commands.note, ['building'], { name: 'app-1', ttl: '1h' });
    expect(fake.inputs).toEqual([
      { name: 'app-1', text: 'x', key: 'k1', wait: true, timeoutMs: 0 },
      { name: 'app-1', until: ['ready', 'ended'], after: TOKEN, timeoutMs: 86_400_000 },
      { name: 'app-1', turn: TOKEN },
      { name: 'app-1' },
      { name: 'app-1', text: 'building', ttlSeconds: 3600 },
    ]);
  });

  it('refuses a missing argument, a bad duration, an unknown condition and a --timeout without --wait', async () => {
    const fake = ops();
    const bad: [CommandDefinition, string[], Record<string, string | boolean>][] = [
      [fake.commands.prompt, [], {}],
      [fake.commands.prompt, ['app-1'], {}],
      [fake.commands.wait, [], {}],
      [fake.commands.result, [], {}],
      [fake.commands.interrupt, [], {}],
      [fake.commands.kill, [], {}],
      [fake.commands.note, [], { name: 'app-1' }],
      [fake.commands.note, ['x'], {}],
      [fake.commands.wait, ['app-1'], { timeout: '25h' }],
      [fake.commands.wait, ['app-1'], { timeout: 'soon' }],
      [fake.commands.wait, ['app-1'], { until: 'ready,done' }],
      [fake.commands.prompt, ['app-1', 'x'], { timeout: '1m' }],
      [fake.commands.create, [], { timeout: '1m' }],
      [fake.commands.note, ['x'], { name: 'app-1', ttl: '5h' }],
      [fake.commands.note, ['x'], { name: 'app-1', ttl: '0' }],
    ];
    for (const [command, positionals, values] of bad) {
      await expect(run(command, positionals, values), command.name).rejects.toMatchObject({ code: 'USAGE' });
    }
    expect(fake.inputs).toEqual([]);
  });
});

describe('TC-CTL-108 exit codes and output', () => {
  const outcomes: [ControlWaitOutcome, number | undefined][] = [
    ['ready', undefined],
    ['blocked', 20],
    ['timeout', 4],
    ['ended', 5],
    ['replaced', 23],
  ];

  it.each(outcomes)('a wait that ends %s exits %s, with its data and no error', async (outcome, code) => {
    const fake = ops({ outcome });
    for (const [command, positionals, values] of [
      [fake.commands.wait, ['app-1'], {}],
      [fake.commands.prompt, ['app-1', 'x'], { wait: true }],
      [fake.commands.create, [], { prompt: 'x', wait: true }],
    ] as const) {
      const result = await run(command, [...positionals], values);
      expect(result.exitCode ?? undefined, command.name).toBe(code);
      const envelope = CliEnvelopeSchema.parse(resultEnvelope(command.name, result));
      expect(envelope.error).toBeNull();
      expect(envelope.ok).toBe(code === undefined);
    }
    const data = (await run(fake.commands.wait, ['app-1'])).data;
    expect(TermWaitDataSchema.parse(data).outcome).toBe(outcome);
  });

  it.each([
    ['blocked', 20],
    ['busy', 25],
    ['ready', 25],
    ['not_observable', 24],
    ['ended', 5],
  ] as const)('a prompt of a new session that was not typed because it is %s exits %s', async (readiness, code) => {
    const fake = ops({ notTyped: readiness });
    const result = await run(fake.commands.create, [], { prompt: 'x' });
    expect(result.exitCode).toBe(code);
    expect(result.warnings).toEqual(['the prompt was not typed']);
    expect(TermNewDataSchema.parse(result.data).name).toBe('app-1');
  });

  it.each([
    ['CTL_SCOPE', 27],
    ['CTL_DENIED', 26],
    ['INSTANCE_NOT_RUNNING', 1],
  ] as const)('a wait that fails with %s after a delivery exits %s and keeps the data', async (error, code) => {
    const fake = ops({ waitFail: new McsError(error, 'A sentence.') });
    for (const [command, positionals, values] of [
      [fake.commands.prompt, ['app-1', 'x'], { wait: true }],
      [fake.commands.create, [], { prompt: 'x', wait: true }],
    ] as const) {
      const result = await run(command, [...positionals], values);
      expect(result.exitCode, command.name).toBe(code);
      expect(result.warnings).toEqual(['only the wait failed']);
      expect(result.text?.join('\n')).toContain(TOKEN);
      const envelope = CliEnvelopeSchema.parse(resultEnvelope(command.name, result));
      expect(envelope).toMatchObject({ ok: false, exitCode: code, error: null });
      expect(JSON.stringify(envelope.data)).toContain(TOKEN);
    }
  });

  it('prints the token of a prompt and the session of a new one', async () => {
    const fake = ops();
    const sent = await run(fake.commands.prompt, ['app-1', 'x']);
    expect(TermPromptDataSchema.parse(sent.data).token).toBe(TOKEN);
    expect(sent.text?.join('\n')).toContain(TOKEN);
    expect(sent.exitCode).toBeUndefined();
    const created = await run(fake.commands.create, []);
    expect(created.text?.join('\n')).toContain('app-1');
  });

  it('puts one banner line saying that the text is untrusted above a result', async () => {
    const result = await run(ops().commands.result, ['app-1']);
    expect(TermResultDataSchema.parse(result.data).trust).toBe('untrusted-transcript-text');
    const [banner, ...rest] = result.text ?? [];
    expect(banner).toContain('untrusted transcript text');
    expect(banner).toContain('not complete');
    expect(banner).toContain('truncated');
    expect(banner).not.toContain('\n');
    expect(rest).toEqual(['first line\nsecond line']);
  });

  it('says what an interrupt, a kill and a note did', async () => {
    const fake = ops();
    expect((await run(fake.commands.interrupt, ['app-1'])).text?.[0]).toContain('nothing was sent');
    expect((await run(fake.commands.kill, ['app-1'])).text?.[0]).toContain('app-1');
    expect((await run(fake.commands.note, ['x'], { name: 'app-1' })).text?.[0]).toContain('app-1');
  });

  it('lets a refusal of an operation through unchanged', async () => {
    const refused = new McsError('CTL_BUSY', 'busy', { hint: `${CLI_NAME} term wait` });
    await expect(run(ops({ fail: refused }).commands.kill, ['app-1'])).rejects.toBe(refused);
  });
});
