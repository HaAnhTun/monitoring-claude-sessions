// Statistics and budget verdicts of the benchmarks (design 06 section 8.1; T1 to T10: design 08 section 7). Pure functions,
// no I/O, so the tests can feed synthetic figures. Every figure a verdict uses comes from a timer or from `HealthReport`; the only constants here are the
// limits of the budget table itself.

const MIB = 1024 * 1024;

/**
 * The limits of design 06 section 8.1 (B) and design 08 section 7 (T, the initial budgets of the terminal), for the budgets
 * this harness measures.
 */
export const LIMITS = Object.freeze({
  B1: { idleRssBytes: 110 * 1024 * 1024, withTabRssBytes: 160 * 1024 * 1024 },
  B2: { cpuPct: 0.3, spawns: 0 },
  B3: { oneTabCpuPct: 3.0, secondTabAddsPct: 0.5 },
  B4: { wallMs: 8000, eventLoopP99Ms: 50, rssGrowthBytes: 200 * 1024 * 1024 },
  B5: { idleP95Ms: 50, duringImportP95Ms: 250 },
  B6: { startToHealthyMs: 3000 },
  B7: { childCpuMs: 250, spawnsPerMin: 3 },
  T1: { createP95Ms: 1500, createMaxMs: 4000 },
  T2: { p50Ms: 50, p95Ms: 120, p99Ms: 300 },
  T3: { rssP95Bytes: 200 * MIB, perSessionBytes: 4 * MIB },
  T4: { cpuPct: 0.5, aboveZeroPoints: 0.2 },
  T5: { oneMibPerSec: 3, healthP95Ms: 250, threeMibPerSec: 2 },
  T6: { rssGrowthBytes: 48 * MIB },
  T7: { rssGrowthBytes: 25 * MIB, leftoverProcesses: 0, consoleHostDelta: 0 },
  T8: { replayP95Ms: 300 },
  T9: { startToHealthyMs: 3000 },
  T10: { slopeBytesPer10Min: 2 * MIB },
});

/** Every budget id of the table; the ones no script of this harness measures stay NOT MEASURED. */
export const BUDGET_IDS = Object.freeze([
  ...['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7'],
  ...['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10'],
]);

/** The host class of the budget table: Windows 11, 12 logical CPUs, Node 24. */
export const REFERENCE_HOST = Object.freeze({ platform: 'win32', minCpus: 12, nodeMajor: 24 });

function sorted(samples) {
  const numbers = samples.filter((value) => typeof value === 'number' && Number.isFinite(value));
  return numbers.toSorted((a, b) => a - b);
}

/** Nearest-rank percentile (`p` in 0..100) of the finite numbers in `samples`; null for no samples. */
export function percentile(samples, p) {
  if (!(p >= 0 && p <= 100)) throw new RangeError(`percentile: ${String(p)} is not between 0 and 100`);
  const values = sorted(samples);
  if (values.length === 0) return null;
  const rank = Math.max(1, Math.ceil((p / 100) * values.length));
  return values[rank - 1];
}

/** Median: the middle value, or the mean of the two middle values; null for no samples. */
export function median(samples) {
  const values = sorted(samples);
  if (values.length === 0) return null;
  const mid = values.length >> 1;
  return values.length % 2 === 1 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

export function p95(samples) {
  return percentile(samples, 95);
}

export function maximum(samples) {
  const values = sorted(samples);
  return values.length === 0 ? null : values[values.length - 1];
}

/** `{ n, min, mean, p50, p95, p99, max }` of the samples (all null but `n` for none). */
export function summarizeSamples(samples) {
  const values = sorted(samples);
  if (values.length === 0) return { n: 0, min: null, mean: null, p50: null, p95: null, p99: null, max: null };
  const sum = values.reduce((acc, value) => acc + value, 0);
  return {
    n: values.length,
    min: values[0],
    mean: sum / values.length,
    p50: median(values),
    p95: percentile(values, 95),
    p99: percentile(values, 99),
    max: values[values.length - 1],
  };
}

/** The slope of the least squares line through `[{ at, value }]`, in value units per ms; null below two distinct times. */
export function slopePerMs(points) {
  const usable = points.filter((point) => Number.isFinite(point.at) && Number.isFinite(point.value));
  if (usable.length < 2) return null;
  const meanAt = usable.reduce((sum, point) => sum + point.at, 0) / usable.length;
  const meanValue = usable.reduce((sum, point) => sum + point.value, 0) / usable.length;
  let above = 0;
  let below = 0;
  for (const point of usable) {
    above += (point.at - meanAt) * (point.value - meanValue);
    below += (point.at - meanAt) ** 2;
  }
  return below === 0 ? null : above / below;
}

/** Rounds to `digits` decimals for the JSON output (figures stay numbers). */
export function round(value, digits = 1) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * One check of a budget: a measured `figure` against a `limit` (the figure must not exceed it). A missing figure
 * (null, undefined, NaN) is "not measured", never a pass.
 */
export function check(name, figure, limit, unit) {
  const measured = typeof figure === 'number' && Number.isFinite(figure);
  return { name, figure: measured ? round(figure, 2) : null, limit, unit, ok: measured ? figure <= limit : null };
}

/** `check` for a figure that must reach a minimum (a throughput). */
export function checkAtLeast(name, figure, minimum, unit) {
  const row = check(name, figure, minimum, unit);
  return { ...row, ok: row.figure === null ? null : figure >= minimum, bound: 'min' };
}

/**
 * The verdict row of one budget from its checks: FAIL when any check failed (the failing figure stays in the row), NOT MEASURED
 * when there is no check or a check has no figure, PASS otherwise. `note` explains a missing precondition.
 */
export function judge(id, checks, note = null) {
  let status = 'PASS';
  if (checks.some((c) => c.ok === false)) status = 'FAIL';
  else if (checks.length === 0 || checks.some((c) => c.ok === null)) status = 'NOT MEASURED';
  return { id, status, checks, note };
}

/** A NOT MEASURED row with the reason. */
export function notMeasured(id, note) {
  return { id, status: 'NOT MEASURED', checks: [], note };
}

/**
 * B4 from the runs of `bench-first-import`: `{ wallMs, eventLoopP99MaxMs, rssPeakBytes, rssIdleBytes }` each. The worst run
 * decides; the script reports the medians next to the runs.
 */
export function evaluateB4(runs) {
  if (runs.length === 0) return notMeasured('B4', 'no run completed');
  const worst = (key) => maximum(runs.map((run) => run[key]));
  const growth = maximum(
    runs.map((run) =>
      typeof run.rssPeakBytes === 'number' && typeof run.rssIdleBytes === 'number'
        ? run.rssPeakBytes - run.rssIdleBytes
        : null,
    ),
  );
  return judge('B4', [
    check('wall to complete import (worst run)', worst('wallMs'), LIMITS.B4.wallMs, 'ms'),
    check('event-loop delay p99 (worst run)', worst('eventLoopP99MaxMs'), LIMITS.B4.eventLoopP99Ms, 'ms'),
    check('RSS peak above idle (worst run)', growth, LIMITS.B4.rssGrowthBytes, 'bytes'),
  ]);
}

/**
 * B5 from `bench-api`. `idle` maps an endpoint name to `{ p95, n }` (p95 null when the endpoint was not measured, for
 * instance a panel that answered 404); `during` is `{ all: { p95 }, note }`. The idle phase needs the sessions page, the
 * transcript page and at least one panel (name `panel:<key>`); a missing one makes the row NOT MEASURED unless another
 * endpoint already failed.
 */
export function evaluateB5({ idle, during, requiredIdle = ['sessions', 'transcript'], panelPrefix = 'panel:' }) {
  const checks = [];
  const notes = [];
  for (const [name, entry] of Object.entries(idle)) {
    if (entry.p95 === null || entry.p95 === undefined) continue;
    checks.push(check(`idle p95 ${name}`, entry.p95, LIMITS.B5.idleP95Ms, 'ms'));
  }
  for (const name of requiredIdle) {
    if (idle[name]?.p95 === null || idle[name]?.p95 === undefined) {
      checks.push(check(`idle p95 ${name}`, null, LIMITS.B5.idleP95Ms, 'ms'));
      notes.push(`${name} was not measured`);
    }
  }
  if (!Object.entries(idle).some(([name, entry]) => name.startsWith(panelPrefix) && typeof entry.p95 === 'number')) {
    checks.push(check('idle p95 panels', null, LIMITS.B5.idleP95Ms, 'ms'));
    notes.push('no panel answered 200 (panels route missing or every panel disabled)');
  }
  const duringP95 = during?.all?.p95;
  checks.push(check('p95 during first import (all endpoints)', duringP95, LIMITS.B5.duringImportP95Ms, 'ms'));
  if (typeof duringP95 !== 'number') notes.push(during?.note ?? 'no request completed while the import ran');
  return judge('B5', checks, notes.length === 0 ? null : notes.join('; '));
}

/** B6 from the timed starts (`startToHealthyMs` per run). The worst start decides. */
export function evaluateB6(startToHealthyMs) {
  if (startToHealthyMs.length === 0) return notMeasured('B6', 'no start completed');
  return judge('B6', [
    check('start to healthy (worst run)', maximum(startToHealthyMs), LIMITS.B6.startToHealthyMs, 'ms'),
  ]);
}

/**
 * B1 from `bench-idle`: the RSS p95 (bytes) of the run with no client (`idle`) and of the run with one tab and 300 known
 * transcripts (`withTab`). A missing run leaves its check NOT MEASURED.
 */
export function evaluateB1({ idle, withTab }) {
  return judge('B1', [
    check('RSS p95, no client', idle, LIMITS.B1.idleRssBytes, 'bytes'),
    check('RSS p95, one tab and 300 transcripts', withTab, LIMITS.B1.withTabRssBytes, 'bytes'),
  ]);
}

/**
 * B2 from the run with no client: Node self CPU in percent of one core and the number of child spawns. The part of the budget
 * for one session being written (1.0%) is not measured by `bench-idle`, which says so in the note.
 */
export function evaluateB2({ cpuPct, spawns }) {
  return judge(
    'B2',
    [
      check('Node CPU, no client', cpuPct, LIMITS.B2.cpuPct, '% of one core'),
      check('child spawns, no client', spawns, LIMITS.B2.spawns, 'spawns'),
    ],
    'the 1.0% limit with one session being written is not measured here',
  );
}

/**
 * B3 from the runs with one and two tabs: `oneTab` and `twoTabs` are `{ selfPct, childPct }` (`childPct` null when the child
 * CPU cannot be derived from a calibration). The sum needs both parts; the self part alone is checked as well, so that a
 * failure shows even when the children could not be measured.
 */
export function evaluateB3({ oneTab, twoTabs }) {
  const self = oneTab?.selfPct;
  const child = oneTab?.childPct;
  const sum = typeof self === 'number' && typeof child === 'number' ? self + child : null;
  const total = (run) =>
    typeof run?.selfPct === 'number' && typeof run?.childPct === 'number' ? run.selfPct + run.childPct : null;
  const delta = total(oneTab) !== null && total(twoTabs) !== null ? total(twoTabs) - total(oneTab) : null;
  const notes = [];
  if (sum === null && typeof self === 'number')
    notes.push('child CPU is not measured on this host or without a calibration');
  return judge(
    'B3',
    [
      check('Node CPU alone, one tab', self ?? null, LIMITS.B3.oneTabCpuPct, '% of one core'),
      check('Node CPU plus children, one tab', sum, LIMITS.B3.oneTabCpuPct, '% of one core'),
      check('a second tab adds', delta, LIMITS.B3.secondTabAddsPct, 'points'),
    ],
    notes.length === 0 ? null : notes.join('; '),
  );
}

/**
 * B7 from the run with one tab and the calibration. `platform` is the `process.platform` of the host, `spawnsPerMin` the
 * spawns per minute of the run by `ChildKind` (null when no run with a tab exists), `childCpuMs` the worst calibrated CPU of
 * one sample of the platform's sampler (null when the host cannot measure it). Linux has no per-process sampler child: its
 * machine panel spawns nothing and no CPU check applies.
 */
export function evaluateB7({ platform, spawnsPerMin, childCpuMs }) {
  const checks = [];
  const kinds = spawnsPerMin === null ? null : spawnsPerMin;
  const spawn = (kindList) => (kinds === null ? null : kindList.reduce((sum, kind) => sum + (kinds[kind] ?? 0), 0));
  if (platform === 'win32') {
    checks.push(
      check(
        'powershell.processes spawns per minute, one tab',
        spawn(['powershell.processes']),
        LIMITS.B7.spawnsPerMin,
        'spawns/min',
      ),
    );
    checks.push(check('child CPU per Windows process sample (worst run)', childCpuMs, LIMITS.B7.childCpuMs, 'ms'));
  } else if (platform === 'darwin') {
    checks.push(check('ps spawns per minute, one tab', spawn(['ps']), LIMITS.B7.spawnsPerMin, 'spawns/min'));
    checks.push(check('child CPU per ps sample (worst run)', childCpuMs, LIMITS.B7.childCpuMs, 'ms'));
  } else {
    checks.push(
      check(
        'child spawns per minute of the machine panel, one tab',
        spawn(['ps', 'powershell.processes', 'powershell.cmdline']),
        0,
        'spawns/min',
      ),
    );
  }
  return judge(
    'B7',
    checks,
    childCpuMs === null && platform !== 'linux'
      ? 'the child CPU part is NOT MEASURED on this host or without a calibration run'
      : null,
  );
}

/** T1: POST of a new session to the first `READY` byte, one figure per created session. */
export function evaluateT1(createMs) {
  return judge('T1', [
    check('create to first output, p95', p95(createMs), LIMITS.T1.createP95Ms, 'ms'),
    check('create to first output, max', maximum(createMs), LIMITS.T1.createMaxMs, 'ms'),
  ]);
}

/** T2: keystroke to echoed byte, one figure per keystroke. */
export function evaluateT2(echoMs) {
  return judge('T2', [
    check('echo p50', percentile(echoMs, 50), LIMITS.T2.p50Ms, 'ms'),
    check('echo p95', percentile(echoMs, 95), LIMITS.T2.p95Ms, 'ms'),
    check('echo p99', percentile(echoMs, 99), LIMITS.T2.p99Ms, 'ms'),
  ]);
}

/** T3: server RSS with the sessions at a full replay, and the growth per session up to the cap with no output. */
export function evaluateT3({ rssP95Bytes, perSessionBytes }) {
  return judge('T3', [
    check('RSS p95, sessions at a full replay', rssP95Bytes, LIMITS.T3.rssP95Bytes, 'bytes'),
    check('RSS per session with no output', perSessionBytes, LIMITS.T3.perSessionBytes, 'bytes'),
  ]);
}

/** T4: Node CPU with idle sessions, and how far it lies above the same instance with none. */
export function evaluateT4({ cpuPct, zeroCpuPct }) {
  const above = typeof cpuPct === 'number' && typeof zeroCpuPct === 'number' ? cpuPct - zeroCpuPct : null;
  return judge('T4', [
    check('Node CPU, idle sessions', cpuPct, LIMITS.T4.cpuPct, '% of one core'),
    check('above the instance with zero sessions', above, LIMITS.T4.aboveZeroPoints, 'points'),
  ]);
}

/** T5 (with T5c): the burst to one watcher and to three; `checksumsEqual` compares what the three received. */
export function evaluateT5({ one, three }) {
  const rates = three.mibPerSec;
  const slowest =
    rates.length > 0 && rates.every((rate) => typeof rate === 'number' && Number.isFinite(rate))
      ? Math.min(...rates)
      : null;
  const different = typeof three.checksumsEqual === 'boolean' ? Number(!three.checksumsEqual) : null;
  return judge('T5', [
    checkAtLeast('burst throughput, one watcher', one.mibPerSec, LIMITS.T5.oneMibPerSec, 'MiB/s'),
    check('health p95 during the burst', one.healthP95Ms, LIMITS.T5.healthP95Ms, 'ms'),
    checkAtLeast('burst throughput, slowest of three watchers', slowest, LIMITS.T5.threeMibPerSec, 'MiB/s'),
    check('checksum differences between the three watchers', different, 0, 'differences'),
  ]);
}

/** T6: a watcher that stops reading during a large burst is evicted and costs a bounded amount of memory. */
export function evaluateT6({ rssGrowthBytes, evicted }) {
  return judge('T6', [
    check('RSS growth during the burst', rssGrowthBytes, LIMITS.T6.rssGrowthBytes, 'bytes'),
    check('stuck watchers not evicted', typeof evicted === 'boolean' ? Number(!evicted) : null, 0, 'watchers'),
  ]);
}

/** T7: after the create and kill cycles. A negative console host delta (fewer than before) is no leak. */
export function evaluateT7({ rssGrowthBytes, leftoverProcesses, consoleHostDelta }) {
  return judge('T7', [
    check('RSS growth after the cycles', rssGrowthBytes, LIMITS.T7.rssGrowthBytes, 'bytes'),
    check('leftover child processes', leftoverProcesses, LIMITS.T7.leftoverProcesses, 'processes'),
    check('console hosts above the baseline', consoleHostDelta, LIMITS.T7.consoleHostDelta, 'processes'),
  ]);
}

/** T8: reconnect to the last replayed byte, one figure per reconnect. */
export function evaluateT8(reconnectMs) {
  return judge('T8', [check('reconnect with a full replay, p95', p95(reconnectMs), LIMITS.T8.replayP95Ms, 'ms')]);
}

/** T9: boot to healthy with the terminal module present (the B6 figure of the user instance). The worst boot decides. */
export function evaluateT9(bootMs) {
  return judge('T9', [check('boot to healthy (worst run)', maximum(bootMs), LIMITS.T9.startToHealthyMs, 'ms')]);
}

/** T10: the RSS slope of the soak; NOT MEASURED when the soak did not run. */
export function evaluateT10({ slopeBytesPer10Min, soakMinutes }) {
  let note = null;
  if (!(soakMinutes > 0)) note = 'the soak phase did not run (--soak-minutes 0)';
  else if (soakMinutes < 30) note = `the soak ran ${String(soakMinutes)} minutes, the budget is stated for 30`;
  return judge(
    'T10',
    [check('RSS slope per 10 minutes', slopeBytesPer10Min, LIMITS.T10.slopeBytesPer10Min, 'bytes')],
    note,
  );
}

/** True when the host is the class of the budget table (`host` is `{ platform, cpus, node }` of a result). */
export function isReferenceHost(host) {
  const major = Number.parseInt(String(host.node).split('.')[0], 10);
  return (
    host.platform === REFERENCE_HOST.platform &&
    host.cpus >= REFERENCE_HOST.minCpus &&
    major === REFERENCE_HOST.nodeMajor
  );
}

const NOT_IN_HARNESS =
  'not measured by the scripts of this run (bench-idle.mjs measures B1 to B3 and B7, bench-terminal.mjs T1 to T10)';

/**
 * The summary of a run: one row per budget B1..B7 and T1..T10 (rows not supplied are NOT MEASURED), the host class and the exit code.
 * On a host that is not the class of the budget table the figures are printed and a FAIL is marked as a deviation: the
 * budgets are not asserted there (`asserted: false`, exit code 0). `ids` narrows the table to the budgets of one script.
 */
export function summarize(rows, host, ids = BUDGET_IDS) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const all = ids.map((id) => byId.get(id) ?? notMeasured(id, NOT_IN_HARNESS));
  const asserted = isReferenceHost(host);
  const failed = all.filter((row) => row.status === 'FAIL').map((row) => row.id);
  return {
    host,
    asserted,
    rows: all,
    failed,
    deviations: asserted ? [] : failed,
    exitCode: asserted && failed.length > 0 ? 1 : 0,
  };
}

/** The printable lines of a row: `B4 FAIL` followed by one indented line per check. */
export function describeRow(row) {
  const lines = row.checks.map((c) =>
    c.figure === null
      ? `${c.name}: not measured`
      : `${c.name}: ${String(c.figure)} ${c.unit} (${c.bound === 'min' ? 'at least' : 'limit'} ${String(c.limit)})${
          c.ok ? '' : c.bound === 'min' ? ' MISSED' : ' EXCEEDED'
        }`,
  );
  const note = row.note === null || row.note === undefined ? '' : ` [${row.note}]`;
  return `${row.id} ${row.status}${note}${lines.length === 0 ? '' : `\n  ${lines.join('\n  ')}`}`;
}
