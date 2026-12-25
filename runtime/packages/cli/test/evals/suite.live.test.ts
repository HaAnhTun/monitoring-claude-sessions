// The opt-in agent audit (CAW-133, design G3 5.6): the real `claude` asks a real user instance for layout changes, a fake
// browser reports them and a scripted person decides. It costs money and is stochastic, so it is in no project and no gate.
// From `runtime/`, after `npm run build`:
//
//   npm run evals:live -- --dry-run                                   the plan and its cost, nothing is started
//   CAW_REAL_CLAUDE=1 npm run evals:live -- --config-dir <folder>     a Claude config folder made only for this, logged in
//
// Other flags: `--tasks a,b`, `--arms guide,help-only`, `--shells bash,powershell`, `--runs N`, `--model NAME`,
// `--budget-usd N`, `--suite-budget-usd N`, `--baseline summary.json`, `--target bundle|dev` (the committed bundle, refused
// when it is not current, or the built CLI). Without `--config-dir` the file skips itself, so running every eval file with
// `CAW_REAL_CLAUDE=1` set never starts the suite by accident.
//
// Results go to `results/<UTC>/` beside this file (git-ignored): `summary.json` and the stream of every run without the
// secrets of the harness. A task passes with two of its three runs; the count is recorded and fails nothing. Only a
// regression against `--baseline` fails the run. A task that the suite budget or a thrown run left undecided is counted in
// `suite.undecided`, makes `suite.ok` false and is listed as not run against a baseline.
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

import { killAllTracked } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { findClaude, type ClaudeProgram } from './lib/claude-run.ts';
import { requireRealClaude } from './lib/guard.ts';
import { resolveEvalTarget, runEval, type EvalTarget } from './lib/instance.ts';
import {
  EvalSummarySchema,
  buildPlan,
  compareBaseline,
  parseOptions,
  renderPlan,
  summarize,
  writeSummary,
  type EvalOptions,
  type PlanItem,
  type RunRow,
} from './lib/report.ts';
import { EVALS_DIR, loadCanned, loadTasks } from './lib/tasks.ts';
import { THRESHOLDS } from './lib/thresholds.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    /** What follows `--` on the command line, passed on by `vitest.evals.config.ts`. */
    evalFlags: string[];
  }
}

const FLAGS = inject('evalFlags');
const DRY = FLAGS.includes('--dry-run');
const LIVE = !DRY && FLAGS.some((flag) => flag.startsWith('--config-dir'));
/** A run and the start and the stop of its app. */
const ITEM_RUN_MS = THRESHOLDS.runTimeoutMs + 3 * 60_000;

describe.skipIf(!DRY)('the plan of the agent audit (--dry-run)', () => {
  it('prints the plan, the arms, the shells and the budgets without calling a model', () => {
    const options = parseOptions(FLAGS);
    const plan = buildPlan(options, loadTasks());
    expect(plan.length).toBeGreaterThan(0);
    process.stdout.write(`${renderPlan(options, plan)}\n`);
  });
});

describe.skipIf(!LIVE)('the agent audit (CAW_REAL_CLAUDE=1, never in CI)', () => {
  const tasks = loadTasks();
  const canned = loadCanned();
  // a skipped suite is still collected: the flags are read only when it runs
  const options: EvalOptions | null = LIVE ? parseOptions(FLAGS) : null;
  const plan: PlanItem[] = options === null ? [] : buildPlan(options, tasks);
  const rows: RunRow[] = [];
  const head = { startedAt: new Date().toISOString(), model: options?.model ?? '', claudeVersion: '', bundleStamp: '' };
  let program: ClaudeProgram;
  let target: EvalTarget;
  let configDir = '';
  let out = '';
  let spentUsd = 0;

  beforeAll(async () => {
    if (options === null) return;
    configDir = requireRealClaude({ ...process.env, CLAUDE_CONFIG_DIR: options.configDir ?? '' });
    process.stdout.write(`${renderPlan(options, plan)}\n`);
    program = findClaude({ env: process.env, platform: process.platform });
    target = await resolveEvalTarget(options.target);
    const version = await promisify(execFile)(program.file, [...program.prefix, '--version']);
    head.claudeVersion = version.stdout.trim();
    head.bundleStamp = target.codeStamp;
    out = path.join(EVALS_DIR, 'results', head.startedAt.replaceAll(/[-:]|\.\d+/g, ''));
    mkdirSync(out, { recursive: true });
  }, 120_000);

  afterAll(async () => {
    await killAllTracked();
  }, 180_000);

  async function runOnce(item: PlanItem, attempt: number, set: EvalOptions): Promise<RunRow> {
    const { task, arm, shell, host } = item;
    const outcome = await runEval(item, {
      program,
      target,
      configDir,
      model: set.model,
      budgetUsd: set.budgetUsd,
      timeoutMs: THRESHOLDS.runTimeoutMs,
      canned,
      env: process.env,
    });
    writeFileSync(path.join(out, `${task.id}-${arm}-${shell}-${host}-${String(attempt)}.jsonl`), outcome.stream);
    // a run the harness ended reports no cost: its whole budget is counted against the suite
    spentUsd += outcome.costUsd ?? (outcome.stopped === null ? 0 : set.budgetUsd);
    head.model = outcome.model ?? head.model;
    const { score, verdict, costUsd, durationMs } = outcome;
    return { task: task.id, arm, shell, host, ...score, reasons: [...score.reasons], verdict, costUsd, durationMs };
  }

  const labelled = plan.map((item) => [`${item.task.id} ${item.arm} ${item.shell} ${item.host}`, item] as const);

  it.for(labelled)('%s', { timeout: (options?.runs ?? 1) * ITEM_RUN_MS }, async ([, item], context) => {
    if (options === null) return;
    for (let attempt = 1; attempt <= options.runs; attempt += 1) {
      context.skip(spentUsd >= options.suiteBudgetUsd, 'the suite budget is spent');
      rows.push(await runOnce(item, attempt, options));
      // written after every run, so that a suite that is stopped keeps what it measured
      writeSummary(out, summarize(head, rows, plan, options.runs));
    }
  });

  it('records the summary and holds it against the baseline', () => {
    if (options === null) return;
    const summary = summarize(head, rows, plan, options.runs);
    const file = writeSummary(out, summary);
    process.stdout.write(`CAW_EVALS ${JSON.stringify({ ...summary.suite, spentUsd })}\n`);
    process.stdout.write(`CAW_EVALS summary: ${file}\n`);
    expect(rows.length).toBeGreaterThan(0);
    if (options.baseline === null) return;
    const before = EvalSummarySchema.parse(JSON.parse(readFileSync(options.baseline, 'utf8')));
    const compared = compareBaseline(before, summary);
    process.stdout.write(`${compared.text}\n`);
    expect(compared.regressions).toEqual([]);
  });
});
