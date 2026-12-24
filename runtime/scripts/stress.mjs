// `npm run test:stress` (05 section 3.2): the isolation and resilience projects, and the security project once
// vitest.config.ts declares it, three times in shuffled order with the seeds 1 to 3. Every seed runs; a failing one is named so
// it can be run again. It needs `npm run build` first. Takes no arguments, so a release run cannot be narrowed by accident.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { RUNTIME_ROOT, binPath, runNode } from './lib.mjs';

const SEEDS = [1, 2, 3];

async function main() {
  if (process.argv.length > 2) {
    console.error('usage: node scripts/stress.mjs (no arguments)');
    return 2;
  }
  const config = readFileSync(join(RUNTIME_ROOT, 'vitest.config.ts'), 'utf8');
  const projects = ['isolation', 'resilience', ...(/name:\s*'security'/.test(config) ? ['security'] : [])];
  const failed = [];
  for (const seed of SEEDS) {
    console.log(`\n=== seed ${seed}`);
    const code = await runNode(binPath('vitest'), [
      'run',
      ...projects.flatMap((project) => ['--project', project]),
      '--sequence.shuffle',
      `--sequence.seed=${seed}`,
    ]);
    if (code !== 0) failed.push({ seed, code });
  }
  console.log('');
  for (const { seed, code } of failed) {
    console.log(`stress: seed ${seed} failed (exit ${code}); run it again with --sequence.seed=${seed}`);
  }
  console.log(`stress: ${SEEDS.length - failed.length} of ${SEEDS.length} seeds passed`);
  return failed.length > 0 ? 1 : 0;
}

process.exitCode = await main();
