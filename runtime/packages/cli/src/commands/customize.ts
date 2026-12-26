// `customize` (ADR 0128, 0129): the guide of this exact version as text, and the manifest with `--json`. It reads and writes
// nothing and never starts the app; the text does not even look at the app.
import type { OpContext } from '@mcs/engine';
import {
  CURRENT_GUIDE_CONTEXT,
  GUIDE_SECTIONS,
  buildManifest,
  renderGuide,
  type ManifestFacts,
} from '@mcs/shared/customize';

import { gatherManifestFacts } from '../customize/facts.ts';
import type { CommandDefinition, CommandResult } from '../main.ts';

export function makeCustomizeCommand(
  facts: (op: OpContext) => Promise<ManifestFacts> = (op) => gatherManifestFacts(op),
): CommandDefinition {
  return {
    name: 'customize',
    summary: "change the app's panels and layouts, a new workspace too: the guide, or the facts with --json",
    synopsis: `[--section ${GUIDE_SECTIONS.join('|')}]`,
    options: {
      section: {
        type: 'string',
        valueName: 'NAME',
        choices: GUIDE_SECTIONS,
        description: 'the part of the guide to print (default core)',
      },
    },
    defaultScope: 'user',
    userOnly: true,
    async run(ctx): Promise<CommandResult> {
      if (ctx.json) return { data: buildManifest(await facts(ctx.op)) };
      // `choices` was checked by the kernel
      const section = GUIDE_SECTIONS.find((one) => one === ctx.args.string('section')) ?? GUIDE_SECTIONS[0];
      return { data: null, text: renderGuide(CURRENT_GUIDE_CONTEXT, section).trimEnd().split('\n') };
    },
  };
}

export const command: CommandDefinition = makeCustomizeCommand();
