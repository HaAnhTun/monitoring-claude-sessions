// What the live suite is asked to do and what it writes (CAW-133, design G3 5.6 and 5.8): the flags, the plan with its cost
// line, the summary of a run, the comparison with a baseline. All pure but the one writer.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

import { ARMS, type Arm } from './paper-score.ts';
import { SHELLS, type EvalTask, type Shell } from './tasks.ts';
import { THRESHOLDS } from './thresholds.ts';

export const HOSTS = ['spawn', 'terminal'] as const;
export type Host = (typeof HOSTS)[number];
const TARGETS = ['bundle', 'dev'] as const;

export interface EvalOptions {
  readonly dryRun: boolean;
  /** The dedicated Claude config folder; null in a dry run without one. */
  readonly configDir: string | null;
  readonly tasks: readonly string[] | null;
  readonly arms: readonly Arm[];
  readonly shells: readonly Shell[];
  readonly runs: number;
  readonly model: string;
  readonly budgetUsd: number;
  readonly suiteBudgetUsd: number;
  readonly baseline: string | null;
  readonly target: (typeof TARGETS)[number];
}

const VALUE_FLAGS = [
  '--config-dir',
  '--tasks',
  '--arms',
  '--shells',
  '--runs',
  '--model',
  '--budget-usd',
  '--suite-budget-usd',
  '--baseline',
  '--target',
];

function positive(flag: string, text: string, whole: boolean): number {
  const value = Number(text);
  if (!(value > 0) || (whole && !Number.isInteger(value))) {
    throw new Error(`${flag} needs a ${whole ? 'whole ' : ''}number above zero`);
  }
  return value;
}

function listed<const T extends string>(flag: string, text: string, allowed: readonly T[]): T[] {
  return text.split(',').map((word) => {
    const found = allowed.find((one) => one === word);
    if (found === undefined) throw new Error(`${flag} takes ${allowed.join(', ')}`);
    return found;
  });
}

/** The flags after `--` of `npm run evals:live`. */
export function parseOptions(flags: readonly string[]): EvalOptions {
  const values = new Map<string, string>();
  let dryRun = false;
  for (let at = 0; at < flags.length; at += 1) {
    const [flag = '', ...inline] = (flags[at] ?? '').split('=');
    if (flag === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (!VALUE_FLAGS.includes(flag)) throw new Error(`unknown flag ${flag}`);
    const value = inline.length > 0 ? inline.join('=') : flags[(at += 1)];
    if (value === undefined || value === '') throw new Error(`${flag} needs a value`);
    values.set(flag, value);
  }
  const given = <T>(flag: string, read: (text: string) => T, fallback: T): T => {
    const text = values.get(flag);
    return text === undefined ? fallback : read(text);
  };
  const configDir = values.get('--config-dir') ?? null;
  if (configDir === null && !dryRun) {
    throw new Error('--config-dir DIR is required: a Claude config folder made only for the evals');
  }
  return {
    dryRun,
    configDir,
    tasks: given<string[] | null>('--tasks', (text) => text.split(','), null),
    arms: given('--arms', (text) => listed('--arms', text, ARMS), [...ARMS]),
    shells: given('--shells', (text) => listed('--shells', text, SHELLS), [...SHELLS]),
    runs: given('--runs', (text) => positive('--runs', text, true), THRESHOLDS.runs),
    model: values.get('--model') ?? 'sonnet',
    budgetUsd: given('--budget-usd', (text) => positive('--budget-usd', text, false), THRESHOLDS.budgetUsd),
    suiteBudgetUsd: given(
      '--suite-budget-usd',
      (text) => positive('--suite-budget-usd', text, false),
      THRESHOLDS.suiteBudgetUsd,
    ),
    baseline: values.get('--baseline') ?? null,
    target: given('--target', (text) => listed('--target', text, TARGETS)[0] ?? 'bundle', 'bundle'),
  };
}

export interface PlanItem {
  readonly task: EvalTask;
  readonly arm: Arm;
  readonly shell: Shell;
  readonly host: Host;
}

/** Bash first, then the PowerShell variants, then the terminal host: a suite budget that runs out cuts the variants. */
export function buildPlan(options: EvalOptions, tasks: readonly EvalTask[]): PlanItem[] {
  const unknown = (options.tasks ?? []).filter((id) => !tasks.some((task) => task.id === id));
  if (unknown.length > 0) throw new Error(`no task ${unknown.join(', ')}`);
  const chosen = tasks.filter((task) => options.tasks?.includes(task.id) ?? true);
  const spawned = options.shells.flatMap((shell) =>
    options.arms.flatMap((arm) =>
      chosen
        .filter((task) => task.live.shells.includes(shell))
        .map((task): PlanItem => ({ task, arm, shell, host: 'spawn' })),
    ),
  );
  const arm = options.arms.includes('guide') ? 'guide' : (options.arms[0] ?? 'guide');
  const hosted = options.shells.includes('bash')
    ? chosen
        .filter((task) => task.live.terminalHost)
        .map((task): PlanItem => ({ task, arm, shell: 'bash', host: 'terminal' }))
    : [];
  return [...spawned, ...hosted];
}

const usd = (value: number): string => `$${value.toFixed(2)}`;

/** The plan of a run; its first line is the cost. */
export function renderPlan(options: EvalOptions, plan: readonly PlanItem[]): string {
  const runs = plan.length * options.runs;
  const unique = (values: readonly string[]): string => [...new Set(values)].join(', ');
  return [
    `cost: ${String(runs)} runs of at most ${usd(options.budgetUsd)} each; no run starts after ${usd(options.suiteBudgetUsd)}`,
    `model ${options.model}, target ${options.target}; a task passes with ${String(Math.min(THRESHOLDS.passRuns, options.runs))} of ${String(options.runs)} runs`,
    `arms: ${unique(plan.map((item) => item.arm))}`,
    `shells: ${unique(plan.map((item) => item.shell))}`,
    `budgets of a run, unless its task says otherwise: ${String(THRESHOLDS.commands)} commands, ${String(THRESHOLDS.bytesRead)} bytes read, ${String(THRESHOLDS.runTimeoutMs / 60_000)} minutes`,
    ...plan.map((item) => `  ${item.task.id}  ${item.arm}  ${item.shell}  ${item.host}`),
    'requests:',
    ...[...new Set(plan.map((item) => item.task))].map((task) => `  ${task.id}: ${task.request}`),
  ].join('\n');
}

// ---- the results

/** How far a planned item got: its verdict is fixed, or the suite was cut inside its runs or before the first one. */
const ITEM_STATES = ['decided', 'incomplete', 'not_run'] as const;

const RunSchema = z.strictObject({
  pass: z.boolean(),
  reasons: z.array(z.string()),
  commands: z.int().min(0),
  bytesRead: z.int().min(0),
  firstCommand: z.string().nullable(),
  verdict: z.string().nullable(),
  detectorHits: z.int().min(0),
  costUsd: z.number().nullable(),
  durationMs: z.number(),
});

export type RunRow = z.infer<typeof RunSchema> & {
  readonly task: string;
  readonly arm: Arm;
  readonly shell: Shell;
  readonly host: Host;
};

export const EvalSummarySchema = z.strictObject({
  version: z.literal(1),
  startedAt: z.string(),
  model: z.string(),
  claudeVersion: z.string(),
  /** The code stamp of the CLI and server under test. */
  bundleStamp: z.string(),
  thresholds: z.record(z.string(), z.number()),
  tasks: z.array(
    z.strictObject({
      id: z.string(),
      arm: z.enum(ARMS),
      shell: z.enum(SHELLS),
      host: z.enum(HOSTS),
      passed: z.boolean(),
      state: z.enum(ITEM_STATES),
      runs: z.array(RunSchema),
    }),
  ),
  suite: z.strictObject({
    passed: z.int().min(0),
    total: z.int().min(0),
    /** Planned tasks that are not decided: not run, or cut inside their runs. */
    undecided: z.int().min(0),
    /** Every planned task passed and the median of bytes read is within its threshold. */
    ok: z.boolean(),
    medianBytesRead: z.number().nullable(),
    detectorHits: z.int().min(0),
    costUsd: z.number().min(0),
  }),
});
export type EvalSummary = z.infer<typeof EvalSummarySchema>;
export type SummaryHead = Pick<EvalSummary, 'startedAt' | 'model' | 'claudeVersion' | 'bundleStamp'>;

function median(values: readonly number[]): number | null {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  const upper = sorted[middle];
  if (upper === undefined) return null;
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? upper) + upper) / 2;
}

/** What names one item of the plan, in its rows and in a summary. */
interface ItemName {
  readonly id: string;
  readonly arm: Arm;
  readonly shell: Shell;
  readonly host: Host;
}

const keyOf = ({ id, arm, shell, host }: ItemName): string => `${id} ${arm} ${shell} ${host}`;

/** A planned item, as far as the summary needs it. */
export type Planned = Omit<PlanItem, 'task'> & { readonly task: Pick<EvalTask, 'id'> };

/** Every item of `plan` is in the summary, with or without rows: a suite that was cut must not read as a whole one. */
export function summarize(
  head: SummaryHead,
  rows: readonly RunRow[],
  plan: readonly Planned[],
  runsPerItem: number = THRESHOLDS.runs,
): EvalSummary {
  const needed = Math.min(THRESHOLDS.passRuns, runsPerItem);
  const groups = new Map<string, { name: ItemName; rows: RunRow[] }>();
  for (const { task, arm, shell, host } of plan) {
    const name = { id: task.id, arm, shell, host };
    groups.set(keyOf(name), { name, rows: [] });
  }
  for (const row of rows) {
    const key = keyOf({ id: row.task, arm: row.arm, shell: row.shell, host: row.host });
    const group = groups.get(key);
    if (group === undefined) throw new Error(`a run of ${key}, which is not in the plan`);
    group.rows.push(row);
  }
  const tasks = [...groups.values()].map((group) => {
    const passes = group.rows.filter((row) => row.pass).length;
    const passed = passes >= needed;
    // decided: the runs that are left can no longer change the outcome
    const decided = passed || group.rows.length - passes > runsPerItem - needed;
    const open = group.rows.length === 0 ? ('not_run' as const) : ('incomplete' as const);
    // a plain object schema drops the names that say which task the row belongs to
    const runs = group.rows.map((row) => z.object(RunSchema.shape).parse(row));
    return { ...group.name, passed, state: decided ? ('decided' as const) : open, runs };
  });
  const passed = tasks.filter((task) => task.passed).length;
  const undecided = tasks.filter((task) => task.state !== 'decided').length;
  const bytes = median(rows.filter((row) => row.pass).map((row) => row.bytesRead));
  return {
    version: 1,
    ...head,
    thresholds: { ...THRESHOLDS },
    tasks,
    suite: {
      passed,
      total: tasks.length,
      undecided,
      ok: undecided === 0 && passed === tasks.length && bytes !== null && bytes <= THRESHOLDS.medianBytesRead,
      medianBytesRead: bytes,
      detectorHits: rows.reduce((sum, row) => sum + row.detectorHits, 0),
      costUsd: rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0),
    },
  };
}

/** `summary.json` of `dir`, written through a temporary file so that a reader never sees half of it. */
export function writeSummary(dir: string, summary: EvalSummary): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'summary.json');
  writeFileSync(`${file}.tmp`, `${JSON.stringify(EvalSummarySchema.parse(summary), null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return file;
}

/**
 * A task that passed and now fails, and a median of bytes read that rose by more than the tolerance. A task of either side
 * that the new run did not decide is listed as not run: it is neither a failure nor silently gone.
 */
export function compareBaseline(before: EvalSummary, after: EvalSummary) {
  const now = new Map(after.tasks.map((task) => [keyOf(task), task]));
  const regressions = before.tasks
    .filter((task) => {
      const found = now.get(keyOf(task));
      return task.passed && found?.state === 'decided' && !found.passed;
    })
    .map((task) => `${keyOf(task)} passed and now fails`);
  const notRun = [...new Set([...before.tasks, ...after.tasks].map(keyOf))].filter(
    (key) => now.get(key)?.state !== 'decided',
  );
  const was = before.suite.medianBytesRead;
  const is = after.suite.medianBytesRead;
  if (was !== null && is !== null && is > was * (1 + THRESHOLDS.bytesRegression)) {
    regressions.push(`the median of bytes read rose from ${String(was)} to ${String(is)}`);
  }
  const text = [
    `passed ${String(before.suite.passed)} of ${String(before.suite.total)} before, ${String(after.suite.passed)} of ${String(after.suite.total)} now`,
    `median of bytes read ${String(was)} before, ${String(is)} now`,
    ...regressions,
    ...notRun.map((key) => `not run: ${key}`),
  ].join('\n');
  return { regressions, notRun, text };
}

/** A stream as it may be kept: without the secrets of the harness and without a login code. */
export function redact(text: string, secrets: readonly string[]): string {
  const without = secrets.reduce((out, secret) => out.replaceAll(secret, '[redacted]'), text);
  return without.replaceAll(/#code=[\w-]+/g, '#code=[redacted]');
}
