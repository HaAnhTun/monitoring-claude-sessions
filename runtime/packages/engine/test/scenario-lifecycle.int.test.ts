// Every part 1 scenario of the testkit catalogue (06 6.3; part 2 is `scenario-importer.int.test.ts`) through the real runtime: a temp instance over the scenario's repo
// and Claude home, ingest to idle, then the hook payloads through the built handler. The lifecycle state (02 7.4) and the
// token totals (02 6.2) equal what the scenario expects. A difference is settled by the rule of 02, never by copying the
// answer of the engine into the expectation. Real timers; every directory is a temp one.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { RUNTIME_VERSION } from '@mcs/shared';
import {
  buildScenario,
  runHookHandler,
  useTempDirs,
  waitFor,
  type ScenarioId,
  type ScenarioResult,
  type UsageTotals,
} from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { defaultSkillDir } from '../src/config/defaults.ts';
import { writeRouteFile } from '../src/ingest/routes-file.ts';
import { buildInstanceContext, type InstanceContext } from '../src/runtime/context.ts';
import { createInstanceRuntime, type InstanceRuntime } from '../src/runtime/instance-runtime.ts';
import { aggregateInstance, aggregateSession, type UsageAggregate } from '../src/tokens/aggregate.ts';
import { initWorkspace } from '../src/workspace/init.ts';

const PART_ONE: readonly ScenarioId[] = [
  'S01',
  'S02',
  'S03',
  'S04',
  'S05',
  'S06',
  'S08',
  'S09',
  'S10',
  'S11',
  'S12',
  'S13',
  'S15',
  'S16',
  'S17',
  'S18',
  'S19',
];

const makeTemp = useTempDirs();
const SHIPPED_DEFAULTS = readFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), 'utf8');

const runtimes: InstanceRuntime[] = [];
const contexts: InstanceContext[] = [];

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.stop(Date.now() + 5000);
  for (const ctx of contexts.splice(0)) {
    ctx.db.close();
    await ctx.logger.close();
  }
});

interface Instance {
  readonly ctx: InstanceContext;
  readonly runtime: InstanceRuntime;
  readonly scenario: ScenarioResult;
  readonly mcsHome: string;
}

async function ingest(id: ScenarioId): Promise<Instance> {
  const root = makeTemp('scenario-lifecycle').path;
  const skill = path.join(root, 'skill');
  mkdirSync(path.join(skill, 'config'), { recursive: true });
  mkdirSync(path.join(skill, 'runtime'), { recursive: true });
  writeFileSync(path.join(skill, 'config', 'defaults.json'), SHIPPED_DEFAULTS);
  writeFileSync(path.join(skill, 'runtime', 'defaults.json'), '{"schema_version": 1}\n');
  const scenario = await buildScenario(id, path.join(root, 'scenario'), { nowMs: Date.now() });
  const seedFile = path.join(root, 'seed.config.json');
  writeFileSync(seedFile, `${JSON.stringify(scenario.configJson, null, 2)}\n`);
  const { ws } = await initWorkspace({ repo: scenario.repo, name: 'Demo', slug: 'demo', seedConfig: seedFile });
  const mcsHome = path.join(root, 'mcs-home');
  const ctx = await buildInstanceContext({
    instanceDir: ws.dir,
    env: { MCS_HOME: mcsHome, CLAUDE_CONFIG_DIR: scenario.claudeHome },
    cli: {},
    skillDir: skill,
    runtimeDir: path.join(skill, 'runtime'),
    build: { runtimeVersion: RUNTIME_VERSION, codeStamp: 'abcdef0123' },
  });
  contexts.push(ctx);
  const runtime = createInstanceRuntime(ctx);
  runtimes.push(runtime);
  await runtime.start();
  await idle(runtime);
  return { ctx, runtime, scenario, mcsHome };
}

async function idle(runtime: InstanceRuntime): Promise<void> {
  expect((await runtime.ingestUntilIdle({ timeoutMs: 30_000 })).idle).toBe(true);
}

/** The payloads of the scenario through the built handler, along a route of this instance, then ingested. */
async function deliverHooks({ ctx, runtime, scenario, mcsHome }: Instance): Promise<void> {
  if (scenario.hookPayloads.length === 0) return;
  await writeRouteFile(
    {
      instanceId: ctx.instanceId,
      instanceDir: ctx.instanceDir,
      mcsHome,
      repoDir: scenario.repo,
      hooksEnabled: true,
      sessionIds: [],
      transcriptsDir: scenario.projectDir,
      projectsRoot: path.join(scenario.claudeHome, 'projects'),
    },
    { stoppedAt: null },
    { now: Date.now() },
  );
  for (const { event, payload } of scenario.hookPayloads) {
    const run = await runHookHandler(payload, { mcsHome, event, direct: true });
    expect(run.code).toBe(0);
  }
  await idle(runtime);
}

interface SessionRow {
  readonly id: number;
  readonly state: string;
  readonly rule: string;
  readonly label: string;
  readonly matched: number;
  readonly pendingTools: number;
  readonly toolCalls: number;
  readonly toolErrors: number;
  readonly invalidLines: number;
}

function sessionRow(ctx: InstanceContext, sessionId: string): SessionRow | undefined {
  return ctx.db.driver
    .prepare<SessionRow>(
      `SELECT s.id, s.state, s.state_rule AS rule, s.label, s.matched, s.open_tool_count AS pendingTools,
              s.tool_call_count AS toolCalls,
              (SELECT count(*) FROM tool_calls t WHERE t.session_id = s.id AND t.outcome IN ('error', 'denied')) AS toolErrors,
              (SELECT coalesce(sum(f.invalid_json + f.not_object + f.shape_invalid), 0)
                 FROM transcript_files f WHERE f.session_id = s.id) AS invalidLines
         FROM sessions s WHERE s.session_uid = :sessionId`,
    )
    .get({ sessionId });
}

function totalsOf(aggregate: UsageAggregate): UsageTotals {
  const { input, output, cacheRead, cacheCreation } = aggregate.sum;
  return { input, output, cacheRead, cacheCreation, turns: aggregate.messages };
}

describe.each(PART_ONE)('scenario %s through the real runtime', (id) => {
  it('ends in the expected lifecycle state with the expected usage and counts', async () => {
    const instance = await ingest(id);
    const { ctx, scenario } = instance;
    await deliverHooks(instance);
    for (const session of scenario.sessions) {
      const expected = scenario.expected.sessions[session.key];
      if (expected === undefined) throw new Error(`no expectation for session ${session.key}`);
      // the registry is polled beside the import: its answer may come after the import is idle
      if (expected.lifecycle === 'waiting_input') {
        await waitFor(() => Promise.resolve(sessionRow(ctx, session.sessionId)?.state === 'waiting_input'), {
          what: 'the registry entry to reach the session',
          timeoutMs: 20_000,
          intervalMs: 100,
        });
      }
      const row = sessionRow(ctx, session.sessionId);
      if (row === undefined) throw new Error(`session ${session.key} was not imported`);
      expect(row.state, `state of ${session.key}, decided by ${row.rule}`).toBe(expected.lifecycle);
      expect({
        own: totalsOf(aggregateSession(ctx.db, ctx.scope, row.id, 'own')),
        total: totalsOf(aggregateSession(ctx.db, ctx.scope, row.id, 'total')),
      }).toEqual({ own: expected.usageOwn, total: expected.usageTotal });
      expect({
        pendingTools: row.pendingTools,
        toolCalls: row.toolCalls,
        toolErrors: row.toolErrors,
        invalidLines: row.invalidLines,
        matched: row.matched === 1,
      }).toEqual({
        pendingTools: expected.pendingTools,
        toolCalls: expected.toolCalls,
        toolErrors: expected.toolErrors,
        invalidLines: expected.invalidLines,
        matched: expected.matched,
      });
      if (expected.label !== undefined) expect(row.label).toBe(expected.label);
    }
    expect(totalsOf(aggregateInstance(ctx.db, ctx.scope, {}))).toEqual(scenario.expected.instanceUsage);
  });
});
