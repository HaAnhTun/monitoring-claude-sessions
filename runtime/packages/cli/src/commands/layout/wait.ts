// `layout wait PID` (ADR 0129): waits until the person has applied or rejected the proposal in the browser, or it went stale
// or expired. Exit 0 applied, 1 rejected, stale or expired, 4 the deadline: the same command is run again. It never applies.
import { McsError } from '@mcs/shared';
import { ProposalIdSchema } from '@mcs/shared/layout';

import {
  WAIT_DEFAULT_SECONDS,
  WAIT_MAX_SECONDS,
  sleepFor,
  waitDataOf,
  waitExitCodeOf,
  waitForDecision,
  type Timing,
} from '../../layout/approval-wait.ts';
import type { LayoutOps } from '../../layout/ops-port.ts';
import { REAL_LAYOUT_OPS } from '../../layout/real-ops.ts';
import { renderWait } from '../../layout/render.ts';
import type { CommandDefinition, CommandResult } from '../../main.ts';

export function makeWaitCommand(
  ops: Pick<LayoutOps, 'proposal' | 'instance'> = REAL_LAYOUT_OPS,
  sleep: Timing['sleep'] = sleepFor,
): CommandDefinition {
  return {
    name: 'layout wait',
    summary: 'wait until the person applies or rejects a proposal (exit 0 applied, 1 not applied, 4 still pending)',
    synopsis: 'PID [--timeout SECONDS]',
    options: {
      timeout: {
        type: 'string',
        valueName: 'SECONDS',
        integer: [0, WAIT_MAX_SECONDS],
        description: `how long to wait (default ${String(WAIT_DEFAULT_SECONDS)}); 0 looks once`,
      },
    },
    positionals: { max: 1 },
    defaultScope: 'user',
    userOnly: true,
    async run(ctx): Promise<CommandResult> {
      const [id] = ctx.args.positionals;
      if (id === undefined || !ProposalIdSchema.safeParse(id).success) {
        throw new McsError('USAGE', 'layout wait needs a PID such as p-0a1b2c3d, as layout propose printed it');
      }
      const seconds = ctx.args.int('timeout') ?? WAIT_DEFAULT_SECONDS;
      const decision = await waitForDecision(ops, ctx.op, id, seconds * 1_000, { clock: ctx.op.clock, sleep });
      const data = waitDataOf(decision);
      return { data, text: renderWait(data), exitCode: waitExitCodeOf(decision.status) };
    },
  };
}

export const command: CommandDefinition = makeWaitCommand();
