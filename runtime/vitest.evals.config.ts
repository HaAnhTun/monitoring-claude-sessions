// The opt-in evals (CAW-108, design G3 5.5): they call the real `claude`, cost money and are stochastic. No script, project or
// gate runs this file. By hand, from `runtime/`, with a Claude config folder made only for this:
//
//   CAW_REAL_CLAUDE=1 CLAUDE_CONFIG_DIR=<dedicated folder> npx vitest run -c vitest.evals.config.ts [-t t2-move-tokens]
//
// Without CAW_REAL_CLAUDE=1 every file skips itself; with it and an unfit config folder, every file fails before it starts claude.
import { defineConfig } from 'vitest/config';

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
    include: ['packages/cli/test/evals/**/*.live.test.ts'],
  },
});
