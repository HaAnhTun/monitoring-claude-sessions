// `term new`, `prompt`, `wait`, `result`, `interrupt`, `kill` and `note` (ADR 0119): the typed operations of a grant from a
// shell. All act on the app only and need the bearer of a grant in `CAW_GRANT`. Option tables, the reading of a prompt and
// rendering; the operations are `ops.termWork` of the engine, and every rule about what may be typed is the app's. The exit
// code says how a wait ended (0 ready, 20 blocked, 4 timeout, 5 ended, 23 replaced); a wait that fails after something was
// delivered keeps the data and takes the exit code of the failure. The answer of a session is transcript
// text: it is printed below a line that says it is untrusted.
import path from 'node:path';

import { opsTermWork, type WaitUntilState } from '@mcs/engine';
import {
  CLI_NAME,
  CONTROL_LIMITS,
  CONTROL_WAIT_UNTILS,
  McsError,
  TERM_WAIT_EXIT_CODES,
  cliExitCode,
  parseDuration,
  type ControlReadiness,
  type TermNewData,
  type TermResultData,
  type TermWaitData,
} from '@mcs/shared';

import { readPromptFile, readPromptStdin } from '../io/stdin.ts';
import type { CommandContext, CommandDefinition, CommandResult, OptionSpec } from '../main.ts';
import { cell } from './sessions-list.ts';
import { TERM_COMMAND, readinessText } from './term.ts';

export const TERM_WAIT_TIMEOUT_DEFAULT_MS = 30 * 60_000;
export const TERM_WAIT_TIMEOUT_MAX_MS = 24 * 60 * 60_000;

/** The exit code of a new session whose prompt was not typed, by what the session is. A ready one was in use. */
const NOT_TYPED_EXIT_CODES = {
  ready: 25,
  busy: 25,
  blocked: TERM_WAIT_EXIT_CODES.blocked,
  not_observable: 24,
  ended: TERM_WAIT_EXIT_CODES.ended,
} as const satisfies Readonly<Record<ControlReadiness, number>>;

const WAIT_OPTION: OptionSpec = {
  type: 'boolean',
  description: 'then wait until the session is ready, blocked or ended',
};

const TIMEOUT_OPTION: OptionSpec = {
  type: 'string',
  valueName: 'DURATION',
  description: 'how long to wait: 45, 45s, 30m, 2h, up to 24h (default 30m); 0 checks once',
};

function usage(command: string, message: string): McsError {
  return new McsError('USAGE', message, { hint: `${CLI_NAME} help ${command}` });
}

function argument(ctx: CommandContext, index: number, command: string, what: string): string {
  const value = ctx.args.positionals[index];
  if (value === undefined) throw usage(command, `${command} needs ${what}`);
  return value;
}

function durationMs(text: string, command: string, flag: string, maxMs: number): number {
  const ms = parseDuration(text, maxMs);
  if (ms === null) {
    throw usage(
      command,
      `${flag} expects a duration such as 45, 45s, 30m or 2h, at most ${String(maxMs / 3_600_000)}h`,
    );
  }
  return ms;
}

function timeoutMsOf(ctx: CommandContext, command: string): number {
  const text = ctx.args.string('timeout');
  return text === undefined
    ? TERM_WAIT_TIMEOUT_DEFAULT_MS
    : durationMs(text, command, '--timeout', TERM_WAIT_TIMEOUT_MAX_MS);
}

/** `--wait` and its `--timeout`, which means nothing without it. */
function waitOf(ctx: CommandContext, command: string): { wait: boolean; timeoutMs: number } {
  const wait = ctx.args.flag('wait');
  if (!wait && ctx.args.string('timeout') !== undefined) throw usage(command, '--timeout needs --wait');
  return { wait, timeoutMs: timeoutMsOf(ctx, command) };
}

function untilOf(ctx: CommandContext): WaitUntilState[] | undefined {
  const text = ctx.args.string('until');
  if (text === undefined) return undefined;
  return text.split(',').map((word) => {
    const found = CONTROL_WAIT_UNTILS.find((value) => value === word.trim());
    if (found === undefined) throw usage('term wait', `--until is a list of ${CONTROL_WAIT_UNTILS.join(', ')}`);
    return found;
  });
}

// ---- rendering ------------------------------------------------------------------------------------------------------------------

export function waitLines(wait: TermWaitData): string[] {
  const parts = [`${wait.outcome}: ${wait.name}`, `state ${readinessText(wait.state)}`];
  if (wait.turn !== null) parts.push(`turn ${wait.turn}`);
  parts.push(`waited ${String(Math.round(wait.elapsedMs / 1000))}s`);
  return [parts.join(', '), ...wait.evidence.map((text) => `  ${cell(text, 200)}`)];
}

/** The exit code of a wait as a result field; `ready` leaves it out. */
function exitOf(wait: TermWaitData | null): Pick<CommandResult, 'exitCode'> {
  if (wait === null || wait.outcome === 'ready') return {};
  return { exitCode: TERM_WAIT_EXIT_CODES[wait.outcome] };
}

/** The exit code of a wait that failed after the delivery: that of its error. */
function exitOfFailure(error: McsError): Pick<CommandResult, 'exitCode'> {
  const code = cliExitCode(error.code);
  // 2 and 3 are of a command line and of a stop, which no wait is
  return { exitCode: code === 2 || code === 3 ? 1 : code };
}

export function newLines(data: TermNewData): string[] {
  const lines = [`started ${data.name} in ${cell(data.folder, 64)}: ${readinessText(data.state)}`];
  if (data.prompt !== null) lines.push(`prompt sent: ${data.prompt.token}`);
  return [...lines, ...(data.wait === null ? [] : waitLines(data.wait))];
}

export function resultLines(data: TermResultData): string[] {
  const facts = [
    data.turn === null ? 'last turn' : `turn ${data.turn}`,
    data.complete ? 'complete' : 'not complete',
    `${String(data.toolCalls)} tool calls`,
    `${String(data.errors)} errors`,
    ...(data.truncated ? ['truncated'] : []),
  ];
  // the text is written as it is: the terminal module escapes what could act on the screen
  return [`--- untrusted transcript text of ${data.name} (${facts.join(', ')}) ---`, data.text];
}

// ---- the commands ---------------------------------------------------------------------------------------------------------------

export interface PromptInputs {
  readonly stdin: () => Promise<string>;
}

export function makeCommands(
  ops: typeof opsTermWork = opsTermWork,
  inputs: PromptInputs = { stdin: readPromptStdin },
): Record<'create' | 'prompt' | 'wait' | 'result' | 'interrupt' | 'kill' | 'note', CommandDefinition> {
  const textOf = (value: string): Promise<string> => (value === '-' ? inputs.stdin() : Promise.resolve(value));
  return {
    create: {
      ...TERM_COMMAND,
      name: 'term new',
      summary: 'start a session in a folder of the grant, with an optional first prompt',
      synopsis: '[FOLDER] [--prompt TEXT|- | --prompt-file FILE] [--wait] [--timeout DURATION]',
      positionals: { max: 1 },
      options: {
        prompt: {
          type: 'string',
          valueName: 'TEXT',
          conflictsWith: ['prompt-file'],
          description: `the first prompt, or - to read it from stdin (at most ${String(CONTROL_LIMITS.promptMaxBytes)} bytes)`,
        },
        'prompt-file': { type: 'string', valueName: 'FILE', description: 'read the first prompt from a file' },
        wait: WAIT_OPTION,
        timeout: TIMEOUT_OPTION,
      },
      async run(ctx) {
        const waiting = waitOf(ctx, 'term new');
        const folder = ctx.args.positionals[0];
        const typed = ctx.args.string('prompt');
        const file = ctx.args.string('prompt-file');
        const prompt =
          typed !== undefined ? await textOf(typed) : file !== undefined ? await readPromptFile(file) : undefined;
        const { data, notTyped, warnings, waitError } = await ops.newSession(ctx.op, {
          ...(folder === undefined ? {} : { folder: path.resolve(folder) }),
          ...(prompt === undefined ? {} : { prompt }),
          ...waiting,
        });
        return {
          data,
          text: newLines(data),
          warnings,
          ...(notTyped
            ? { exitCode: NOT_TYPED_EXIT_CODES[data.state.readiness] }
            : waitError === null
              ? exitOf(data.wait)
              : exitOfFailure(waitError)),
        };
      },
    },
    prompt: {
      ...TERM_COMMAND,
      name: 'term prompt',
      summary: 'type one prompt into a session that is ready; never into a dialog or a running turn',
      synopsis: 'NAME TEXT|- [--key KEY] [--wait] [--timeout DURATION]',
      positionals: { max: 2 },
      options: {
        key: {
          type: 'string',
          valueName: 'KEY',
          description: 'the same key again within ten minutes types nothing and answers the first result',
        },
        wait: WAIT_OPTION,
        timeout: TIMEOUT_OPTION,
      },
      async run(ctx) {
        const name = argument(ctx, 0, 'term prompt', 'NAME');
        const typed = argument(ctx, 1, 'term prompt', 'TEXT, or - to read it from stdin');
        const waiting = waitOf(ctx, 'term prompt');
        const key = ctx.args.string('key');
        const { data, warnings, waitError } = await ops.promptSession(ctx.op, {
          name,
          text: await textOf(typed),
          ...(key === undefined ? {} : { key }),
          ...waiting,
        });
        const sent = data.duplicate
          ? `already sent ${data.token} to ${data.name}: nothing was typed again`
          : `sent ${data.token} to ${data.name}`;
        return {
          data,
          text: [sent, ...(data.wait === null ? [] : waitLines(data.wait))],
          warnings,
          ...(waitError === null ? exitOf(data.wait) : exitOfFailure(waitError)),
        };
      },
    },
    wait: {
      ...TERM_COMMAND,
      name: 'term wait',
      summary: 'wait until a session is ready, blocked or ended (exit 0, 20, 5; 4 timeout, 23 replaced)',
      synopsis: `NAME [--until ${CONTROL_WAIT_UNTILS.join(',')}] [--after TOKEN] [--timeout DURATION]`,
      positionals: { max: 1 },
      options: {
        until: {
          type: 'string',
          valueName: 'LIST',
          description: `what ends the wait, comma separated (default ${CONTROL_WAIT_UNTILS.join(',')})`,
        },
        after: {
          type: 'string',
          valueName: 'TOKEN',
          description: 'the token of a prompt: ready then counts only for the turn of that prompt',
        },
        timeout: TIMEOUT_OPTION,
      },
      async run(ctx) {
        const name = argument(ctx, 0, 'term wait', 'NAME');
        const until = untilOf(ctx);
        const after = ctx.args.string('after');
        const data = await ops.waitSession(ctx.op, {
          name,
          ...(until === undefined ? {} : { until }),
          ...(after === undefined ? {} : { after }),
          timeoutMs: timeoutMsOf(ctx, 'term wait'),
        });
        return { data, text: waitLines(data), ...exitOf(data) };
      },
    },
    result: {
      ...TERM_COMMAND,
      name: 'term result',
      summary: 'show the answer of one turn, read from the transcript (untrusted text)',
      synopsis: 'NAME [--turn TOKEN|last]',
      positionals: { max: 1 },
      options: { turn: { type: 'string', valueName: 'TOKEN', description: 'the token of a prompt (default: last)' } },
      async run(ctx) {
        const name = argument(ctx, 0, 'term result', 'NAME');
        const turn = ctx.args.string('turn');
        const data = await ops.sessionResult(ctx.op, { name, ...(turn === undefined ? {} : { turn }) });
        return { data, text: resultLines(data) };
      },
    },
    interrupt: {
      ...TERM_COMMAND,
      name: 'term interrupt',
      summary: 'interrupt the running turn of a session; nothing is sent at a dialog or to an idle one',
      synopsis: 'NAME',
      positionals: { max: 1 },
      options: {},
      async run(ctx) {
        const name = argument(ctx, 0, 'term interrupt', 'NAME');
        const data = await ops.interruptSession(ctx.op, { name });
        const text = data.sent ? `interrupted ${data.name}` : `${data.name} had no turn running: nothing was sent`;
        return { data, text: [text] };
      },
    },
    kill: {
      ...TERM_COMMAND,
      name: 'term kill',
      summary: 'end a session that this grant started',
      synopsis: 'NAME',
      positionals: { max: 1 },
      options: {},
      async run(ctx) {
        const name = argument(ctx, 0, 'term kill', 'NAME');
        const data = await ops.killSession(ctx.op, { name });
        return { data, text: [`ended ${data.name}`] };
      },
    },
    note: {
      ...TERM_COMMAND,
      name: 'term note',
      summary: 'put a short note on a session row, shown in the app as untrusted text',
      synopsis: 'TEXT --name NAME [--ttl DURATION]',
      positionals: { max: 1 },
      options: {
        name: { type: 'string', valueName: 'NAME', description: 'the session' },
        ttl: { type: 'string', valueName: 'DURATION', description: 'how long the note stays (default 30m, up to 4h)' },
      },
      async run(ctx) {
        const text = argument(ctx, 0, 'term note', 'TEXT');
        const name = ctx.args.string('name');
        if (name === undefined) throw usage('term note', 'term note needs --name NAME');
        const ttl = ctx.args.string('ttl');
        const maxSeconds = CONTROL_LIMITS.noteTtlSeconds.max;
        const ttlMs = ttl === undefined ? undefined : durationMs(ttl, 'term note', '--ttl', maxSeconds * 1000);
        if (ttlMs === 0) throw usage('term note', '--ttl is at least one second');
        const data = await ops.noteSession(ctx.op, {
          name,
          text,
          ...(ttlMs === undefined ? {} : { ttlSeconds: ttlMs / 1000 }),
        });
        return { data, text: [`note on ${data.name} until ${data.expiresAt}`] };
      },
    },
  };
}

const COMMANDS = makeCommands();

export const newCommand: CommandDefinition = COMMANDS.create;
export const promptCommand: CommandDefinition = COMMANDS.prompt;
export const waitCommand: CommandDefinition = COMMANDS.wait;
export const resultCommand: CommandDefinition = COMMANDS.result;
export const interruptCommand: CommandDefinition = COMMANDS.interrupt;
export const killCommand: CommandDefinition = COMMANDS.kill;
export const noteCommand: CommandDefinition = COMMANDS.note;
