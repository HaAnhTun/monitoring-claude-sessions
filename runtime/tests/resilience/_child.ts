// The real runtime of a rig in a process of its own, so that a test can kill it at an exact point, count the bytes it reads
// and measure its memory and event loop without the test runner in the picture. The child imports the BUILT engine, starts
// the runtime, ingests until idle, writes what it saw to a result file and stops. A `kill` in the job ends the process with
// a hard kill inside the `nth` commit that holds a batch of `source` (the writer's `beforeCommit` seam: everything before
// that commit is in the database, that commit is not).
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { spawnTracked } from '@mcs/testkit';
import { expect } from 'vitest';

import { BUILD, type Rig } from './_rig.ts';

const ENGINE = new URL('../../packages/engine/dist/index.js', import.meta.url).href;

export interface ChildJob {
  readonly kill?: { readonly source: 'transcript' | 'spool'; readonly nth: number };
  /** The file whose read bytes are counted (`bytesRead` of the result). */
  readonly countReadsOf?: string;
  /** Renamed into place once the runtime is idle; memory and event loop delay are measured from then to the next idle. */
  readonly arrive?: { readonly from: string; readonly to: string };
}

export interface ChildResult {
  readonly bytesRead: number;
  readonly rssDeltaBytes: number;
  readonly lagP99Ms: number;
}

const PROGRAM = `
import { renameSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import path from 'node:path';

const job = JSON.parse(process.argv[1]);
let bytesRead = 0;
if (job.countReadsOf !== undefined) {
  const open = fsp.open;
  fsp.open = async (file, ...rest) => {
    const handle = await open(file, ...rest);
    if (path.resolve(String(file)) === path.resolve(job.countReadsOf)) {
      const read = handle.read.bind(handle);
      handle.read = async (...args) => {
        const result = await read(...args);
        bytesRead += result.bytesRead;
        return result;
      };
    }
    return handle;
  };
  syncBuiltinESMExports();
}

const engine = await import(job.engine);
const ctx = await engine.buildInstanceContext({
  instanceDir: job.instanceDir,
  env: process.env,
  cli: {},
  skillDir: job.skillDir,
  runtimeDir: job.runtimeDir,
  build: job.build,
});
let commits = 0;
const beforeCommit = (_tx, batches) => {
  if (job.kill === undefined || !batches.some((batch) => batch.source === job.kill.source)) return;
  commits += 1;
  if (commits === job.kill.nth) process.kill(process.pid, 'SIGKILL');
};
const runtime = engine.createInstanceRuntime(ctx, {
  factories: { createIngestService: (c) => engine.createIngestService(c, { writer: { beforeCommit } }) },
});
const idle = async () => {
  if (!(await runtime.ingestUntilIdle({ timeoutMs: 90_000 })).idle) throw new Error('the child never became idle');
};
await runtime.start();
await idle();

let rssDeltaBytes = 0;
let lagP99Ms = 0;
if (job.arrive !== undefined) {
  const before = process.memoryUsage.rss();
  let peak = before;
  const sample = () => {
    peak = Math.max(peak, process.memoryUsage.rss());
  };
  const sampler = setInterval(sample, 10);
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  renameSync(job.arrive.from, job.arrive.to);
  await idle();
  sample();
  lag.disable();
  clearInterval(sampler);
  rssDeltaBytes = peak - before;
  lagP99Ms = lag.percentile(99) / 1e6;
}

writeFileSync(job.resultFile, JSON.stringify({ bytesRead, rssDeltaBytes, lagP99Ms }));
await runtime.stop(Date.now() + 10_000);
ctx.db.close();
await ctx.logger.close();
`;

/**
 * Runs the child over the rig to its end. With `kill` it must have died at that commit (no result, `null`); without it the
 * child must exit 0 and its result is returned.
 */
export async function runChild(rig: Rig, job: ChildJob = {}): Promise<ChildResult | null> {
  if (!existsSync(fileURLToPath(ENGINE))) throw new Error('build the runtime first (npm run build)');
  const resultFile = path.join(rig.root, 'child-result.json');
  rmSync(resultFile, { force: true });
  const input = {
    ...job,
    engine: ENGINE,
    instanceDir: rig.dir,
    skillDir: rig.skillDir,
    runtimeDir: rig.runtimeDir,
    build: BUILD,
    resultFile,
  };
  const errorFile = path.join(rig.root, 'child-error.txt');
  rmSync(errorFile, { force: true });
  // the tracked process has no stdio: a failure of the program is written to a file that the assertion shows
  const guarded = `
import { writeFileSync as report } from 'node:fs';
process.on('uncaughtException', (error) => {
  report(${JSON.stringify(errorFile)}, String(error?.stack ?? error));
  process.exit(3);
});
${PROGRAM}`;
  const child = spawnTracked(
    process.execPath,
    ['--no-warnings', '--input-type=module', '-e', guarded, JSON.stringify(input)],
    {
      cwd: rig.root,
      env: rig.env,
    },
  );
  const code = await child.exited;
  const failure = existsSync(errorFile) ? readFileSync(errorFile, 'utf8') : '';
  expect(failure).toBe('');
  if (job.kill !== undefined) {
    expect(existsSync(resultFile), 'the child ran to its end: the commit of the kill never came').toBe(false);
    expect(code).not.toBe(0);
    return null;
  }
  expect(code).toBe(0);
  return JSON.parse(readFileSync(resultFile, 'utf8')) as ChildResult;
}
