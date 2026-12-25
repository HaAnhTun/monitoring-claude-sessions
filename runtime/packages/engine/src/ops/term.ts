// `ops.term` (ADR 0119): what `term status`, `ls`, `audit` and `pause` do, and how every `term` operation finds the running
// app. They act on the user instance and on nothing else.
//   - `status` and `pause` go over the control channel with the token of `run/control.token`, so they need no grant and no
//     browser; `pause` only needs the channel to answer, so it works when the HTTP side of the app hangs.
//   - The operations of a grant go over HTTP to the app that runs; none of them starts it.
//   - `audit` reads `audit/control.jsonl` of the instance, also while the app is stopped. It writes nothing.
import {
  CLI_NAME,
  McsError,
  type TermAuditData,
  type TermListData,
  type TermPauseData,
  type TermStatusData,
} from '@mcs/shared';
import { CONTROL_CLIENT_TIMEOUT_MS, type ControlRequest, type ControlResponse } from '@mcs/shared/protocol';

import { checkAuditChain, createControlAudit } from '../terminal-control/audit.ts';
import {
  createControlClient,
  grantOfEnv,
  requireGrant,
  type ControlClient,
  type ControlTransport,
} from '../terminal-control/client.ts';
import { USER_INSTANCE_SLUG, userInstanceDirOf, userOpContext } from '../user-instance/paths.ts';
import { resolveWorkspace, workspacePath, type WorkspaceRef } from '../workspace/paths.ts';
import {
  controlAddressOf,
  createControlTokenSource,
  probeInstance,
  requestControl,
  type ProbeResult,
} from './probe.ts';
import type { OpContext } from './workspace.ts';

/** What a test replaces; production passes nothing. */
export interface TermDeps {
  readonly probe?: (ws: WorkspaceRef) => Promise<ProbeResult>;
  readonly control?: typeof requestControl;
  /** The control token of the instance; `null` while there is none. */
  readonly token?: (ws: WorkspaceRef) => Promise<string | null>;
  readonly transport?: ControlTransport;
}

const userWorkspace = (ctx: OpContext): WorkspaceRef => resolveWorkspace(userOpContext(ctx).root, USER_INSTANCE_SLUG);

const startHint = `run \`${CLI_NAME} start\``;

function notRunning(message: string, hint = startHint): McsError {
  return new McsError('INSTANCE_NOT_RUNNING', message, { hint });
}

const probeApp = (ctx: OpContext, deps: TermDeps): Promise<ProbeResult> =>
  (deps.probe ?? probeInstance)(userWorkspace(ctx));

/** What to say of an app that cannot take the request: it is not there, or it is there and in no state to answer. */
function unavailable(probe: ProbeResult): McsError {
  return probe.state === 'stopped' || probe.state === 'stale'
    ? notRunning('the app is not running')
    : notRunning(`the app cannot take a request now (${probe.state})`, `run \`${CLI_NAME} status\``);
}

/** The client of the grant of this shell against the app that runs. The grant is checked before the app is looked for. */
export async function termClient(ctx: OpContext, deps: TermDeps = {}): Promise<ControlClient> {
  const bearer = requireGrant(ctx.env);
  const probe = await probeApp(ctx, deps);
  if (probe.state !== 'running' || probe.url === null) throw unavailable(probe);
  return clientOf(probe.url, bearer, deps);
}

const clientOf = (baseUrl: string, bearer: string, deps: TermDeps): ControlClient =>
  createControlClient({ baseUrl, bearer, ...(deps.transport === undefined ? {} : { transport: deps.transport }) });

type Reply = Extract<ControlResponse, { ok: true }>;
type ChannelOp = 'control-status' | 'control-pause';

/** One operation of the control channel of the app, with its token. */
async function channel(
  ctx: OpContext,
  op: ChannelOp,
  deps: TermDeps,
): Promise<{ readonly reply: Reply; readonly probe: ProbeResult }> {
  const ws = userWorkspace(ctx);
  const probe = await probeApp(ctx, deps);
  if (probe.identity === null) throw unavailable(probe);
  const read = deps.token ?? ((target) => createControlTokenSource(workspacePath(target, 'run', 'control.token'))());
  const token = await read(ws);
  if (token === null) throw notRunning('the app has no control token yet', `run \`${CLI_NAME} status\``);
  const { instanceId } = probe.identity;
  const message: ControlRequest = { v: 1, op, instanceId, token };
  const attempt = await (deps.control ?? requestControl)(controlAddressOf(instanceId), message, {
    timeoutMs: CONTROL_CLIENT_TIMEOUT_MS,
  });
  if (attempt.kind === 'reply') return { reply: attempt.response, probe };
  if (attempt.kind === 'absent') throw notRunning('the app is not running');
  if (attempt.kind === 'refusal' && attempt.error === 'NOT_READY') {
    throw notRunning('the app is not ready', `run \`${CLI_NAME} status\``);
  }
  const why = attempt.kind === 'refusal' ? attempt.error : 'no answer';
  throw new McsError('API_ERROR', `the app did not answer the control channel (${why})`, {
    hint: `run \`${CLI_NAME} restart\``,
  });
}

const unexpected = (): McsError =>
  new McsError('API_ERROR', 'the control channel answered another question', { hint: `run \`${CLI_NAME} restart\`` });

/** The switch of the app and, with a grant in the shell, what that grant may do. Control being off is an answer. */
export async function status(
  ctx: OpContext,
  deps: TermDeps = {},
): Promise<{ readonly data: TermStatusData; readonly warnings: readonly string[] }> {
  const bearer = grantOfEnv(ctx.env);
  const { reply, probe } = await channel(ctx, 'control-status', deps);
  if (reply.op !== 'control-status') throw unexpected();
  const { mode, grants } = reply;
  let whoami: TermStatusData['whoami'] = null;
  const warnings: string[] = [];
  if (bearer !== null && mode === 'on' && probe.state === 'running' && probe.url !== null) {
    try {
      whoami = await clientOf(probe.url, bearer, deps).whoami();
    } catch (error) {
      if (!(error instanceof McsError)) throw error;
      warnings.push(`the grant of this shell was not accepted: ${error.message}`);
    }
  }
  return { data: { mode, grants, whoami }, warnings };
}

export async function list(ctx: OpContext, deps: TermDeps = {}): Promise<TermListData> {
  return (await termClient(ctx, deps)).sessions();
}

export async function audit(ctx: OpContext, input: { readonly last: number }): Promise<TermAuditData> {
  const dir = userInstanceDirOf(ctx.env);
  const newest = await createControlAudit({ dir, clock: ctx.clock }).tail(input.last);
  return { ...newest, chain: await checkAuditChain(dir) };
}

/** Stops agent control: every grant is revoked and every wait ends. No session is ended. */
export async function pause(ctx: OpContext, deps: TermDeps = {}): Promise<TermPauseData> {
  const { reply } = await channel(ctx, 'control-pause', deps);
  if (reply.op !== 'control-pause') throw unexpected();
  return { mode: reply.mode };
}
