// T1 to T10 (design 08 section 7): the terminal under load. One user instance is started through the real launcher in a hermetic
// sandbox, with the fake claude of the testkit on its PATH (`withUserInstance`), and measured in phases:
//   boot  start to healthy, five restarts on an existing database (T9)
//   P1    20 sessions one at a time: POST to the first READY byte (T1)
//   P2    zero sessions, then --sessions sessions at a full replay with one idle watcher each, --minutes each: RSS p95 and
//         the CPU counters of the health report, the method of bench-idle (T3, T4)
//   P3    200 keystrokes, send to echoed byte (T2)
//   P4    a 16 MiB burst to one watcher while health is polled every 100 ms; P5 the same to three watchers (T5)
//   P6    a 32 MiB burst with a fourth watcher that stops reading (T6)
//   P7    20 reconnects with a full replay (T8)
//   P8    50 create and kill cycles with process counts (T7)
//   P9    optional soak of --soak-minutes (T10)
//   P10   a fresh server, one warm-up session, then sessions up to terminal.maxSessions with no output (T3 per session) and
//         the watcher cap
// The fake's /burst takes at most 8192 KiB, so the larger bursts are several commands in a row. Throughput counts the bytes the
// program wrote over the time to its last line; what the console host passes on is recorded next to it. Budgets are asserted on
// the reference host only.
// Usage: node bench/bench-terminal.mjs [--sessions 5] [--minutes 5] [--soak-minutes 0] [--launcher <path>] [--mode dev|bundle]
//        [--report-only]
import { loadavg } from 'node:os';
import { performance } from 'node:perf_hooks';

import { bootstrap, get, intOption, withUserInstance } from './lib/instance.mjs';
import {
  describeRow,
  evaluateT1,
  evaluateT10,
  evaluateT2,
  evaluateT3,
  evaluateT4,
  evaluateT5,
  evaluateT6,
  evaluateT7,
  evaluateT8,
  evaluateT9,
  median,
  p95,
  round,
  slopePerMs,
  summarize,
  summarizeSamples,
} from './lib/stats.mjs';
import { loadTestkit, writeResult } from './lib/target.mjs';
import {
  createStreamWatch,
  descendantsOf,
  isConsoleHost,
  listProcesses,
  openLoadClient,
} from './lib/terminal-load.mjs';

const MIB = 1024 * 1024;
const BOOT_RUNS = 5;
const CREATE_RUNS = 20;
const KEYSTROKES = 200;
const KEY_SPACING_MS = 20;
/** Letters that no control sequence of the console host ends with, so an echo is not mistaken for a cursor movement. */
const KEYS = 'qwzvkj';
const RECONNECTS = 20;
const CYCLES = 50;
const REPLAY_KIB = 1100;
const BURST_KIB = 8192;
const SAMPLE_MS = 5000;
const BURST_TIMEOUT_MS = 300_000;

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const log = (text) => process.stderr.write(`bench-terminal: ${text}\n`);

const boot = await bootstrap(process.argv.slice(2), {
  sessions: { type: 'string' },
  minutes: { type: 'string' },
  'soak-minutes': { type: 'string' },
});
const sessionCount = intOption(boot.values.sessions, 5, 'sessions');
const minutes = Number(boot.values.minutes ?? '5');
const soakMinutes = Number(boot.values['soak-minutes'] ?? '0');
if (!Number.isFinite(minutes) || minutes <= 0 || !Number.isFinite(soakMinutes) || soakMinutes < 0) {
  process.stderr.write('bench-terminal: --minutes must be a positive number and --soak-minutes zero or more\n');
  process.exit(2);
}
const { burstExpected } = await loadTestkit();
const replayDone = burstExpected(REPLAY_KIB).done;
const burst = burstExpected(BURST_KIB);

// ---- the pieces of the phases ------------------------------------------------------------------------------------------------

/** What a phase works with: the running app, its cookie and one project folder. Read it again after a reboot. */
async function sessionContext(handle) {
  const { app } = handle;
  const cookie = await app.cookie();
  return { app, cookie, api: app.api(cookie), folder: app.project('bench') };
}

async function terminalState(ctx) {
  const reply = await ctx.api.get('/api/v3/terminal/state');
  if (reply.status !== 200) throw new Error(`the terminal state answered ${String(reply.status)}`);
  return reply.json;
}

async function killAll(ctx) {
  for (const session of (await terminalState(ctx)).sessions) await ctx.app.killSession(session.name);
}

const open = (ctx, name, watch) => openLoadClient({ port: ctx.app.port, name, cookie: ctx.cookie, watch });

/** A new session and its first watcher, after the fake claude said READY. */
async function openSession(ctx) {
  const { name } = await ctx.app.createSession(ctx.folder);
  const watch = createStreamWatch();
  const ready = watch.until('READY pid=', { timeoutMs: 30_000 });
  const client = await open(ctx, name, watch);
  const { at } = await ready;
  return { name, client, readyAt: at };
}

/** Writes a full replay (more than `terminal.replayBytes`) into the session of `client`. */
async function fillReplay(client) {
  const done = client.until(replayDone, { timeoutMs: BURST_TIMEOUT_MS });
  client.send(`/burst ${String(REPLAY_KIB)}\r`);
  await done;
}

/** One sample of the health report; null when the instance did not answer 200. */
async function sampleHealth(port) {
  const at = performance.now();
  const reply = await get(port, '/api/v3/health', { timeoutMs: 5000 });
  const runtime = reply.body?.runtime;
  if (reply.status !== 200 || runtime === undefined) return null;
  return {
    at,
    ms: reply.ms,
    pid: runtime.pid,
    cpuMicros: runtime.cpuUserMicros + runtime.cpuSystemMicros,
    rssBytes: runtime.rssBytes,
  };
}

/** The server RSS after `waitMs` of quiet: the median of five samples. */
async function settledRss(port, waitMs = 3000) {
  await sleep(waitMs);
  const samples = [];
  for (let i = 0; i < 5; i += 1) {
    const sample = await sampleHealth(port);
    if (sample !== null) samples.push(sample.rssBytes);
    await sleep(200);
  }
  return median(samples);
}

/** Takes a sample every `everyMs` until `stop()`, which resolves the samples (a null sample is dropped). */
function poll(take, everyMs) {
  const samples = [];
  let running = true;
  const loop = (async () => {
    while (running) {
      const sample = await take();
      if (sample !== null) samples.push(sample);
      await sleep(everyMs);
    }
  })();
  return {
    stop: async () => {
      running = false;
      await loop;
      return samples;
    },
  };
}

/** `--minutes` of health samples: CPU from the cumulative counters over the wall time, RSS p95. */
async function sampleWindow(port) {
  const ticks = Math.max(1, Math.round((minutes * 60_000) / SAMPLE_MS));
  const interval = (minutes * 60_000) / ticks;
  const start = performance.now();
  const samples = [];
  for (let tick = 0; tick <= ticks; tick += 1) {
    await sleep(Math.max(0, start + tick * interval - performance.now()));
    const sample = await sampleHealth(port);
    if (sample !== null) samples.push(sample);
  }
  if (samples.length < 2) throw new Error('the instance did not answer health during the window');
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (first.pid !== last.pid) throw new Error('the instance process was replaced during the window');
  return {
    samples: samples.length,
    wallMs: round(last.at - first.at, 0),
    cpuPct: round(((last.cpuMicros - first.cpuMicros) / 1000 / (last.at - first.at)) * 100, 3),
    rssP95Bytes: p95(samples.map((sample) => sample.rssBytes)),
  };
}

/** What runs below the server now, and what carries the name of the sandbox without being the server (an orphan). */
async function processSnapshot(app) {
  const rows = await listProcesses();
  const below = descendantsOf(rows, app.pid);
  const children = new Set(below.filter((row) => !isConsoleHost(row)).map((row) => row.pid));
  for (const found of await app.processes()) {
    if (found.pid !== app.pid && !isConsoleHost(found)) children.add(found.pid);
  }
  return {
    children: children.size,
    consoleHosts: below.filter(isConsoleHost).length,
    serverHandles: rows.find((row) => row.pid === app.pid)?.handles ?? null,
    belowByName: below.reduce((names, row) => ({ ...names, [row.name]: (names[row.name] ?? 0) + 1 }), {}),
  };
}

/** `count` bursts of 8 MiB to `watchers` watchers of one new session; resolves one settled result per watcher. */
async function runBurst(ctx, { watchers, count, beforeSend }) {
  const first = await openSession(ctx);
  const clients = [first.client];
  while (clients.length < watchers) clients.push(await open(ctx, first.name));
  await sleep(1000);
  const extra = await beforeSend?.(first.name);
  const done = clients.map((client) => client.until(burst.done, { count, timeoutMs: BURST_TIMEOUT_MS }));
  const t0 = performance.now();
  first.client.send(`/burst ${String(BURST_KIB)}\r`.repeat(count));
  const results = (await Promise.allSettled(done)).map((outcome, index) => {
    if (outcome.status === 'rejected') {
      return { failed: outcome.reason.message, closeCode: clients[index].closeCode, mibPerSec: null, digest: null };
    }
    const { at, bytes, digest } = outcome.value;
    return {
      ms: round(at - t0, 0),
      mibPerSec: round((burst.bytes * count) / MIB / ((at - t0) / 1000), 2),
      receivedBytes: bytes,
      digest,
    };
  });
  return { name: first.name, clients, results, extra };
}

// ---- the phases --------------------------------------------------------------------------------------------------------------

async function phaseBoot(handle) {
  const bootMs = [];
  for (let run = 0; run < BOOT_RUNS; run += 1) bootMs.push(round(await handle.reboot()));
  return { coldStartMs: round(handle.bootMs), bootMs };
}

async function phaseCreate(ctx) {
  const createMs = [];
  for (let run = 0; run < CREATE_RUNS; run += 1) {
    const t0 = performance.now();
    const session = await openSession(ctx);
    createMs.push(round(session.readyAt - t0));
    session.client.destroy();
    await ctx.app.killSession(session.name);
  }
  return { createMs };
}

async function phaseIdle(ctx) {
  const { port } = ctx.app;
  const cap = (await terminalState(ctx)).capabilities.maxSessions;
  if (sessionCount > cap) throw new Error(`--sessions ${String(sessionCount)} is above the cap of ${String(cap)}`);
  await sleep(3000);
  log(`${String(minutes)} min with zero sessions`);
  const zero = await sampleWindow(port);
  const clients = [];
  for (let i = 0; i < sessionCount; i += 1) {
    const session = await openSession(ctx);
    await fillReplay(session.client);
    clients.push(session.client);
  }
  await sleep(3000);
  log(`${String(minutes)} min with ${String(sessionCount)} sessions`);
  const loaded = await sampleWindow(port);
  const processes = await processSnapshot(ctx.app);
  const stillOpen = clients.filter((client) => !client.closed).length;
  for (const client of clients) client.destroy();
  if (stillOpen !== sessionCount) throw new Error('a watcher was closed during the idle window');
  return { sessions: sessionCount, zero, loaded, processes };
}

async function phaseEcho(ctx) {
  const { client } = await openSession(ctx);
  await sleep(1000);
  const echoMs = [];
  for (let i = 0; i < KEYSTROKES; i += 1) {
    const key = KEYS[i % KEYS.length];
    const echoed = client.until(key, { timeoutMs: 10_000 });
    const t0 = performance.now();
    client.send(key);
    echoMs.push(round((await echoed).at - t0, 2));
    await sleep(Math.max(0, KEY_SPACING_MS - (performance.now() - t0)));
  }
  client.destroy();
  return { echoMs };
}

async function phaseBurstOne(ctx) {
  let health = null;
  const { results, clients } = await runBurst(ctx, {
    watchers: 1,
    count: 2,
    beforeSend: async () => {
      health = poll(() => sampleHealth(ctx.app.port), 100);
    },
  });
  const samples = await health.stop();
  for (const client of clients) client.destroy();
  const latency = summarizeSamples(samples.map((sample) => sample.ms));
  return {
    sourceBytes: burst.bytes * 2,
    ...results[0],
    healthSamples: latency.n,
    healthP95Ms: round(latency.p95),
    healthMaxMs: round(latency.max),
  };
}

async function phaseBurstThree(ctx) {
  const { results, clients } = await runBurst(ctx, { watchers: 3, count: 2 });
  for (const client of clients) client.destroy();
  const digests = results.map((result) => result.digest);
  return {
    sourceBytes: burst.bytes * 2,
    watchers: results,
    checksumsEqual: digests.includes(null) ? null : new Set(digests).size === 1,
  };
}

async function phaseStuck(ctx) {
  const { port } = ctx.app;
  let stuck = null;
  let health = null;
  let viewerCounts = null;
  let sentAt = 0;
  const viewersOf = async (session) =>
    (await terminalState(ctx)).sessions.find((row) => row.name === session)?.viewers ?? null;
  const { name, results, clients, extra } = await runBurst(ctx, {
    watchers: 3,
    count: 4,
    beforeSend: async (session) => {
      stuck = await open(ctx, session);
      stuck.pause();
      const rssBefore = await settledRss(port, 1000);
      health = poll(() => sampleHealth(port), 100);
      viewerCounts = poll(async () => ({ viewers: await viewersOf(session), at: performance.now() }), 500);
      sentAt = performance.now();
      return rssBefore;
    },
  });
  await sleep(2000);
  const samples = await health.stop();
  // the ping of the server ends a peer that answers nothing only after 30 s: an earlier drop is the slow-consumer eviction
  const dropped = (await viewerCounts.stop()).find((sample) => sample.viewers !== null && sample.viewers < 4);
  const viewers = await viewersOf(name);
  const fastOpen = clients.filter((client) => !client.closed).length;
  const evicted = viewers === null ? null : viewers <= fastOpen;
  stuck.resume();
  await stuck.waitClosed(10_000);
  const rssPeak = Math.max(...samples.map((sample) => sample.rssBytes));
  const closeCode = stuck.closeCode;
  stuck.destroy();
  for (const client of clients) client.destroy();
  return {
    sourceBytes: burst.bytes * 4,
    watchers: results,
    rssBeforeBytes: extra,
    rssPeakBytes: samples.length === 0 ? null : rssPeak,
    rssGrowthBytes: samples.length === 0 || extra === null ? null : rssPeak - extra,
    evicted,
    evictedAfterMs: dropped === undefined ? null : round(dropped.at - sentAt, 0),
    // null: the server ended the socket before the paused client could read a close frame
    stuckCloseCode: closeCode,
  };
}

async function phaseReconnect(ctx) {
  const session = await openSession(ctx);
  await fillReplay(session.client);
  await session.client.close();
  const reconnectMs = [];
  const replayBytes = [];
  for (let run = 0; run < RECONNECTS; run += 1) {
    const t0 = performance.now();
    const client = await open(ctx, session.name);
    reconnectMs.push(round(client.liveAt - t0));
    replayBytes.push(client.replayBytes);
    await client.close();
  }
  return { reconnectMs, replayBytesMin: Math.min(...replayBytes), replayBytesMax: Math.max(...replayBytes) };
}

async function phaseCycles(ctx) {
  const { port } = ctx.app;
  const rssBefore = await settledRss(port);
  const before = await processSnapshot(ctx.app);
  for (let run = 0; run < CYCLES; run += 1) {
    const { name } = await ctx.app.createSession(ctx.folder);
    await ctx.app.killSession(name);
  }
  const rssAfter = await settledRss(port, 10_000);
  const after = await processSnapshot(ctx.app);
  return {
    cycles: CYCLES,
    rssBeforeBytes: rssBefore,
    rssAfterBytes: rssAfter,
    rssGrowthBytes: rssBefore === null || rssAfter === null ? null : rssAfter - rssBefore,
    leftoverProcesses: Math.max(0, after.children - before.children),
    consoleHostDelta: after.consoleHosts - before.consoleHosts,
    before,
    after,
  };
}

async function phaseSoak(ctx) {
  const { port } = ctx.app;
  const clients = [];
  for (let i = 0; i < sessionCount; i += 1) {
    const session = await openSession(ctx);
    await fillReplay(session.client);
    clients.push(session.client);
  }
  const end = performance.now() + soakMinutes * 60_000;
  const points = [];
  for (let tick = 0; performance.now() < end; tick += 1) {
    for (const client of clients) client.send(KEYS[tick % KEYS.length]);
    await sleep(10_000);
    const sample = await sampleHealth(port);
    if (sample !== null) points.push({ at: sample.at, value: sample.rssBytes });
  }
  for (const client of clients) client.destroy();
  const slope = slopePerMs(points);
  return { samples: points.length, slopeBytesPer10Min: slope === null ? null : round(slope * 600_000, 0) };
}

async function phaseCap(ctx) {
  const { port } = ctx.app;
  const cap = (await terminalState(ctx)).capabilities.maxSessions;
  const rssBoot = await settledRss(port);
  // the terminal module loads with the first session: one create and kill first, so that it is not counted per session
  await ctx.app.killSession((await ctx.app.createSession(ctx.folder)).name);
  const rssEmpty = await settledRss(port);
  const names = [];
  for (let i = 0; i < cap; i += 1) names.push((await ctx.app.createSession(ctx.folder)).name);
  const overCap = await ctx.api.post('/api/v3/terminal/sessions', { path: ctx.folder });
  const rssFull = await settledRss(port);
  const processes = await processSnapshot(ctx.app);
  const watchers = [];
  let watcherRefusal = null;
  while (watchers.length < 40 && watcherRefusal === null) {
    try {
      watchers.push(await open(ctx, names[0]));
    } catch (error) {
      watcherRefusal = error.message;
    }
  }
  for (const client of watchers) client.destroy();
  return {
    maxSessions: cap,
    overCapStatus: overCap.status,
    watchersPerSession: watchers.length,
    watcherRefusal,
    rssBootBytes: rssBoot,
    rssEmptyBytes: rssEmpty,
    rssFullBytes: rssFull,
    perSessionBytes: rssEmpty === null || rssFull === null ? null : round((rssFull - rssEmpty) / cap, 0),
    processesPerSession: round((processes.children + processes.consoleHosts) / cap, 2),
    processes,
  };
}

// ---- the run -----------------------------------------------------------------------------------------------------------------

const figures = {};
const errors = [];

/** Runs one phase; a failure is recorded and its budgets stay NOT MEASURED, the next phase runs all the same. */
async function phase(handle, key, title, body, { fresh = false } = {}) {
  log(title);
  const started = performance.now();
  try {
    if (fresh) await handle.reboot();
    const ctx = await sessionContext(handle);
    try {
      figures[key] = await body(ctx);
    } finally {
      await killAll(ctx);
    }
  } catch (error) {
    errors.push(`${key}: ${error instanceof Error ? error.message : String(error)}`);
    log(`${key} failed: ${errors.at(-1)}`);
  }
  log(`${key} took ${String(round((performance.now() - started) / 1000))} s`);
}

try {
  await withUserInstance({ launcher: boot.target.launcher, mode: boot.target.mode }, async (handle) => {
    try {
      log('boot: start to healthy');
      figures.boot = await phaseBoot(handle);
    } catch (error) {
      errors.push(`boot: ${error instanceof Error ? error.message : String(error)}`);
    }
    await phase(handle, 'create', 'P1: create latency', phaseCreate);
    await phase(handle, 'idle', 'P2: idle memory and CPU', phaseIdle);
    await phase(handle, 'echo', 'P3: echo latency', phaseEcho);
    await phase(handle, 'burstOne', 'P4: burst to one watcher', phaseBurstOne);
    await phase(handle, 'burstThree', 'P5: burst to three watchers', phaseBurstThree);
    await phase(handle, 'stuck', 'P6: a stuck watcher', phaseStuck);
    await phase(handle, 'reconnect', 'P7: reconnects with a full replay', phaseReconnect);
    await phase(handle, 'cycles', 'P8: create and kill cycles', phaseCycles);
    if (soakMinutes > 0) await phase(handle, 'soak', 'P9: soak', phaseSoak);
    await phase(handle, 'cap', 'P10: sessions up to the cap', phaseCap, { fresh: true });
  });
} catch (error) {
  errors.push(error instanceof Error ? error.message : String(error));
} finally {
  boot.finish();
}

const rows = [
  evaluateT1(figures.create?.createMs ?? []),
  evaluateT2(figures.echo?.echoMs ?? []),
  evaluateT3({
    rssP95Bytes: figures.idle?.loaded.rssP95Bytes ?? null,
    perSessionBytes: figures.cap?.perSessionBytes ?? null,
  }),
  evaluateT4({ cpuPct: figures.idle?.loaded.cpuPct ?? null, zeroCpuPct: figures.idle?.zero.cpuPct ?? null }),
  evaluateT5({
    one: {
      mibPerSec: figures.burstOne?.mibPerSec ?? null,
      healthP95Ms: figures.burstOne?.healthP95Ms ?? null,
    },
    three: {
      mibPerSec: figures.burstThree?.watchers.map((watcher) => watcher.mibPerSec) ?? [],
      checksumsEqual: figures.burstThree?.checksumsEqual ?? null,
    },
  }),
  evaluateT6({
    rssGrowthBytes: figures.stuck?.rssGrowthBytes ?? null,
    evicted: figures.stuck?.evicted ?? null,
  }),
  evaluateT7({
    rssGrowthBytes: figures.cycles?.rssGrowthBytes ?? null,
    leftoverProcesses: figures.cycles?.leftoverProcesses ?? null,
    consoleHostDelta: figures.cycles?.consoleHostDelta ?? null,
  }),
  evaluateT8(figures.reconnect?.reconnectMs ?? []),
  evaluateT9(figures.boot?.bootMs ?? []),
  evaluateT10({ slopeBytesPer10Min: figures.soak?.slopeBytesPer10Min ?? null, soakMinutes }),
];
const summary = summarize(
  rows,
  boot.host,
  rows.map((row) => row.id),
);
const spread = (samples) => (samples === undefined ? null : summarizeSamples(samples));
const doc = {
  schema: 'mcs.bench/1',
  bench: 'terminal',
  at: new Date().toISOString(),
  host: { ...boot.host, loadAverage: loadavg() },
  options: { sessions: sessionCount, minutes, soakMinutes, mode: boot.target.mode },
  errors,
  spread: {
    createMs: spread(figures.create?.createMs),
    echoMs: spread(figures.echo?.echoMs),
    reconnectMs: spread(figures.reconnect?.reconnectMs),
    bootMs: spread(figures.boot?.bootMs),
  },
  figures,
  summary,
};
const file = writeResult('bench-terminal', doc);
for (const row of summary.rows) process.stderr.write(`${describeRow(row)}\n`);
if (!summary.asserted) log('this host is not the class of the budget table: budgets are not asserted');
if (errors.length > 0) log(`${String(errors.length)} phase(s) failed; the figures so far are in the result`);
process.stderr.write(`result: ${file}\n`);
process.stdout.write(`${JSON.stringify(doc, null, 2)}\n`);
process.exitCode = errors.length > 0 ? 1 : boot.values['report-only'] === true ? 0 : summary.exitCode;
