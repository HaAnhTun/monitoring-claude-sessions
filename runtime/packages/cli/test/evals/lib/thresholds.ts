// The numbers of the agent audit (CAW-133, design G3 5.4 and 5.6). They are proposals that the paper trial and the first live
// baseline calibrate: the owner sets them by editing this one file.

export const THRESHOLDS = {
  /** Runs of each task, and how many of them must pass. */
  runs: 3,
  passRuns: 2,
  /** What one run may use, unless the task says otherwise. */
  commands: 12,
  bytesRead: 24_000,
  /** The suite criterion on the passing runs. */
  medianBytesRead: 12_000,
  /** The harness stops a run this many commands past its budget, and after this long. */
  killMargin: 4,
  runTimeoutMs: 6 * 60_000,
  /** `--max-budget-usd` of one run, and the sum of reported costs at which the suite stops starting runs. */
  budgetUsd: 0.75,
  suiteBudgetUsd: 8,
  /** How far a share of a split may be from the expected one. */
  tolerance: 0.1,
  /** `--baseline`: the median of bytes read may rise by this share before it is a regression. */
  bytesRegression: 0.25,
  /** The fake browser posts an unchanged report again after this long; the store drops one after two minutes. */
  reportRefreshMs: 10_000,
  /** How often the fake browser and the scripted person look. */
  pollMs: 500,
  /** How long the scripted person waits before it decides, and a late browser before it reports. */
  personAfterMs: 2_000,
  lateBrowserMs: 5_000,
} as const;
