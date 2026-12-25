// `customize schema [NAME]` (ADR 0128, 0129): the JSON Schemas an agent reads, compact on one line, since an installed skill
// has no `schemas/` folder.
import { McsError } from '@mcs/shared';
import { customizeSchema, didYouMean, listSchemas } from '@mcs/shared/customize';

import type { CommandDefinition, CommandResult } from '../main.ts';

export function makeSchemaCommand(): CommandDefinition {
  return {
    name: 'customize schema',
    summary: 'the JSON Schema of a layout, the ops, a proposal, a report or the config of a panel',
    synopsis: '[NAME]',
    options: {},
    positionals: { max: 1 },
    defaultScope: 'user',
    userOnly: true,
    run(ctx): Promise<CommandResult> {
      const name = ctx.args.positionals[0];
      if (name === undefined) {
        const list = listSchemas();
        const rows = list.names.map(
          (entry) => `${entry.name.padEnd(22)} ${String(entry.bytes).padStart(5)}  ${entry.summary}`,
        );
        return Promise.resolve({ data: list, text: rows });
      }
      const found = customizeSchema(name);
      if (found === null) {
        const near = didYouMean(name);
        return Promise.reject(
          new McsError('USAGE', `unknown schema '${name}'`, {
            ...(near.length === 0 ? {} : { hint: `did you mean ${near.join(', ')}?` }),
            details: { didYouMean: near },
          }),
        );
      }
      return Promise.resolve({ data: found, text: [JSON.stringify(found.schema)] });
    },
  };
}

export const command: CommandDefinition = makeSchemaCommand();
