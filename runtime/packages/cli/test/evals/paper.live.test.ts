// The opt-in paper trial (CAW-108, design G3 5.5): every task, three times, once with the guide and once with only the help
// text. The model has no tools and runs nothing. How to start it: `runtime/vitest.evals.config.ts`.
//
// It writes `report.md` (the rows for docs/design/customize-trial-results.md, status `pending`: the owner writes pass or fail)
// and `replies.jsonl` into a new temp folder, and prints that folder and the paper criteria. A test fails when a task did not
// pass two of three runs: the trial is there to improve the guide, and nothing gates on it.
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { useTempDirs } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { findClaude, runClaude, trialArgs, type ClaudeProgram } from './lib/claude-run.ts';
import { claudeChildEnv, requireRealClaude } from './lib/guard.ts';
import {
  ARMS,
  PASS_RUNS,
  RUNS,
  buildPrompt,
  paperCriteria,
  renderReport,
  scoreReply,
  summarizeTrial,
  type ScoredRun,
} from './lib/paper-score.ts';
import { parseStream } from './lib/stream.ts';
import { GUIDE_PATH, loadCanned, loadTasks } from './lib/tasks.ts';

const ENABLED = process.env['CAW_REAL_CLAUDE'] === '1';
/** The runs stop when the costs claude reports add up to this (design G3 5.6, the suite budget). */
const SUITE_BUDGET_USD = 8;
const RUN_TIMEOUT_MS = 180_000;

const temp = useTempDirs();

describe.skipIf(!ENABLED)('the paper trial (CAW_REAL_CLAUDE=1, never in CI)', () => {
  const tasks = loadTasks();
  const canned = loadCanned();
  const runs: ScoredRun[] = [];
  let spentUsd = 0;
  let program: ClaudeProgram;
  let env: Record<string, string>;
  let out = '';

  beforeAll(() => {
    const configDir = requireRealClaude(process.env);
    program = findClaude({ env: process.env, platform: process.platform });
    env = claudeChildEnv(process.env, configDir);
    out = mkdtempSync(path.join(tmpdir(), 'caw-paper-'));
    const calls = tasks.length * ARMS.length * RUNS;
    process.stdout.write(
      `CAW_PAPER cost: at most ${String(calls)} calls; no call starts after $${String(SUITE_BUDGET_USD)}\n`,
    );
  });

  afterAll(() => {
    if (out === '') return;
    writeFileSync(path.join(out, 'report.md'), renderReport(summarizeTrial(runs)));
    const criteria = Object.fromEntries(ARMS.map((arm) => [arm, paperCriteria(runs, arm)]));
    process.stdout.write(`CAW_PAPER ${JSON.stringify({ criteria, runs: runs.length, spentUsd })}\n`);
    process.stdout.write(`CAW_PAPER report and replies: ${out}\n`);
  });

  describe.for(ARMS)('%s arm', (arm) => {
    it.for(tasks.map((task) => [task.id, task] as const))('%s', async ([, task], context) => {
      const guide = readFileSync(GUIDE_PATH, 'utf8');
      const prompt = buildPrompt(task, arm, guide, canned);
      const own: ScoredRun[] = [];
      for (let attempt = 0; attempt < RUNS; attempt += 1) {
        context.skip(spentUsd >= SUITE_BUDGET_USD, 'the suite budget is spent');
        const cwd = temp('paper-cwd').path;
        const result = await runClaude({ program, args: trialArgs(), prompt, cwd, env, timeoutMs: RUN_TIMEOUT_MS });
        const stream = parseStream(result.stdout);
        spentUsd += stream.costUsd ?? 0;
        // A run that did not answer is no verdict on the guide: the trial stops here and says why.
        if (stream.finalText === null || stream.isError) {
          throw new Error(
            `claude did not answer (exit ${String(result.exitCode)}, ${stream.subtype ?? 'no result'}, timed out ${String(result.timedOut)})`,
          );
        }
        const run = scoreReply(task, arm, stream.finalText, canned);
        own.push(run);
        runs.push(run);
        appendFileSync(path.join(out, 'replies.jsonl'), `${JSON.stringify({ ...run, reply: stream.finalText })}\n`);
      }
      const passed = own.filter((run) => run.pass).length;
      expect(passed, own.flatMap((run) => run.reasons).join(', ')).toBeGreaterThanOrEqual(PASS_RUNS);
    });
  });
});
