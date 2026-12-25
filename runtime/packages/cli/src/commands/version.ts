// `version` (01 6.3, 5.2): the runtime version, code stamp, Node version and build state. Option table and rendering only.
import { hostPlatform, opsVersion } from '@mcs/engine';
import { CLI_NAME } from '@mcs/shared';

import type { CommandDefinition } from '../main.ts';

export const command: CommandDefinition = {
  name: 'version',
  summary: 'print the runtime version, code stamp, Node version and whether the build is current',
  synopsis: '[--short]',
  options: {
    short: { type: 'boolean', description: `print only "${CLI_NAME} <version>"` },
  },
  async run(ctx) {
    const result = await opsVersion(ctx.op, ctx.deps);
    return {
      data: {
        runtimeVersion: result.version,
        codeStamp: result.code,
        buildCurrent: result.build === 'unknown' ? null : result.build === 'current',
        node: result.node,
        platform: hostPlatform,
        arch: process.arch,
      },
      text: [ctx.args.flag('short') ? `${CLI_NAME} ${result.version}` : result.text],
    };
  },
};
