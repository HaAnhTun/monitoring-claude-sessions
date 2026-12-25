// The program side of agent control (ADR 0116, 0119): the credential of `term` and the HTTP client of the nine operations of a
// grant. The credential is the bearer of a script grant in `CAW_GRANT`, which a person created in the app window; there is no
// other way to get one and no other variable is read. The bearer lives in the memory of this process: it is sent to
// `127.0.0.1` only, it is never printed, logged or put into an error, and an answer that repeats it has it replaced.
//
// A request carries no `Origin` and no cookie: the grant guard of the server refuses a request that a browser could have made.
// A refusal becomes the CLI code of its API code (`TERM_API_ERROR_CLI_CODES`). A request that may have typed something and got
// no answer that can be read is `CTL_STALLED`, never an ordinary failure: the caller looks before it sends again.
import { request } from 'node:http';

import {
  CLI_NAME,
  CONTROL_BEARER_RE,
  ErrorEnvelopeSchema,
  McsError,
  TERM_API_ERROR_CLI_CODES,
  routes,
  type CliErrorCode,
  type ControlKillResponseSchema,
  type ControlNoteBody,
  type ControlPromptBody,
  type ControlPromptResponse,
  type ControlResultResponse,
  type ControlSpawnBody,
  type ControlSpawnResponse,
  type ControlWaitResponse,
  type ControlWhoamiResponseSchema,
  type ControlSessionsResponseSchema,
  type ControlInterruptResponseSchema,
  type ControlNoteResponseSchema,
  type ErrorEnvelope,
  type RouteId,
} from '@mcs/shared';
import type { EnvLike } from '@mcs/shared/protocol';
import type { z } from 'zod';

import { isLoopbackBase } from '../ops/probe.ts';

// ---- the credential -------------------------------------------------------------------------------------------------------

export const GRANT_VARIABLE = 'CAW_GRANT';

const GRANT_HINT = `create a grant in the app window (Agent control) and set ${GRANT_VARIABLE} to its bearer (${CLI_NAME} help term ls)`;

/** The bearer of the grant of this shell, or `null` without one. A value that is no bearer is a usage error that hides it. */
export function grantOfEnv(env: EnvLike): string | null {
  const value = env['CAW_GRANT'];
  if (value === undefined || value === '') return null;
  if (!CONTROL_BEARER_RE.test(value)) {
    throw new McsError('USAGE', `${GRANT_VARIABLE} is not the bearer of a grant`, { hint: GRANT_HINT });
  }
  return value;
}

export function requireGrant(env: EnvLike): string {
  const bearer = grantOfEnv(env);
  if (bearer === null) {
    throw new McsError('USAGE', `this command needs a grant: ${GRANT_VARIABLE} is not set`, { hint: GRANT_HINT });
  }
  return bearer;
}

// ---- the transport ----------------------------------------------------------------------------------------------------------

export interface ControlHttpCall {
  readonly port: number;
  readonly method: 'GET' | 'POST';
  /** The path with its query. */
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
  readonly timeoutMs: number;
}

/** `refused`: nothing listens, so nothing was sent. Every other failure may have happened after the request arrived. */
export type ControlHttpAttempt =
  | { readonly ok: true; readonly status: number; readonly body: string }
  | { readonly ok: false; readonly reason: 'refused' | 'timeout' | 'too-large' | 'error' };

export type ControlTransport = (call: ControlHttpCall) => Promise<ControlHttpAttempt>;

const BODY_MAX_BYTES = 4 * 1024 * 1024;

/** One request on a fresh connection to `127.0.0.1`. Never rejects. */
export const controlHttp: ControlTransport = (call) =>
  new Promise((resolve) => {
    let settled = false;
    const finish = (attempt: ControlHttpAttempt): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      resolve(attempt);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, reason: 'timeout' });
    }, call.timeoutMs);
    const req = request(
      {
        host: '127.0.0.1',
        port: call.port,
        path: call.path,
        method: call.method,
        agent: false,
        headers: {
          ...call.headers,
          ...(call.body === null ? {} : { 'Content-Length': String(Buffer.byteLength(call.body)) }),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > BODY_MAX_BYTES) finish({ ok: false, reason: 'too-large' });
          else chunks.push(chunk);
        });
        res.on('end', () => {
          finish({ ok: true, status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
        });
        res.on('error', () => {
          finish({ ok: false, reason: 'error' });
        });
      },
    );
    req.on('error', (error) => {
      finish({ ok: false, reason: 'code' in error && error.code === 'ECONNREFUSED' ? 'refused' : 'error' });
    });
    req.end(call.body ?? undefined);
  });

// ---- what a refusal says ----------------------------------------------------------------------------------------------------

const HINTS: Readonly<Partial<Record<string, string>>> = {
  control_disabled: 'a person turns agent control on in the app window and creates a new grant',
  grant_required: GRANT_HINT,
  grant_scope: `the grant does not cover this: see \`${CLI_NAME} term status\``,
  terminal_not_found: `list the sessions of this grant with \`${CLI_NAME} term ls\``,
  session_busy: `try again later, or wait with \`${CLI_NAME} term wait NAME --until ready\``,
  session_blocked: 'a person has to answer the dialog in the app window',
  human_active: 'a person is using the session: try again in a few seconds',
  taken_over: 'a person took the session back: no grant can use it',
  not_observable: 'the monitor cannot tell: look at the session in the app window',
  prompt_stalled: `it may have been delivered: read the session (\`${CLI_NAME} term wait\`, \`${CLI_NAME} term result\`) before you send it again`,
  interrupt_stalled: `look at the session (\`${CLI_NAME} term ls\`) before you try again`,
};

const ISSUE_HINTS: Readonly<Partial<Record<string, string>>> = {
  leading_mode: 'a prompt cannot start with / ! # or &: the program would run it instead of reading it',
  unsent_input: 'text may stand unsent in the input box of the session: a person sends or clears it',
};

/** Where the file of a `settings.*` place is. It spells no file name: SEC-24 keeps those in the launch safety. */
const SETTINGS_PLACES =
  'settings.user is your own settings file; settings.project and settings.local are the shared and the local settings file in .claude of the folder of the session';
const REPAIR_HINT = `a person repairs the named settings file and creates a new grant (${SETTINGS_PLACES})`;
const HOOKS_FLAG_HINT =
  'a person takes --bare and --safe-mode out of terminal.args, restarts the app and creates a new grant';

/** What a person changes after `spawn_launch_unsafe`, by cause. The words are read for that code only. */
const LAUNCH_HINTS: Readonly<Partial<Record<string, string>>> = {
  permissive_mode: `a person sets \`manual\` or \`plan\` as permissions.defaultMode in the named settings file and creates a new grant (${SETTINGS_PLACES})`,
  unreadable: REPAIR_HINT,
  invalid: REPAIR_HINT,
  permissive_flag: 'a person takes the permissive flag out of terminal.args, restarts the app and creates a new grant',
  no_mode: 'a person names `manual` or `plan` as permissions.defaultMode in the user settings and creates a new grant',
  hooks_disabled: `a person removes disableAllHooks from the named settings file and creates a new grant (${SETTINGS_PLACES})`,
  bare_flag: HOOKS_FLAG_HINT,
  safe_mode_flag: HOOKS_FLAG_HINT,
};

function refusalOf(envelope: ErrorEnvelope, status: number): McsError {
  const { code, message, details } = envelope.error;
  const known: Readonly<Partial<Record<string, CliErrorCode>>> = TERM_API_ERROR_CLI_CODES;
  const issues = (details ?? []).map(({ path, issue }) => `${path}: ${issue}`);
  const byIssue = code === 'spawn_launch_unsafe' ? LAUNCH_HINTS : ISSUE_HINTS;
  const hint = details?.map((detail) => byIssue[detail.issue]).find((found) => found !== undefined) ?? HINTS[code];
  return new McsError(known[code] ?? 'API_ERROR', issues.length === 0 ? message : `${message} (${issues.join('; ')})`, {
    ...(hint === undefined ? {} : { hint }),
    details: { reason: code, status, ...(issues.length === 0 ? {} : { issues }) },
  });
}

function jsonOf(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}

/** The request may have arrived and typed: the caller looks before it sends again. */
function lost(delivers: boolean, message: string, reason: string): McsError {
  return delivers
    ? new McsError('CTL_STALLED', `${message}: it may or may not have been delivered`, {
        hint: HINTS['prompt_stalled'] ?? '',
        details: { reason },
      })
    : new McsError('API_ERROR', message, { hint: `run \`${CLI_NAME} status\``, details: { reason } });
}

// ---- the client -----------------------------------------------------------------------------------------------------------------

export type ControlWhoamiAnswer = z.infer<typeof ControlWhoamiResponseSchema>;
export type ControlSessionsAnswer = z.infer<typeof ControlSessionsResponseSchema>;
export type ControlInterruptAnswer = z.infer<typeof ControlInterruptResponseSchema>;
export type ControlKillAnswer = z.infer<typeof ControlKillResponseSchema>;
export type ControlNoteAnswer = z.infer<typeof ControlNoteResponseSchema>;

export interface ControlWaitCall {
  readonly after?: string;
  readonly until?: readonly string[];
  readonly timeoutMs: number;
}

export interface ControlClient {
  whoami(): Promise<ControlWhoamiAnswer>;
  sessions(): Promise<ControlSessionsAnswer>;
  startSession(body: ControlSpawnBody): Promise<ControlSpawnResponse>;
  prompt(name: string, body: ControlPromptBody): Promise<ControlPromptResponse>;
  wait(name: string, call: ControlWaitCall): Promise<ControlWaitResponse>;
  result(name: string, turn: string): Promise<ControlResultResponse>;
  interrupt(name: string): Promise<ControlInterruptAnswer>;
  kill(name: string): Promise<ControlKillAnswer>;
  note(name: string, body: ControlNoteBody): Promise<ControlNoteAnswer>;
}

/** How long a request may take; the server answers each within its own limits (a spawn waits up to 60 s for the session). */
const QUICK_MS = 15_000;
const INTERRUPT_MS = 30_000;
const PROMPT_MS = 60_000;
const SPAWN_MS = 150_000;
const RESULT_MS = 60_000;
const WAIT_MARGIN_MS = 30_000;

export interface ControlClientOptions {
  /** `http://127.0.0.1:<port>` of the running app. */
  readonly baseUrl: string;
  readonly bearer: string;
  /** Default: `controlHttp`. */
  readonly transport?: ControlTransport;
}

interface Send<T> {
  readonly name?: string;
  readonly query?: URLSearchParams;
  readonly body?: unknown;
  readonly timeoutMs: number;
  /** The request types a prompt when it arrives. */
  readonly delivers?: boolean;
  readonly schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } };
}

export function createControlClient(options: ControlClientOptions): ControlClient {
  const { baseUrl, bearer } = options;
  if (!isLoopbackBase(baseUrl)) {
    throw new McsError('API_ERROR', 'the app does not report a loopback address', {
      hint: `run \`${CLI_NAME} status\``,
    });
  }
  const port = Number(new URL(baseUrl).port);
  const transport = options.transport ?? controlHttp;

  async function send<T>(id: RouteId, call: Send<T>): Promise<T> {
    const route = routes[id];
    const method = route.method === 'POST' ? 'POST' : 'GET';
    const target = route.path.replace(':name', encodeURIComponent(call.name ?? ''));
    const query = call.query === undefined ? '' : `?${call.query.toString()}`;
    const attempt = await transport({
      port,
      method,
      path: `${target}${query}`,
      headers: {
        Authorization: `Bearer ${bearer}`,
        Host: `127.0.0.1:${String(port)}`,
        Accept: 'application/json',
        Connection: 'close',
        ...(method === 'POST' ? { 'Content-Type': 'application/json', 'X-MCS-Request': '1' } : {}),
      },
      body: method === 'POST' ? JSON.stringify(call.body ?? {}) : null,
      timeoutMs: call.timeoutMs,
    });
    const delivers = call.delivers === true;
    if (!attempt.ok) {
      if (attempt.reason === 'refused') {
        throw new McsError('INSTANCE_NOT_RUNNING', 'the app does not listen any more: nothing was sent', {
          hint: `run \`${CLI_NAME} start\``,
        });
      }
      throw lost(delivers, `the app did not answer (${attempt.reason})`, attempt.reason);
    }
    const body = jsonOf(attempt.body.replaceAll(bearer, '[redacted]'));
    if (attempt.status !== route.successStatus) {
      const envelope = ErrorEnvelopeSchema.safeParse(body);
      if (envelope.success) throw refusalOf(envelope.data, attempt.status);
      throw lost(delivers, `the app answered ${String(attempt.status)} without a reason`, 'bad_answer');
    }
    const parsed = call.schema.safeParse(body);
    if (!parsed.success) throw lost(delivers, 'the app answered in a form this version does not know', 'bad_answer');
    return parsed.data;
  }

  return {
    whoami: () => send('controlWhoami', { timeoutMs: QUICK_MS, schema: routes.controlWhoami.response }),
    sessions: () => send('controlSessions', { timeoutMs: QUICK_MS, schema: routes.controlSessions.response }),
    startSession: (body) =>
      send('controlSpawn', {
        body,
        timeoutMs: SPAWN_MS,
        delivers: body.prompt !== undefined,
        schema: routes.controlSpawn.response,
      }),
    prompt: (name, body) =>
      send('controlPrompt', {
        name,
        body,
        timeoutMs: PROMPT_MS,
        delivers: true,
        schema: routes.controlPrompt.response,
      }),
    wait: (name, { after, until, timeoutMs }) => {
      const query = new URLSearchParams();
      if (after !== undefined) query.set('after', after);
      if (until !== undefined) query.set('until', until.join(','));
      query.set('timeoutMs', String(timeoutMs));
      return send('controlWait', {
        name,
        query,
        timeoutMs: timeoutMs + WAIT_MARGIN_MS,
        schema: routes.controlWait.response,
      });
    },
    result: (name, turn) =>
      send('controlResult', {
        name,
        query: new URLSearchParams({ turn }),
        timeoutMs: RESULT_MS,
        schema: routes.controlResult.response,
      }),
    interrupt: (name) =>
      send('controlInterrupt', { name, timeoutMs: INTERRUPT_MS, schema: routes.controlInterrupt.response }),
    kill: (name) => send('controlKill', { name, timeoutMs: QUICK_MS, schema: routes.controlKill.response }),
    note: (name, body) => send('controlNote', { name, body, timeoutMs: QUICK_MS, schema: routes.controlNote.response }),
  };
}
