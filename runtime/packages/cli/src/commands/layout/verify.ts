// `layout verify` (ADR 0129): what the browsers say they rendered. Exit 0 only for the verdict `ok`; 4 when `--wait` passed and
// the answer could still have changed. A report is what a client claims, and it holds no user data.
import { McsError } from '@mcs/shared';
import type { LayoutVerifyData } from '@mcs/shared/customize';
import { HashPrefixSchema } from '@mcs/shared/layout';

import { sleepFor, type Timing } from '../../layout/approval-wait.ts';
import type { LayoutOps } from '../../layout/ops-port.ts';
import { REAL_LAYOUT_OPS } from '../../layout/real-ops.ts';
import { renderVerdict } from '../../layout/render.ts';
import { VERIFY_MAX_SECONDS, verifyLayout, type Verified } from '../../layout/verify.ts';
import type { CommandDefinition, CommandResult } from '../../main.ts';

function exitCodeOf({ verdict, timedOut }: Verified): 0 | 1 | 4 {
  if (verdict === 'ok') return 0;
  return timedOut ? 4 : 1;
}

export function makeVerifyCommand(
  ops: Pick<LayoutOps, 'reports' | 'state'> = REAL_LAYOUT_OPS,
  sleep: Timing['sleep'] = sleepFor,
): CommandDefinition {
  return {
    name: 'layout verify',
    summary: 'what the browsers rendered of the applied layout (verdict ok, degraded, mismatch or no_client)',
    synopsis: '[--expect HASH] [--wait SECONDS]',
    options: {
      expect: {
        type: 'string',
        valueName: 'HASH',
        description: 'the hash the browsers should show: sha256: and 12 digits or more (default: the applied one)',
      },
      wait: {
        type: 'string',
        valueName: 'SECONDS',
        integer: [0, VERIFY_MAX_SECONDS],
        description: 'look again every second until the verdict settles (default 0: one look)',
      },
    },
    defaultScope: 'user',
    userOnly: true,
    async run(ctx): Promise<CommandResult> {
      const expect = ctx.args.string('expect');
      if (expect !== undefined && !HashPrefixSchema.safeParse(expect).success) {
        throw new McsError('USAGE', '--expect takes sha256: and 12 to 64 hex digits');
      }
      const waitMs = (ctx.args.int('wait') ?? 0) * 1_000;
      const found = await verifyLayout(ops, ctx.op, { expect, waitMs }, { clock: ctx.op.clock, sleep });
      const data: LayoutVerifyData = {
        verdict: found.verdict,
        expect: found.expect,
        timedOut: found.timedOut,
        waitedMs: found.waitedMs,
        clients: [...found.clients],
        problems: [...found.problems],
        notes: [...found.notes],
      };
      return { data, text: renderVerdict(data), exitCode: exitCodeOf(found) };
    },
  };
}

export const command: CommandDefinition = makeVerifyCommand();
