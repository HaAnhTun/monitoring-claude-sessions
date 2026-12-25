// The opt-in evals (CAW-108, design G3 5.5 and 5.6): they call the real `claude`, cost money and are stochastic. No project and
// no gate runs this file. By hand, from `runtime/`, with a Claude config folder made only for this:
//
//   CAW_REAL_CLAUDE=1 CLAUDE_CONFIG_DIR=<dedicated folder> npm run evals:paper [-- -t t2-move-tokens]
//   CAW_REAL_CLAUDE=1 npm run evals:live -- --config-dir <dedicated folder>       (flags: see suite.live.test.ts)
//   npm run evals:live -- --dry-run                                               (the plan and its cost; calls nothing)
//
// Without CAW_REAL_CLAUDE=1 every file skips itself; with it and an unfit config folder, every file fails before it starts claude.
import { defineConfig } from 'vitest/config';

/** What follows `--` on the command line: the flags of the live suite, which Vitest itself leaves alone. */
const afterDashes = process.argv.indexOf('--');
const flags = afterDashes === -1 ? [] : process.argv.slice(afterDashes + 1);

export default defineConfig({
  ssr: { resolve: { conditions: ['@mcs/source'] } },
  test: {
    name: 'evals',
    environment: 'node',
    pool: 'forks',
    // one `claude` at a time: the suite budget is counted as the runs go by
    fileParallelism: false,
    testTimeout: 600_000,
    hookTimeout: 60_000,
    env: { TZ: 'UTC', MCS_HOOK_DISABLE: '1' },
    provide: { evalFlags: flags },
    include: ['packages/cli/test/evals/**/*.live.test.ts'],
  },
});
