// `ops.termWork` (ADR 0119): the operations of a grant on sessions, behind `term new`, `prompt`, `wait`, `result`,
// `interrupt`, `kill` and `note`. Each checks the shape of what it was given before it looks for the app, so nothing is sent for
// a name or a token that cannot be one. What may be typed, when and where is decided by the app, never here.
//   - A wait is a loop of calls of at most 240 s up to the deadline. A session that was there and leaves the scope between two
//     calls has ended.
//   - A spawn whose prompt was not typed says so: the session stays and the caller sends the prompt again.
//   - A wait that fails after a session was started or a prompt typed is not thrown: the name and the token reach the caller.
import {
  CLI_NAME,
  CONTROL_LIMITS,
  IDEMPOTENCY_KEY_RE,
  McsError,
  PROMPT_TOKEN_RE,
  TERMINAL_NAME_RE,
  type ControlStateBrief,
  type ControlWaitResponse,
  type TermInterruptData,
  type TermKillData,
  type TermNewData,
  type TermNoteData,
  type TermPromptData,
  type TermResultData,
  type TermWaitData,
} from '@mcs/shared';

import type { ControlClient } from '../terminal-control/client.ts';
import { termClient, type TermDeps } from './term.ts';
import type { OpContext } from './workspace.ts';

export type WaitUntilState = 'ready' | 'blocked' | 'ended';

function usage(message: string, verb: string): McsError {
  return new McsError('USAGE', message, { hint: `${CLI_NAME} help term ${verb}` });
}

function assertName(name: string, verb: string): void {
  if (!TERMINAL_NAME_RE.test(name)) throw usage('that is not the name of a session', verb);
}

function assertToken(token: string, verb: string): void {
  if (!PROMPT_TOKEN_RE.test(token)) throw usage('that is not the token of a prompt', verb);
}

// ---- wait -----------------------------------------------------------------------------------------------------------------------

export interface WaitSessionInput {
  readonly name: string;
  readonly after?: string;
  readonly until?: readonly WaitUntilState[];
  /** The whole wait; 0 looks once. */
  readonly timeoutMs: number;
}

const GONE: ControlStateBrief = {
  readiness: 'ended',
  reason: null,
  lifecycle: null,
  rule: null,
  basis: null,
  confidence: null,
};

const isGone = (error: unknown): boolean =>
  error instanceof McsError && error.details?.['reason'] === 'terminal_not_found';

/** `seen`: the session answered a request just before, so that "no such session" from now on means that it ended. */
async function waitLoop(
  client: ControlClient,
  input: WaitSessionInput,
  now: () => number,
  seen: boolean,
): Promise<TermWaitData> {
  const { name, after, until, timeoutMs } = input;
  const startedAt = now();
  const deadline = startedAt + timeoutMs;
  let last: ControlWaitResponse | null = null;
  for (;;) {
    const call = Math.min(Math.max(deadline - now(), CONTROL_LIMITS.waitMinMs), CONTROL_LIMITS.waitMaxMs);
    try {
      last = await client.wait(name, {
        ...(after === undefined ? {} : { after }),
        ...(until === undefined ? {} : { until }),
        timeoutMs: call,
      });
    } catch (error) {
      if (!isGone(error) || (!seen && last === null)) throw error;
      return {
        name,
        outcome: 'ended',
        state: GONE,
        turn: last?.turn ?? after ?? null,
        evidence: [],
        elapsedMs: now() - startedAt,
      };
    }
    if (last.outcome !== 'timeout' || now() >= deadline) return { name, ...last, elapsedMs: now() - startedAt };
  }
}

interface WaitAfter {
  readonly wait: TermWaitData | null;
  /** The wait that failed after the delivery: the caller ends with its exit code. */
  readonly waitError: McsError | null;
}

const NOT_WAITED: WaitAfter = { wait: null, waitError: null };

/**
 * The `--wait` of `new` and `prompt`. A session was started or a prompt typed by now, so a refusal or a failure of the wait is
 * not thrown: it would read as "nothing happened", and the name and the token of the prompt would be lost.
 */
async function waitAfter(client: ControlClient, input: WaitSessionInput, now: () => number): Promise<WaitAfter> {
  try {
    return { wait: await waitLoop(client, input, now, true), waitError: null };
  } catch (error) {
    if (!(error instanceof McsError)) throw error;
    return { wait: null, waitError: error };
  }
}

/** The warning of such a wait. The message of the error is left out: it may say that nothing was sent, meaning the wait. */
function waitFailed(done: string, name: string, after: string | undefined, error: McsError): string {
  const reason = error.details?.['reason'];
  const why = typeof reason === 'string' ? reason : error.code;
  const again = after === undefined ? 'do not start another one' : 'do not send it again';
  const command = `${CLI_NAME} term wait ${name}${after === undefined ? '' : ` --after ${after}`}`;
  return `${done}. Only the wait failed (${why}): ${again}, wait with \`${command}\``;
}

export async function waitSession(ctx: OpContext, input: WaitSessionInput, deps: TermDeps = {}): Promise<TermWaitData> {
  assertName(input.name, 'wait');
  if (input.after !== undefined) assertToken(input.after, 'wait');
  const client = await termClient(ctx, deps);
  return waitLoop(client, input, () => ctx.clock.now(), false);
}

// ---- new ------------------------------------------------------------------------------------------------------------------------

export interface NewSessionInput {
  /** An absolute path; without one the only folder of the grant. */
  readonly folder?: string;
  readonly prompt?: string;
  /** Wait for the session to be ready again (after the prompt, when there is one). */
  readonly wait: boolean;
  readonly timeoutMs: number;
}

export interface NewSessionResult {
  readonly data: TermNewData;
  /** A prompt was asked for and the app typed nothing. */
  readonly notTyped: boolean;
  readonly warnings: readonly string[];
  readonly waitError: McsError | null;
}

export async function newSession(
  ctx: OpContext,
  input: NewSessionInput,
  deps: TermDeps = {},
): Promise<NewSessionResult> {
  const { folder, prompt, wait, timeoutMs } = input;
  const client = await termClient(ctx, deps);
  const spawned = await client.startSession({
    ...(folder === undefined ? {} : { folder }),
    ...(prompt === undefined ? {} : { prompt }),
  });
  const notTyped = prompt !== undefined && spawned.prompt === null;
  if (notTyped) {
    return {
      data: { ...spawned, wait: null },
      notTyped,
      warnings: [
        `the prompt was not typed. The session ${spawned.name} was started and stays: send it with \`${CLI_NAME} term prompt ${spawned.name}\``,
      ],
      waitError: null,
    };
  }
  const after = spawned.prompt?.token;
  const { wait: waited, waitError } = wait
    ? await waitAfter(client, { name: spawned.name, timeoutMs, ...(after === undefined ? {} : { after }) }, () =>
        ctx.clock.now(),
      )
    : NOT_WAITED;
  const done =
    after === undefined
      ? `the session ${spawned.name} was started`
      : `the prompt WAS sent and the session ${spawned.name} was started`;
  const warnings = waitError === null ? [] : [waitFailed(done, spawned.name, after, waitError)];
  return { data: { ...spawned, wait: waited }, notTyped, warnings, waitError };
}

// ---- the other operations -------------------------------------------------------------------------------------------------------

export interface PromptSessionInput {
  readonly name: string;
  readonly text: string;
  readonly key?: string;
  readonly wait: boolean;
  readonly timeoutMs: number;
}

export interface PromptSessionResult {
  readonly data: TermPromptData;
  readonly warnings: readonly string[];
  readonly waitError: McsError | null;
}

export async function promptSession(
  ctx: OpContext,
  input: PromptSessionInput,
  deps: TermDeps = {},
): Promise<PromptSessionResult> {
  const { name, text, key, wait, timeoutMs } = input;
  assertName(name, 'prompt');
  if (key !== undefined && !IDEMPOTENCY_KEY_RE.test(key)) {
    throw usage('--key is 1 to 64 letters, digits, - or _', 'prompt');
  }
  const client = await termClient(ctx, deps);
  const sent = await client.prompt(name, { text, ...(key === undefined ? {} : { key }) });
  const { wait: waited, waitError } = wait
    ? await waitAfter(client, { name, timeoutMs, after: sent.token }, () => ctx.clock.now())
    : NOT_WAITED;
  const warnings =
    waitError === null ? [] : [waitFailed(`the prompt WAS sent to ${name}`, name, sent.token, waitError)];
  return { data: { name, ...sent, wait: waited }, warnings, waitError };
}

export async function sessionResult(
  ctx: OpContext,
  input: { readonly name: string; readonly turn?: string },
  deps: TermDeps = {},
): Promise<TermResultData> {
  const turn = input.turn ?? 'last';
  assertName(input.name, 'result');
  if (turn !== 'last') assertToken(turn, 'result');
  const client = await termClient(ctx, deps);
  return { name: input.name, ...(await client.result(input.name, turn)) };
}

export async function interruptSession(
  ctx: OpContext,
  input: { readonly name: string },
  deps: TermDeps = {},
): Promise<TermInterruptData> {
  assertName(input.name, 'interrupt');
  return (await termClient(ctx, deps)).interrupt(input.name);
}

export async function killSession(
  ctx: OpContext,
  input: { readonly name: string },
  deps: TermDeps = {},
): Promise<TermKillData> {
  assertName(input.name, 'kill');
  return (await termClient(ctx, deps)).kill(input.name);
}

export async function noteSession(
  ctx: OpContext,
  input: { readonly name: string; readonly text: string; readonly ttlSeconds?: number },
  deps: TermDeps = {},
): Promise<TermNoteData> {
  const { name, text, ttlSeconds } = input;
  assertName(name, 'note');
  return (await termClient(ctx, deps)).note(name, { text, ...(ttlSeconds === undefined ? {} : { ttlSeconds }) });
}
