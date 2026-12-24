// A very large transcript (05 4.9): 30 MB with one line of 1.3 MB arrives in a running runtime. The import completes and
// counts every message, the resident memory grows by less than 200 MB and the p99 of the event loop delay stays under
// 100 ms. The runtime runs in a process of its own, so that neither figure includes the test runner. `MCS_PERF_FACTOR`
// (default 1) widens the two bounds on a slow machine, only when it is set.
import { statSync } from 'node:fs';
import path from 'node:path';

import { bigTranscript } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { runChild } from './_child.ts';
import { boot, createRig, rows, transcriptPath, usageTotals, writtenTotals } from './_rig.ts';

const SESSION = 'a0000000-0000-4000-8000-000000000009';
const MIB = 1024 * 1024;
const FILE_BYTES = 30 * MIB;
const LINE_BYTES = Math.round(1.3 * MIB);
const PERF = Math.max(1, Number(process.env['MCS_PERF_FACTOR'] ?? '1') || 1);
const RSS_DELTA_BYTES = 200 * MIB;
const LAG_P99_MS = 100;

describe('a 30 MB transcript with a line of 1.3 MB', () => {
  it('imports completely with a memory growth under 200 MB and an event loop p99 delay under 100 ms', async () => {
    const rig = await createRig('large-file');
    const staged = path.join(rig.root, 'staged.jsonl');
    const b = bigTranscript({ sessionId: SESSION, targetBytes: FILE_BYTES, maxLineBytes: LINE_BYTES });
    b.write(staged);
    expect(statSync(staged).size).toBeGreaterThanOrEqual(FILE_BYTES);

    const result = await runChild(rig, { arrive: { from: staged, to: transcriptPath(rig, SESSION) } });
    expect(result?.rssDeltaBytes).toBeGreaterThan(0);
    expect(result?.rssDeltaBytes).toBeLessThan(RSS_DELTA_BYTES * PERF);
    expect(result?.lagP99Ms).toBeLessThan(LAG_P99_MS * PERF);

    const run = await boot(rig);
    expect(usageTotals(run.ctx.db)).toEqual(writtenTotals(b));
    expect(
      rows(
        run.ctx.db,
        `SELECT usage_state AS usage, size_seen = tail_offset AS caughtUp, oversized, invalid_json AS invalid
           FROM transcript_files`,
      ),
    ).toEqual([{ usage: 'complete', caughtUp: 1, oversized: 0, invalid: 0 }]);
  }, 300_000);
});
