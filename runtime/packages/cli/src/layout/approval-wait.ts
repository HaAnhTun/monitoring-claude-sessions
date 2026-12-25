// `layout wait` (ADR 0129): the person decides in the browser, and the command line only looks until they have. It reads the
// proposal from the store, which needs no token and no server, and asks the app whether it runs, because nobody can decide
// while it does not. It never applies anything.
import { setTimeout as delay } from 'node:timers/promises';

import type { OpContext } from '@mcs/engine';
import { CLI_NAME, McsError, type Clock } from '@mcs/shared';
import type { LayoutWaitData } from '@mcs/shared/customize';
import type { Proposal } from '@mcs/shared/layout';

import type { LayoutOps } from './ops-port.ts';

export const WAIT_POLL_MS = 500;
/** The guide says this; an agent's shell tool ends a command at 120 s. */
export const WAIT_DEFAULT_SECONDS = 90;
export const WAIT_MAX_SECONDS = 900;

/** How a poll passes time. A test passes a clock it moves itself. */
export interface Timing {
  readonly clock: Clock;
  sleep(ms: number): Promise<void>;
}

export const sleepFor = (ms: number): Promise<void> => delay(ms);

export interface Decision {
  readonly status: 'applied' | 'rejected' | 'expired' | 'stale' | 'waiting';
  readonly proposal: Proposal;
  readonly waitedMs: number;
}

export const noProposal = (id: string): McsError =>
  new McsError('PROPOSAL_NOT_FOUND', `no proposal '${id}'`, { hint: `list them with: ${CLI_NAME} layout proposals` });

async function requireApp(ops: Pick<LayoutOps, 'instance'>, ctx: OpContext): Promise<void> {
  if ((await ops.instance(ctx)).running) return;
  throw new McsError('INSTANCE_NOT_RUNNING', 'the app is not running, so nobody can apply or reject the proposal', {
    hint: `run \`${CLI_NAME} start --no-open\`, ask the person to open the app, then wait again`,
  });
}

/** One look at the store, and another one when the answer may be a change that is being written. */
export async function waitForDecision(
  ops: Pick<LayoutOps, 'proposal' | 'instance'>,
  ctx: OpContext,
  id: string,
  timeoutMs: number,
  timing: Timing,
): Promise<Decision> {
  const started = timing.clock.now();
  let seen: Proposal | null = null;
  let doubted = false;
  let appSeen = false;
  for (;;) {
    const proposal = await ops.proposal(ctx, id);
    const waitedMs = timing.clock.now() - started;
    // Apply commits the layout before it marks the proposal, and a file that is being replaced reads as absent: a
    // proposal that was there and reads as gone or as stale is read once more before that is said.
    const doubt = proposal === null ? seen !== null : proposal.status === 'stale';
    if (doubt && !doubted) {
      doubted = true;
      await timing.sleep(WAIT_POLL_MS);
      continue;
    }
    if (proposal === null) throw noProposal(id);
    doubted = false;
    seen = proposal;
    if (proposal.status !== 'pending') return { status: proposal.status, proposal, waitedMs };

    if (!appSeen) {
      await requireApp(ops, ctx);
      appSeen = true;
    }
    if (waitedMs >= timeoutMs) {
      // an app that stopped while the command waited is said, not reported as a person who has not decided
      if (waitedMs > 0) await requireApp(ops, ctx);
      return { status: 'waiting', proposal, waitedMs };
    }
    await timing.sleep(Math.min(WAIT_POLL_MS, timeoutMs - waitedMs));
  }
}

/** What `wait` and `propose --wait` print, and their exit code: 4 asks to run the same command again. */
export function waitDataOf({ status, proposal, waitedMs }: Decision): LayoutWaitData {
  const hash = status === 'applied' ? proposal.candidateHash : null;
  return {
    proposal: proposal.id,
    status,
    by: status === 'applied' || status === 'rejected' ? 'browser' : null,
    layout: hash === null ? null : { id: proposal.as ?? proposal.base.id, hash, previousHash: proposal.base.hash },
    history: proposal.appliedSeq ?? null,
    waitedMs,
  };
}

export function waitExitCodeOf(status: Decision['status']): 0 | 1 | 4 {
  if (status === 'applied') return 0;
  return status === 'waiting' ? 4 : 1;
}
