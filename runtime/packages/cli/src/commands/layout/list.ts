// `layout list` (ADR 0129): the built-in layouts and the layout files, which one is applied and whether each is valid.
import { localize, type LayoutListData } from '@mcs/shared/customize';

import { countFindings, oneLine } from '../../layout/render.ts';
import type { LayoutOps } from '../../layout/ops-port.ts';
import { REAL_LAYOUT_OPS } from '../../layout/real-ops.ts';
import type { CommandDefinition, CommandResult } from '../../main.ts';

const kindOf = (builtin: boolean, file: boolean): string => {
  if (!builtin) return 'user';
  return file ? 'shadow' : 'built-in';
};

export function makeListCommand(ops: Pick<LayoutOps, 'state'> = REAL_LAYOUT_OPS): CommandDefinition {
  return {
    name: 'layout list',
    summary: 'the layouts of the app: which one is applied and whether each is valid',
    synopsis: '',
    options: {},
    defaultScope: 'user',
    userOnly: true,
    async run(ctx): Promise<CommandResult> {
      const state = await ops.state(ctx.op);
      const layouts: LayoutListData['layouts'] = state.layouts.map((entry) => {
        const { error, warning } = countFindings(entry.findings);
        return {
          id: entry.id,
          builtin: entry.builtin,
          file: entry.file,
          active: entry.active,
          state: entry.state,
          title: entry.title === null ? null : localize(entry.title, 'en'),
          errors: error,
          warnings: warning,
        };
      });
      const rows = layouts.map(({ id, builtin, file, active, state: validity, title }) =>
        `${active ? '*' : ' '} ${id.padEnd(20)} ${kindOf(builtin, file).padEnd(8)} ${validity.padEnd(7)} ${oneLine(title ?? '')}`.trimEnd(),
      );
      const warnings = state.load.ok
        ? []
        : [`the customization folder cannot be used as it is (${state.load.code ?? 'unknown'}); see layout status`];
      return { data: { layouts }, text: rows, warnings };
    },
  };
}

export const command: CommandDefinition = makeListCommand();
