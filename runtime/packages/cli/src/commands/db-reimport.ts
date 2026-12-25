// `db reimport` (CAW-158, 01 5.4): reset the import cursors of a stopped instance so that the next start reads the
// transcripts again and stores what an earlier write lost. A dry run without `--yes`. Option table and rendering only; the
// operation is `ops.instanceUpgrade.reimportDb`.
import { opsInstanceUpgrade } from '@mcs/engine';

import type { CommandDefinition } from '../main.ts';

export function makeCommand(
  ops: Pick<typeof opsInstanceUpgrade, 'reimportDb'> = opsInstanceUpgrade,
): CommandDefinition {
  return {
    name: 'db reimport',
    summary:
      'read the transcripts again to recover records an earlier version lost (dry run unless --yes; the instance must be stopped)',
    synopsis: '--task SLUG [--dry-run] [--yes]',
    options: {
      task: { type: 'string', valueName: 'SLUG', required: true, description: 'task whose transcripts to read again' },
      yes: { type: 'boolean', description: 'back the database up and reset the import cursors' },
      'dry-run': { type: 'boolean', description: 'print the plan and change nothing (the default without --yes)' },
    },
    async run(ctx) {
      const result = await ops.reimportDb(ctx.op, {
        task: ctx.args.string('task') ?? '',
        yes: ctx.args.flag('yes'),
        dryRun: ctx.args.flag('dry-run'),
      });
      return {
        data: result,
        text: opsInstanceUpgrade.reimportLines(result),
        warnings: result.outcome === 'dry-run' ? ['dry run; pass --yes to apply'] : [],
      };
    },
  };
}

export const command: CommandDefinition = makeCommand();
