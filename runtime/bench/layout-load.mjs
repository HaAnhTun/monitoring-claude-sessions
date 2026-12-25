// The A/B load benchmark of the layout surface (CAW-130): what layout customization costs a terminal. One user instance is
// started in the hermetic sandbox of the testkit with the fake claude on its PATH. One session floods its output without a
// pause; on a second one, keys are sent one at a time and timed until they are echoed. Each round measures four phases:
//   off    customization is off, and the page asks for the layout once a minute
//   idle   customization is on, the built-in layout applied, nothing waits; the page polls the layout
//   worst  a document at the limits is applied and 20 proposals wait (staged by `layout propose`); the page polls
//   data   eight `caw.data` panels with different queries are applied; the page polls, and their sources are asked every
//          5 seconds, two at a time, as the page asks them (ADR 0132)
// The figure of a phase is the median over the rounds of its echo p99. The budget is relative: idle, worst and data may be at most
// 10 percent above the baseline `off` of the same run; no limit is ever written from a measurement. As for every budget, it
// is asserted on the reference host only, and a busy machine gives figures that mean nothing.
// Usage: node bench/layout-load.mjs [--rounds 3] [--keys 200] [--launcher <path>] [--mode dev|bundle] [--report-only]
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

import { bootstrap, intOption, withUserInstance } from './lib/instance.mjs';
import { check, describeRow, judge, median, percentile, round, summarize, summarizeSamples } from './lib/stats.mjs';
import { loadTestkit, writeResult } from './lib/target.mjs';
import { openLoadClient, createStreamWatch } from './lib/terminal-load.mjs';

export const PHASES = Object.freeze(['off', 'idle', 'worst', 'data']);
/** A phase with customization on may have at most this share of the baseline p99. */
export const BUDGET_RATIO = 1.1;
export const BUDGET_IDS = Object.freeze({ idle: 'L1', worst: 'L2', data: 'L3' });
export const PROPOSALS = 20;
export const WORST_ID = 'load-worst';
/** The two intervals of the page: its poll while customization is on, and while it is off. */
export const PAGE_POLL_MS = Object.freeze({ on: 2000, off: 60_000 });
/** The shortest refresh of a data panel, and how many of their requests the page has in flight (the data limits). */
export const DATA_REFRESH_MS = 5000;
export const DATA_SLOTS = 2;
export const DATA_ID = 'load-data';

const text = (field) => ({ field, render: 'text' });
const columns = (...fields) => ({ kind: 'table', columns: fields.map((field) => ({ ...text(field), title: field })) });
const lines = (field) => ({ kind: 'list', primary: text(field) });
const tile = (field) => ({ label: field, value: { agg: 'value', field }, render: 'number' });

/** One panel per source that costs a query of its own; `path` is the route of its source. */
export const DATA_PANELS = Object.freeze(
  [
    ['running', '/api/v3/sessions', 'sessions', { state: 'active', limit: 20 }, columns('label')],
    ['latest', '/api/v3/sessions', 'sessions', { sort: 'lastActivity', dir: 'desc', limit: 100 }, lines('label')],
    ['agents', '/api/v3/agents', 'agents', { limit: 100 }, columns('label')],
    ['events', '/api/v3/events', 'events', { range: '24h', limit: 100 }, lines('summary')],
    ['work', '/api/v3/work-items', 'work-items', {}, columns('title')],
    [
      'usage',
      '/api/v3/analytics/usage',
      'usage',
      { range: '24h', groupBy: 'model' },
      { kind: 'stats', tiles: [tile('totals.sessions')] },
    ],
    ['tools', '/api/v3/analytics/tools', 'tools', { range: '7d', limit: 50 }, columns('toolName')],
    ['alerts', '/api/v3/alerts', 'alerts', { status: ['open', 'resolved'], limit: 50 }, columns('title')],
  ].map(([id, path, source, query, view]) =>
    Object.freeze({ id, path, config: { source, query, refreshSeconds: DATA_REFRESH_MS / 1000, view } }),
  ),
);

/** The requests of the panels as the page writes them: keys sorted, a list as one value with commas. */
export function dataUrls() {
  return DATA_PANELS.map(({ path, config }) => {
    const pairs = Object.keys(config.query)
      .sort()
      .map((key) => `${key}=${encodeURIComponent([config.query[key]].flat().join(','))}`);
    return pairs.length === 0 ? path : `${path}?${pairs.join('&')}`;
  });
}

/** Runs the tasks in their order with at most `slots` of them at once. */
export async function runLimited(tasks, slots) {
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const task = tasks[next];
      next += 1;
      await task();
    }
  };
  await Promise.all(Array.from({ length: Math.min(slots, tasks.length) }, worker));
}

const TAB_GROUPS = Object.freeze([12, 10]);
const NOTE_CHARS = 3900;
const KEY_SPACING_MS = 20;
/** Letters that no control sequence of the console host ends with, so an echo is not mistaken for a cursor movement. */
const KEYS = 'qwzvkj';
const FLOOD_KIB = 256;
export const WARMUP_MS = 3000;

const long = (word, index) => `${word} ${String(index).padStart(2, '0')} `.padEnd(72, 'x');
const title = (index) => ({ en: long('Panel', index), vi: long('Bang', index) });

/** The panel types a document may hold many times, each with the largest config its fields take. */
const MANY = Object.freeze([
  ['caw.activity', { onlyErrors: false, limit: 50 }],
  ['caw.errors', { limit: 10 }],
  ['caw.health', {}],
  ['caw.monitor', {}],
  ['caw.tasks', {}],
  ['caw.tokens.usage', {}],
]);

const weighted = (node) => ({ size: { weight: 1 }, node });
const column = (first, second) => ({ type: 'split', dir: 'column', children: [weighted(first), weighted(second)] });

/**
 * A layout at the limits of the format: the most panels, a deep tree, a full tab group and a nearly full one, long titles
 * in both languages, every panel type that may repeat, and notes near their byte limit.
 */
export function worstCaseLayout(id = WORST_ID) {
  const panels = {
    projects: { use: 'caw.projects', title: title(0), config: {} },
    terminal: { use: 'caw.terminal', title: title(1), config: { bind: 'selected' } },
  };
  const groups = TAB_GROUPS.map((count, group) => {
    const items = Array.from({ length: count }, (_, i) => `panel-${String(group)}-${String(i)}`);
    for (const [i, item] of items.entries()) {
      const [use, config] = MANY[(group + i) % MANY.length];
      panels[item] = { use, title: title(2 + group * TAB_GROUPS[0] + i), config };
    }
    return { type: 'tabs', active: items[0], items };
  });
  const [first, second] = groups;
  const terminal = { type: 'panel', id: 'terminal' };
  return {
    schema: 'caw.layout/1',
    id,
    title: title(99),
    description: title(98),
    'x-note': 'n'.repeat(NOTE_CHARS),
    root: {
      type: 'split',
      dir: 'row',
      children: [
        { size: { px: 320 }, min: { px: 240 }, node: { type: 'panel', id: 'projects' } },
        weighted(column(terminal, column(first, second))),
      ],
    },
    panels,
  };
}

/** The built-in layout with the eight data panels, four under the project list and four under the terminal. */
export function dataLayout(id = DATA_ID) {
  const panels = {
    projects: { use: 'caw.projects', title: title(0), config: {} },
    terminal: { use: 'caw.terminal', title: title(1), config: { bind: 'selected' } },
  };
  for (const [i, { id: panel, config }] of DATA_PANELS.entries()) {
    panels[panel] = { use: 'caw.data', title: title(2 + i), config };
  }
  const leaf = (panel) => ({ type: 'panel', id: panel });
  const four = (from) => {
    const [a, b, c, d] = DATA_PANELS.slice(from, from + 4).map((panel) => leaf(panel.id));
    return column(column(a, b), column(c, d));
  };
  return {
    schema: 'caw.layout/1',
    id,
    title: title(99),
    root: {
      type: 'split',
      dir: 'row',
      children: [
        { size: { px: 320 }, min: { px: 240 }, node: column(leaf('projects'), four(0)) },
        weighted(column(leaf('terminal'), four(4))),
      ],
    },
    panels,
  };
}

/** `count` candidates on `base` that differ from it and from each other. */
export function proposalDocuments(base, count = PROPOSALS) {
  return Array.from({ length: count }, (_, i) => ({ ...base, title: title(100 + i) }));
}

/**
 * The verdicts of one run from `{ off, idle, worst, data }`, each a list of rounds of echo times in ms. A phase without figures, or
 * no baseline, is NOT MEASURED and never a pass.
 */
export function evaluateLoad(samples) {
  const p99Of = (phase) => median((samples[phase] ?? []).map((rows) => percentile(rows, 99)));
  const baseline = p99Of('off');
  return PHASES.filter((phase) => phase !== 'off').map((phase) => {
    const figure = p99Of(phase);
    const name = `echo p99 ${phase} against ${String(BUDGET_RATIO)} of off`;
    if (baseline === null) return judge(BUDGET_IDS[phase], [check(name, null, 0, 'ms')], 'no baseline was measured');
    return judge(BUDGET_IDS[phase], [check(name, figure, round(baseline * BUDGET_RATIO, 2), 'ms')]);
  });
}

// ---- the run -----------------------------------------------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const log = (text) => process.stderr.write(`layout-load: ${text}\n`);

async function post(ctx, urlPath, body) {
  const reply = await ctx.api.post(urlPath, body);
  if (reply.status !== 200) throw new Error(`${urlPath} answered ${String(reply.status)}`);
  return reply.json;
}

/** The layout as a page asks for it, with the ETag of its last answer, until `stop()`. */
function pollLayout(ctx, everyMs) {
  let running = true;
  let etag = null;
  let timer = null;
  let asked = 0;
  const ask = async () => {
    const reply = await ctx.api.get('/api/v3/layout', etag === null ? {} : { 'If-None-Match': etag });
    etag = reply.headers.etag ?? etag;
    asked += 1;
    if (running) timer = setTimeout(() => void ask().catch(() => undefined), everyMs);
  };
  const first = ask().catch(() => undefined);
  return async () => {
    running = false;
    await first;
    clearTimeout(timer);
    return asked;
  };
}

async function openSession(ctx) {
  const { name } = await ctx.app.createSession(ctx.folder);
  const watch = createStreamWatch();
  const ready = watch.until('READY pid=', { timeoutMs: 30_000 });
  const client = await openLoadClient({ port: ctx.app.port, name, cookie: ctx.cookie, watch });
  await ready;
  return { name, client };
}

/** The sources of the data panels, asked every `DATA_REFRESH_MS` until `stop()`; a round that still runs is not doubled. */
function pollData(ctx) {
  let running = true;
  let timer = null;
  let asked = 0;
  let failed = 0;
  let current = Promise.resolve();
  const tasks = dataUrls().map((url) => async () => {
    const reply = await ctx.api.get(url);
    asked += 1;
    if (reply.status !== 200) failed += 1;
  });
  const round = () => {
    const started = performance.now();
    current = runLimited(tasks, DATA_SLOTS)
      .catch(() => {
        failed += 1;
      })
      .then(() => {
        if (running) timer = setTimeout(round, Math.max(0, DATA_REFRESH_MS - (performance.now() - started)));
      });
  };
  round();
  return async () => {
    running = false;
    await current;
    clearTimeout(timer);
    // a phase whose panels were not answered measured something else
    if (failed > 0) throw new Error(`${String(failed)} data requests failed`);
    return asked;
  };
}

/** Keeps one session writing until `stop()`; resolves how many bursts it wrote. */
function flood(client, done) {
  let running = true;
  let bursts = 0;
  const loop = (async () => {
    while (running) {
      const seen = client.until(done, { timeoutMs: 120_000 });
      client.send(`/burst ${String(FLOOD_KIB)}\r`);
      await seen;
      bursts += 1;
    }
  })();
  // a failure in the middle of a phase is reported by the stop, not by an unhandled rejection
  loop.catch(() => undefined);
  return async () => {
    running = false;
    await loop;
    return bursts;
  };
}

async function echoTimes(client, keys) {
  const times = [];
  for (let i = 0; i < keys; i += 1) {
    const key = KEYS[i % KEYS.length];
    const echoed = client.until(key, { timeoutMs: 30_000 });
    const t0 = performance.now();
    client.send(key);
    times.push(round((await echoed).at - t0, 2));
    await sleep(Math.max(0, KEY_SPACING_MS - (performance.now() - t0)));
  }
  return times;
}

/** One phase: the echo times while one session floods and the page polls. Its polls end with it, also when it fails. */
export async function measure(ctx, sessions, keys, done, pollMs, { data = false } = {}) {
  const stopPolling = pollLayout(ctx, pollMs);
  let stopData = null;
  const stopFlood = flood(sessions.flood.client, done);
  try {
    await sleep(WARMUP_MS);
    // not before: the next round is 5 s after the first, and a short window would end with none in it
    if (data) stopData = pollData(ctx);
    return await echoTimes(sessions.echo.client, keys);
  } finally {
    try {
      log(`${String(await stopFlood())} bursts`);
    } finally {
      // also after a flood that failed: a poll that goes on keeps the run, and its machine lock, alive for ever
      log(`${String(await stopPolling())} layout reads`);
      if (stopData !== null) log(`${String(await stopData())} data requests`);
    }
  }
}

function writeLayout(ctx, id, document) {
  const layouts = path.join(ctx.app.paths.instanceDir, 'customize', 'layouts');
  mkdirSync(layouts, { recursive: true });
  writeFileSync(path.join(layouts, `${id}.json`), `${JSON.stringify(document)}\n`);
}

/** Writes the document at the limits, applies it and stages the proposals as an agent does. */
async function loadWorstCase(ctx) {
  const base = worstCaseLayout();
  writeLayout(ctx, WORST_ID, base);
  await post(ctx, '/api/v3/layout/switch', { id: WORST_ID });
  for (const [i, candidate] of proposalDocuments(base).entries()) {
    const file = path.join(ctx.app.root, `candidate-${String(i)}.json`);
    writeFileSync(file, `${JSON.stringify(candidate)}\n`);
    const run = await ctx.app.runCli(['layout', 'propose', '--doc', file, '--request', 'load benchmark', '--json']);
    if (run.code !== 0) throw new Error(`layout propose exited ${String(run.code)}`);
  }
  // the app sees the files at its next tick
  for (let tries = 0; tries < 100; tries += 1) {
    const reply = await ctx.api.get('/api/v3/layout');
    if (reply.json?.pendingCount === PROPOSALS) return;
    await sleep(100);
  }
  throw new Error(`the app does not show ${String(PROPOSALS)} waiting proposals`);
}

async function clearWorstCase(ctx) {
  const list = await ctx.api.get('/api/v3/layout/proposals');
  for (const { id } of list.json?.proposals ?? []) await post(ctx, `/api/v3/layout/proposals/${id}/reject`, {});
  await post(ctx, '/api/v3/layout/switch', { id: 'default' });
}

const enable = (ctx, enabled) => post(ctx, '/api/v3/layout/settings', { enabled });

/** Fills `samples` round by round, so a run that fails keeps what it measured. */
async function runRounds(ctx, rounds, keys, samples) {
  const { burstExpected } = await loadTestkit();
  const done = burstExpected(FLOOD_KIB).done;
  const sessions = { flood: await openSession(ctx), echo: await openSession(ctx) };
  try {
    for (let run = 1; run <= rounds; run += 1) {
      log(`round ${String(run)} of ${String(rounds)}`);
      await enable(ctx, false);
      samples.off.push(await measure(ctx, sessions, keys, done, PAGE_POLL_MS.off));
      await enable(ctx, true);
      samples.idle.push(await measure(ctx, sessions, keys, done, PAGE_POLL_MS.on));
      await loadWorstCase(ctx);
      samples.worst.push(await measure(ctx, sessions, keys, done, PAGE_POLL_MS.on));
      await clearWorstCase(ctx);
      writeLayout(ctx, DATA_ID, dataLayout());
      await post(ctx, '/api/v3/layout/switch', { id: DATA_ID });
      samples.data.push(await measure(ctx, sessions, keys, done, PAGE_POLL_MS.on, { data: true }));
      await post(ctx, '/api/v3/layout/switch', { id: 'default' });
    }
  } finally {
    for (const session of Object.values(sessions)) {
      session.client.destroy();
      await ctx.app.killSession(session.name);
    }
  }
}

async function main(argv) {
  const boot = await bootstrap(argv, { rounds: { type: 'string' }, keys: { type: 'string' } });
  const rounds = intOption(boot.values.rounds, 3, 'rounds');
  const keys = intOption(boot.values.keys, 200, 'keys');
  const samples = { off: [], idle: [], worst: [], data: [] };
  const errors = [];
  try {
    await withUserInstance({ launcher: boot.target.launcher, mode: boot.target.mode }, async (handle) => {
      const { app } = handle;
      const cookie = await app.cookie();
      const ctx = { app, cookie, api: app.api(cookie), folder: app.project('bench') };
      await runRounds(ctx, rounds, keys, samples);
    });
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  } finally {
    boot.finish();
  }

  const rows = evaluateLoad(samples);
  const summary = summarize(rows, boot.host, Object.values(BUDGET_IDS));
  const doc = {
    schema: 'mcs.bench/1',
    bench: 'layout-load',
    at: new Date().toISOString(),
    host: { ...boot.host, loadAverage: loadavg() },
    options: { rounds, keys, proposals: PROPOSALS, mode: boot.target.mode },
    errors,
    spread: Object.fromEntries(PHASES.map((phase) => [phase, summarizeSamples(samples[phase].flat())])),
    figures: samples,
    summary,
  };
  const file = writeResult('layout-load', doc);
  for (const row of summary.rows) process.stderr.write(`${describeRow(row)}\n`);
  if (!summary.asserted) log('this host is not the class of the budget table: budgets are not asserted');
  process.stderr.write(`result: ${file}\n`);
  process.stdout.write(`${JSON.stringify(doc, null, 2)}\n`);
  process.exitCode = errors.length > 0 ? 1 : boot.values['report-only'] === true ? 0 : summary.exitCode;
}

// the tooling test imports the pure parts; only a direct run starts an instance
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
