// Every part 2 scenario of the testkit catalogue (06 6.3) through the real runtime: a temp instance over the scenario's repo
// and Claude home, hook payloads through the built handler, ingest to idle. The token totals (02 6.2), the invalid line
// count (02 5.3) and the lifecycle state (02 7.4, attempts evidence included) equal what the scenario expects. A difference
// is settled by the rule of 02, never by copying the answer of the engine into the expectation. Real timers; every directory
// is a temp one.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { RUNTIME_VERSION } from '@mcs/shared';
import {
  CANARY,
  buildScenario,
  runHookHandler,
  useTempDirs,
  waitFor,
  type ScenarioExpectation,
  type ScenarioId,
  type ScenarioResult,
  type UsageTotals,
} from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { defaultSkillDir } from '../src/config/defaults.ts';
import { createRegistryReader } from '../src/external/registry.ts';
import { nodeExternalFs } from '../src/external/fs.ts';
import { writeRouteFile } from '../src/ingest/routes-file.ts';
import { detectTranscriptsDir } from '../src/ingest/transcripts/discovery.ts';
import { pidAlive } from '../src/platform/process.ts';
import { buildInstanceContext, type InstanceContext } from '../src/runtime/context.ts';
import { createInstanceRuntime, type InstanceRuntime } from '../src/runtime/instance-runtime.ts';
import { aggregateInstance, aggregateSession, type UsageAggregate } from '../src/tokens/aggregate.ts';
import { displayEntries } from '../src/transcript/entries.ts';
import { initWorkspace } from '../src/workspace/init.ts';

const makeTemp = useTempDirs();
const SHIPPED_DEFAULTS = readFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), 'utf8');
const EMOJI = String.fromCodePoint(0x1f600);

const runtimes: InstanceRuntime[] = [];
const contexts: InstanceContext[] = [];

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.stop(Date.now() + 5000);
  for (const ctx of contexts.splice(0)) {
    ctx.db.close();
    await ctx.logger.close();
  }
});

interface Built {
  readonly scenario: ScenarioResult;
  readonly root: string;
}

/** One instance to watch: the repo, its configuration and the Claude home it reads. */
interface Target {
  readonly repo: string;
  readonly projectDir: string;
  readonly configJson: Record<string, unknown>;
  readonly claudeHome: string;
}

interface Instance {
  readonly ctx: InstanceContext;
  readonly runtime: InstanceRuntime;
}

async function build(id: ScenarioId): Promise<Built> {
  const root = makeTemp('scenario-importer').path;
  const scenario = await buildScenario(id, path.join(root, 'scenario'), { nowMs: Date.now() });
  return { scenario, root };
}

/** Delivers the hook payloads of the scenario through the built handler, along a route of this instance. */
async function deliverHooks(ctx: InstanceContext, target: Target, built: Built): Promise<void> {
  const mcsHome = path.join(built.root, 'mcs-home');
  await writeRouteFile(
    {
      instanceId: ctx.instanceId,
      instanceDir: ctx.instanceDir,
      mcsHome,
      repoDir: target.repo,
      hooksEnabled: true,
      sessionIds: [],
      transcriptsDir: target.projectDir,
      projectsRoot: path.join(target.claudeHome, 'projects'),
    },
    { stoppedAt: null },
    { now: Date.now() },
  );
  for (const { event, payload } of built.scenario.hookPayloads) {
    const run = await runHookHandler(payload, { mcsHome, event, direct: true });
    expect(run.code).toBe(0);
  }
}

interface StartOptions {
  /** Which instance of the scenario (default: the first). */
  readonly target?: Target;
  /** Changes the spool between the delivery of the hooks and the start of the runtime. */
  readonly spool?: (spoolDir: string) => void;
}

/** A temp instance over the scenario with its hook payloads delivered, started and ingested until idle. */
async function start(built: Built, options: StartOptions = {}): Promise<Instance> {
  const { scenario, root } = built;
  const target = options.target ?? scenario;
  const own = makeTemp('scenario-instance').path;
  const skill = path.join(own, 'skill');
  mkdirSync(path.join(skill, 'config'), { recursive: true });
  mkdirSync(path.join(skill, 'runtime'), { recursive: true });
  writeFileSync(path.join(skill, 'config', 'defaults.json'), SHIPPED_DEFAULTS);
  writeFileSync(path.join(skill, 'runtime', 'defaults.json'), '{"schema_version": 1}\n');
  const seedFile = path.join(own, 'seed.config.json');
  writeFileSync(seedFile, `${JSON.stringify(target.configJson, null, 2)}\n`);
  const { ws } = await initWorkspace({ repo: target.repo, name: 'Demo', slug: 'demo', seedConfig: seedFile });
  const ctx = await buildInstanceContext({
    instanceDir: ws.dir,
    env: { MCS_HOME: path.join(root, 'mcs-home'), CLAUDE_CONFIG_DIR: target.claudeHome },
    cli: {},
    skillDir: skill,
    runtimeDir: path.join(skill, 'runtime'),
    build: { runtimeVersion: RUNTIME_VERSION, codeStamp: 'abcdef0123' },
  });
  contexts.push(ctx);
  if (scenario.hookPayloads.length > 0) await deliverHooks(ctx, target, built);
  options.spool?.(path.join(ws.dir, 'data', 'spool'));
  const runtime = createInstanceRuntime(ctx);
  runtimes.push(runtime);
  await runtime.start();
  await idle(runtime);
  return { ctx, runtime };
}

async function idle(runtime: InstanceRuntime): Promise<void> {
  expect((await runtime.ingestUntilIdle({ timeoutMs: 30_000 })).idle).toBe(true);
}

interface SessionRow {
  readonly id: number;
  readonly state: string;
  readonly basis: string;
  readonly rule: string;
  readonly label: string;
  readonly matched: number;
  readonly pendingTools: number;
  readonly toolCalls: number;
  readonly toolErrors: number;
  readonly invalidLines: number;
  readonly lastActivityAt: number;
}

function sessionRow(ctx: InstanceContext, sessionId: string): SessionRow | undefined {
  return ctx.db.driver
    .prepare<SessionRow>(
      `SELECT s.id, s.state, s.state_basis AS basis, s.state_rule AS rule, s.label, s.matched,
              s.open_tool_count AS pendingTools, s.tool_call_count AS toolCalls, s.last_activity_at AS lastActivityAt,
              (SELECT count(*) FROM tool_calls t WHERE t.session_id = s.id AND t.outcome IN ('error', 'denied')) AS toolErrors,
              (SELECT coalesce(sum(f.invalid_json + f.not_object + f.shape_invalid), 0)
                 FROM transcript_files f WHERE f.session_uid = s.session_uid) AS invalidLines
         FROM sessions s WHERE s.session_uid = :sessionId`,
    )
    .get({ sessionId });
}

function mustRow(ctx: InstanceContext, sessionId: string): SessionRow {
  const row = sessionRow(ctx, sessionId);
  if (row === undefined) throw new Error('the session was not imported');
  return row;
}

function totalsOf(aggregate: UsageAggregate): UsageTotals {
  const { input, output, cacheRead, cacheCreation } = aggregate.sum;
  return { input, output, cacheRead, cacheCreation, turns: aggregate.messages };
}

const usageOf = (ctx: InstanceContext, rowId: number): { own: UsageTotals; total: UsageTotals } => ({
  own: totalsOf(aggregateSession(ctx.db, ctx.scope, rowId, 'own')),
  total: totalsOf(aggregateSession(ctx.db, ctx.scope, rowId, 'total')),
});

const instanceUsage = (ctx: InstanceContext): UsageTotals => totalsOf(aggregateInstance(ctx.db, ctx.scope, {}));

/** Lifecycle, usage, counts and classification of the named sessions equal what the scenario expects. */
async function expectSessions(
  ctx: InstanceContext,
  scenario: ScenarioResult,
  keys: readonly string[] = scenario.sessions.map((s) => s.key),
  expected: ScenarioExpectation = scenario.expected,
): Promise<void> {
  for (const key of keys) {
    const session = scenario.sessions.find((s) => s.key === key);
    const want = expected.sessions[key];
    if (session === undefined || want === undefined) throw new Error(`no expectation for session ${key}`);
    // registry evidence is polled beside the import: its answer may come after the import is idle
    await waitFor(() => Promise.resolve(sessionRow(ctx, session.sessionId)?.state === want.lifecycle), {
      what: `session ${key} to be ${want.lifecycle}`,
      timeoutMs: 15_000,
      intervalMs: 100,
    }).catch(() => undefined);
    const row = mustRow(ctx, session.sessionId);
    expect(row.state, `state of ${key}, decided by ${row.rule}`).toBe(want.lifecycle);
    expect(usageOf(ctx, row.id), key).toEqual({ own: want.usageOwn, total: want.usageTotal });
    expect(
      {
        pendingTools: row.pendingTools,
        toolCalls: row.toolCalls,
        toolErrors: row.toolErrors,
        invalidLines: row.invalidLines,
        matched: row.matched === 1,
      },
      key,
    ).toEqual({
      pendingTools: want.pendingTools,
      toolCalls: want.toolCalls,
      toolErrors: want.toolErrors,
      invalidLines: want.invalidLines,
      matched: want.matched,
    });
    if (want.label !== undefined) expect(row.label).toBe(want.label);
  }
}

const sessionIdOf = (scenario: ScenarioResult, key = 'main'): string =>
  scenario.sessions.find((s) => s.key === key)?.sessionId ?? '';

function records(file: string): Record<string, unknown>[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe.each(['S06b', 'S07', 'S14', 'S20', 'S21', 'S22', 'S23', 'S24', 'S27', 'S29', 'S34'] as const)(
  'scenario %s through the real runtime',
  (id) => {
    it('gives the expected usage, invalid line count and lifecycle state', async () => {
      const built = await build(id);
      const { ctx } = await start(built);
      await expectSessions(ctx, built.scenario);
      expect(instanceUsage(ctx)).toEqual(built.scenario.expected.instanceUsage);
    });
  },
);

describe('what particular scenarios prove', () => {
  it.each([
    ['S06b', 'completed'],
    ['S07', 'failed'],
  ] as const)('%s is %s on observed attempts evidence', async (id, state) => {
    const built = await build(id);
    const { ctx } = await start(built);
    await waitFor(() => Promise.resolve(sessionRow(ctx, sessionIdOf(built.scenario))?.state === state), {
      what: `the attempts evidence to make the session ${state}`,
      timeoutMs: 15_000,
      intervalMs: 100,
    });
    expect(mustRow(ctx, sessionIdOf(built.scenario))).toMatchObject({ state, basis: 'observed', rule: 'S-1' });
  });

  it('S20 reports the output of the unfinalized subagent message as a lower bound', async () => {
    const built = await build('S20');
    const { ctx } = await start(built);
    const row = mustRow(ctx, sessionIdOf(built.scenario));
    expect(aggregateSession(ctx.db, ctx.scope, row.id, 'total')).toMatchObject({
      unfinalized: 1,
      outputIsLowerBound: true,
    });
  });

  it('S21 takes the last activity from the conversation, not from the bookkeeping records', async () => {
    const built = await build('S21');
    const { ctx } = await start(built);
    const file = built.scenario.sessions[0]?.transcriptPath ?? '';
    const end = records(file).find((r) => r['subtype'] === 'turn_duration');
    expect(mustRow(ctx, sessionIdOf(built.scenario)).lastActivityAt).toBe(Date.parse(end?.['timestamp'] as string));
  });

  it('S27 takes the first record from file order and the last activity from the latest time', async () => {
    const built = await build('S27');
    const { ctx } = await start(built);
    const stamped = records(built.scenario.sessions[0]?.transcriptPath ?? '').filter((r) => r['uuid'] !== undefined);
    const times = stamped.map((r) => Date.parse(r['timestamp'] as string));
    const row = mustRow(ctx, sessionIdOf(built.scenario));
    expect(row.lastActivityAt).toBe(Math.max(...times));
    const first = ctx.db.driver
      .prepare<{ at: string }>('SELECT first_ts_in_order AS at FROM transcript_files WHERE session_uid = :id')
      .get({ id: sessionIdOf(built.scenario) });
    expect(Date.parse(first?.at ?? '')).toBe(times[0]);
  });

  it('S29 clips the command and the text on whole code points', async () => {
    const built = await build('S29');
    const { ctx } = await start(built);
    const summaries = ctx.db.driver
      .prepare<{ summary: string | null }>('SELECT summary FROM tool_calls ORDER BY id')
      .all()
      .map((r) => Array.from(r.summary ?? ''));
    expect(summaries.some((points) => points[159] === EMOJI && points.length === 160)).toBe(true);
    const texts = records(built.scenario.sessions[0]?.transcriptPath ?? '')
      .flatMap((r) => displayEntries(r, { textChars: 6000 }))
      .map((entry) => JSON.stringify(entry));
    expect(texts.some((text) => text.includes(`y${EMOJI} ... [truncated`))).toBe(true);
  });
});

describe('S30, a transcript that grows, is cut and is replaced', () => {
  it('keeps the totals of the files exact at every step', async () => {
    const built = await build('S30');
    const { scenario } = built;
    const { ctx, runtime } = await start(built);
    await expectSessions(ctx, scenario);
    const grow = scenario.grow;
    if (grow === undefined) throw new Error('S30 has no grow');
    let steps = 0;
    while (await grow(steps)) {
      steps += 1;
      await idle(runtime);
      const row = mustRow(ctx, sessionIdOf(scenario));
      expect(usageOf(ctx, row.id).total, `usage after step ${String(steps)}`).toEqual(
        scenario.expected.sessions['main']?.usageTotal,
      );
      expect(instanceUsage(ctx)).toEqual(scenario.expected.instanceUsage);
    }
    expect(steps).toBe(27);
    await expectSessions(ctx, scenario);
  }, 60_000);
});

describe('hook scenarios through the real runtime', () => {
  it('S31 is working from the hooks alone and reconciles the transcript that appears later', async () => {
    const built = await build('S31');
    const { scenario } = built;
    const { ctx, runtime } = await start(built);
    await expectSessions(ctx, scenario);
    expect(await scenario.grow?.(0)).toBe(true);
    await idle(runtime);
    // one call, seen by the hook and by the transcript
    await expectSessions(ctx, scenario);
    expect(instanceUsage(ctx)).toEqual(scenario.expected.instanceUsage);
  });

  it('S32 counts the repeated line once and the malformed lines as errors, and ends in the expected state', async () => {
    const built = await build('S32');
    const { scenario } = built;
    let delivered: string[] = [];
    const { ctx } = await start(built, {
      spool: (spoolDir) => {
        const files = readdirSync(spoolDir).sort();
        delivered = files
          .flatMap((name) => readFileSync(path.join(spoolDir, name), 'utf8').split('\n'))
          .filter((line) => line !== '');
        const disordered = scenario.disorder?.(delivered) ?? [];
        files.forEach((name, i) => {
          writeFileSync(path.join(spoolDir, name), i === 0 ? disordered.map((line) => `${line}\n`).join('') : '');
        });
      },
    });
    await expectSessions(ctx, scenario);
    expect(instanceUsage(ctx)).toEqual(scenario.expected.instanceUsage);
    const uids = delivered.map((line) => (JSON.parse(line) as { event_uid: string }).event_uid);
    expect(uids).toHaveLength(scenario.hookPayloads.length);
    const stored = ctx.db.driver
      .prepare<{ uid: string }>('SELECT event_uid AS uid FROM events WHERE event_uid IS NOT NULL')
      .all()
      .map((r) => r.uid);
    expect(new Set(stored).size).toBe(stored.length);
    const errors = ctx.db.driver
      .prepare<{ n: number }>("SELECT count(*) AS n FROM ingest_errors WHERE source = 'spool'")
      .get();
    expect(errors?.n).toBe(2);
  });
});

describe('discovery and registry scenarios through the real runtime', () => {
  it('S25 reaches the state of each registry entry and never opens a key file', async () => {
    const built = await build('S25');
    const { scenario } = built;
    const { ctx } = await start(built);
    await expectSessions(ctx, scenario);

    const opened: string[] = [];
    const reader = createRegistryReader({
      claudeHome: scenario.claudeHome,
      now: () => Date.now(),
      isKnownSession: () => true,
      pidAlive,
      fs: {
        ...nodeExternalFs,
        readSmall: (file, maxBytes) => {
          opened.push(file);
          return nodeExternalFs.readSmall(file, maxBytes);
        },
      },
    });
    const { events, readFailures } = await reader.poll();
    expect(readFailures).toBe(0);
    expect(events.map((e) => e.pidAlive).sort()).toEqual([false, true, true, true]);
    const keys = readdirSync(path.join(scenario.claudeHome, 'sessions')).filter((name) => name.endsWith('.key'));
    expect(keys).toHaveLength(4);
    expect(opened.filter((file) => file.endsWith('.key'))).toEqual([]);
    const stored = ctx.db.driver.prepare<{ n: number }>(
      "SELECT count(*) AS n FROM events WHERE instr(coalesce(summary, '') || coalesce(detail, ''), :canary) > 0",
    );
    expect(stored.get({ canary: CANARY.key })?.n).toBe(0);
  }, 40_000);

  it('S26 finds the project folder of every launch directory and imports the three sessions', async () => {
    const built = await build('S26');
    const { scenario } = built;
    const projects = path.join(scenario.claudeHome, 'projects');
    for (const session of scenario.sessions) {
      const launch = records(session.transcriptPath).find((r) => typeof r['cwd'] === 'string')?.['cwd'] as string;
      expect(await detectTranscriptsDir(launch, projects, undefined, { caseInsensitive: true })).toBe(
        scenario.projectDir,
      );
    }
    const { ctx } = await start(built);
    await expectSessions(ctx, scenario);
    expect(instanceUsage(ctx)).toEqual(scenario.expected.instanceUsage);
  });

  it('S28 does not tag the plain subagent of a project named workflows as a workflow member', async () => {
    const built = await build('S28');
    const { scenario } = built;
    const { ctx } = await start(built);
    await expectSessions(ctx, scenario);
    const agents = ctx.db.driver
      .prepare<{ kind: string; run: number | null }>(
        "SELECT kind, workflow_run_id AS run FROM agents WHERE agent_uid <> 'main'",
      )
      .all();
    expect(agents).toEqual([{ kind: 'subagent', run: null }]);
  });

  it('S33 keeps each instance to the sessions of its own repo', async () => {
    const built = await build('S33');
    const { scenario } = built;
    for (const own of scenario.instances ?? []) {
      const { ctx } = await start(built, { target: { ...own, claudeHome: scenario.claudeHome } });
      await expectSessions(ctx, scenario, own.sessions);
      expect(instanceUsage(ctx)).toEqual(own.instanceUsage);
      const count = ctx.db.driver.prepare<{ n: number }>('SELECT count(*) AS n FROM sessions').get();
      expect(count?.n).toBe(own.sessions.length);
    }
    expect(scenario.instances).toHaveLength(2);
  });
});
