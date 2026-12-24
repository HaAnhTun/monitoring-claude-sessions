// The scenario catalogue (06 6.3): `buildScenario` writes one row below a folder and says what a reader of it must find.
// The files depend only on the id, `nowMs` and the seed (and, for a registry entry, on the processes it names): the `cwd`
// of the records and the name of the project folder are fixed text, so two builds in two folders are the same bytes. The
// real `~/.claude` is never read, and nothing is installed anywhere.
import { utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { buildClaudeHome, subagentPath, type SessionSpec } from '../claude-home.ts';
import { hookPayload } from '../hooks.ts';
import { writeFixtureMarker } from '../temp.ts';
import { detUuid, TranscriptBuilder, type TranscriptOptions } from '../transcript.ts';
import { buildRepo } from '../workspace.ts';
import { AGENT_PLANS } from './agents.ts';
import { ATTEMPTS_PLANS } from './attempts.ts';
import { DISCOVERY_PLANS, livePidsOf } from './discovery.ts';
import { expectationsOf, type BuiltSession } from './expectations.ts';
import { HOOK_PLANS } from './hooks.ts';
import { IMPORTER_PLANS } from './importer.ts';
import { LIFECYCLE_PLANS } from './lifecycle.ts';
import { TOKEN_PLANS } from './tokens.ts';
import type { PlanContext, ScenarioId, ScenarioPlan, ScenarioResult, ScenarioSession, SessionPlan } from './types.ts';

export type {
  ScenarioExpectation,
  ScenarioId,
  ScenarioInstance,
  ScenarioResult,
  ScenarioSession,
  SessionExpectation,
  UsageTotals,
} from './types.ts';

const PLANS: ReadonlyMap<ScenarioId, ScenarioPlan> = new Map(
  [
    ...LIFECYCLE_PLANS,
    ...AGENT_PLANS,
    ...TOKEN_PLANS,
    // @wp-begin WP-125
    ...ATTEMPTS_PLANS,
    ...IMPORTER_PLANS,
    ...HOOK_PLANS,
    ...DISCOVERY_PLANS,
    // @wp-end WP-125
  ]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((plan) => [plan.id, plan]),
);

/** The ids that are built, in order. */
export const SCENARIO_IDS: readonly ScenarioId[] = [...PLANS.keys()];

export function listScenarios(): { id: ScenarioId; title: string }[] {
  return [...PLANS.values()].map(({ id, title }) => ({ id, title }));
}

export interface BuildScenarioOptions {
  nowMs: number;
  /** Changes every id of the scenario (default 1). */
  seed?: number;
  /** The process a registry entry names as alive (default: this process). */
  pid?: number;
  /**
   * Further running processes for the rows that need several (S25 needs three in all). Without them the system process and
   * the parent of this process fill in; with them (also an empty list) the parent is never named.
   */
  morePids?: readonly number[];
}

/** The rule every scenario configuration has: the label of a session comes from its first prompt. */
const SESSION_RULE = { match: 'FIXTURE scenario (S[0-9]+b?):', label: 'scenario {1}' };

function touch(path: string, ms: number): void {
  const at = new Date(ms);
  utimesSync(path, at, at);
}

/** The record of a line, or null for a line that a row writes as invalid. */
function parsedLine(line: string): unknown {
  try {
    const record: unknown = JSON.parse(line);
    return record;
  } catch {
    return null;
  }
}

/** The time of the first record that puts the last record of `script` at `nowMs - ageS`. */
function startOf(
  options: Omit<TranscriptOptions, 'startMs'>,
  script: (b: TranscriptBuilder) => void,
  nowMs: number,
  ageS: number,
): number {
  const probe = new TranscriptBuilder({ ...options, startMs: 0 });
  script(probe);
  const span = probe.lines().reduce((latest, line) => {
    const record = parsedLine(line);
    if (typeof record !== 'object' || record === null || !('timestamp' in record)) return latest;
    return typeof record.timestamp === 'string' ? Math.max(latest, Date.parse(record.timestamp)) : latest;
  }, 0);
  return nowMs - ageS * 1000 - span;
}

const hex17 = (seed: string, key: string): string => detUuid(seed, key).replaceAll('-', '').slice(0, 17);

function build(id: ScenarioId, rootFolder: string, o: BuildScenarioOptions): ScenarioResult {
  const plan = PLANS.get(id);
  if (plan === undefined) throw new RangeError(`buildScenario: scenario '${id}' is not built`);
  if (!Number.isFinite(o.nowMs))
    throw new RangeError(`buildScenario: nowMs must be a finite number, got ${String(o.nowMs)}`);
  const livePids = livePidsOf(o);
  const needed = plan.liveProcesses ?? 0;
  if (livePids.length < needed)
    throw new RangeError(
      `buildScenario: ${id} needs ${String(needed)} distinct running processes for its live registry entries, got ` +
        `${String(livePids.length)}: give morePids (command line: --live-pids <pid,pid>)`,
    );
  const root = resolve(rootFolder);
  writeFixtureMarker(root);
  const { repo } = buildRepo(join(root, 'repo'));
  const claudeHome = join(root, 'claude-home');
  const projectsDir = join(claudeHome, 'projects');
  const project = plan.project ?? `FIXTURE-${id.toLowerCase()}`;
  const projectDir = join(projectsDir, project);
  const cwd = plan.cwd ?? `/FIXTURE/scenarios/${id.toLowerCase()}`;
  const cwdOf = (session: SessionPlan): string => session.cwd ?? cwd;
  const seed = `scenario|${id}|${String(o.seed ?? 1)}`;

  // sorted, so that the plan order of the sessions is also their path order (the tie break of the usage owner)
  const ids = plan.sessions.map((session) => detUuid(seed, `session-${session.key}`)).sort();
  const sessionIds = new Map(plan.sessions.map((session, i) => [session.key, ids[i] ?? '']));
  const context: PlanContext = {
    sessionId: (key) => {
      const found = sessionIds.get(key);
      if (found === undefined) throw new Error(`buildScenario: ${id} has no session ${key}`);
      return found;
    },
  };
  const agentIdOf = (session: SessionPlan, key: string): string =>
    // an agent the main transcript names itself (`Agent` tool) has its id as its key
    /^a[0-9a-f]{16}$/.test(key) ? key : hex17(seed, `agent-${session.key}-${key}`);

  const built: BuiltSession[] = [];
  const specs: SessionSpec[] = plan.sessions.map((session) => {
    const sessionId = context.sessionId(session.key);
    const uuidSeed = session.uuidsOf === undefined ? undefined : context.sessionId(session.uuidsOf);
    const base = { sessionId, cwd: cwdOf(session), ...(uuidSeed === undefined ? {} : { uuidSeed }) };
    const script = (b: TranscriptBuilder): void => {
      session.script(b, context);
    };
    const agents: TranscriptBuilder[] = [];
    let main: TranscriptBuilder | undefined;
    const facts: BuiltSession['facts'] = {
      lifecycle: session.lifecycle,
      pendingTools: session.pendingTools ?? 0,
      invalidLines: session.invalidLines ?? 0,
      matched: plan.matched !== false,
      ...(plan.matched === false ? {} : { label: `scenario ${id}` }),
    };
    built.push({
      key: session.key,
      get main(): TranscriptBuilder {
        if (main === undefined) throw new Error(`buildScenario: ${id} has not written session ${session.key}`);
        return main;
      },
      agents,
      facts,
    });
    return {
      id: sessionId,
      project,
      cwd: cwdOf(session),
      ...(uuidSeed === undefined ? {} : { uuidSeed }),
      startMs: startOf(base, script, o.nowMs, session.ageS),
      mtimeAgeMs: session.ageS * 1000,
      build: (b) => {
        script(b);
        main = b;
      },
      subagents: (session.agents ?? []).map((agent) => {
        const agentId = agentIdOf(session, agent.key);
        return {
          agentId,
          meta: agent.meta,
          mtimeAgeMs: agent.ageS * 1000,
          startMs: startOf({ sessionId, cwd: cwdOf(session), agentId }, agent.script, o.nowMs, agent.ageS),
          build: (b) => {
            agent.script(b);
            agents.push(b);
          },
        };
      }),
      ...(session.workflow === undefined
        ? {}
        : {
            workflow: {
              runId: session.workflow.runId,
              finished: session.workflow.finished,
              agents: (session.agents ?? []).map((agent) => agentIdOf(session, agent.key)),
            },
          }),
    };
  });

  const registry = plan.sessions.flatMap((session) =>
    session.registry === undefined
      ? []
      : [
          {
            pid: o.pid ?? process.pid,
            sessionId: context.sessionId(session.key),
            cwd: cwdOf(session),
            kind: 'interactive',
            entrypoint: 'cli',
            startedAt: o.nowMs - session.ageS * 1000 - 60_000,
            updatedAt: o.nowMs - session.ageS * 1000,
            ...session.registry,
          },
        ],
  );
  const home = buildClaudeHome(claudeHome, { sessions: specs, nowMs: o.nowMs, registry });

  // the journal of `buildClaudeHome` knows only `started` and `result`: a row states its own
  for (const session of plan.sessions) {
    const workflow = session.workflow;
    if (workflow === undefined) continue;
    const journal = join(
      projectDir,
      context.sessionId(session.key),
      'subagents',
      'workflows',
      workflow.runId,
      'journal.jsonl',
    );
    const records = [
      { type: 'launched' },
      ...workflow.journal.map(({ type, agent }) => ({
        type,
        agentId: agentIdOf(session, agent),
        key: `FIXTURE-key-${agent}`,
        ...(type === 'started' ? { label: `FIXTURE label ${agent}`, phase: 'FIXTURE phase' } : {}),
        ...(type === 'result' ? { result: { ok: true } } : {}),
      })),
    ];
    writeFileSync(journal, records.map((record) => `${JSON.stringify(record)}\n`).join(''));
    touch(journal, o.nowMs - session.ageS * 1000);
  }

  const sessions: ScenarioSession[] = plan.sessions.map((session) => {
    const sessionId = context.sessionId(session.key);
    const runId = session.workflow?.runId;
    return {
      key: session.key,
      sessionId,
      transcriptPath: home.sessionPath(sessionId),
      agents: (session.agents ?? []).map((agent) => {
        const agentId = agentIdOf(session, agent.key);
        return {
          agentId,
          transcriptPath: subagentPath(projectsDir, project, sessionId, agentId, runId),
          workflow: runId ?? null,
        };
      }),
    };
  });

  const hookPayloads = plan.sessions.flatMap((session) => {
    const sessionId = context.sessionId(session.key);
    const base = { sessionId, cwd: cwdOf(session), transcriptPath: home.sessionPath(sessionId) };
    return (session.hooks ?? []).map(({ event, extra }) => ({ event, payload: hookPayload(event, base, extra) }));
  });

  const result: ScenarioResult = {
    id,
    claudeHome,
    projectDir,
    repo,
    sessions,
    expected: expectationsOf(built),
    hookPayloads,
    configJson: {
      schema_version: 1,
      title: `FIXTURE scenario ${id}`,
      repo,
      transcripts_dir: projectDir,
      window_hours: 8,
      active_seconds: 120,
      pending_tool_grace_seconds: 900,
      session_rules: [SESSION_RULE],
      panels: { machine: false, git: false, logs: false, ledger: false, chain_log: false, attempts: false },
    },
  };
  if (plan.finish === undefined) return result;
  return plan.finish({
    result,
    root,
    nowMs: o.nowMs,
    livePids,
    builder: (key) => {
      const found = built.find((session) => session.key === key);
      if (found === undefined) throw new Error(`buildScenario: ${id} has no session ${key}`);
      return found.main;
    },
    expectations: () => expectationsOf(built),
  });
}

/** Writes the scenario under `root` (06 6.3). Rejects with `RangeError` for an unbuilt id or an unusable time. */
export function buildScenario(id: ScenarioId, root: string, o: BuildScenarioOptions): Promise<ScenarioResult> {
  try {
    return Promise.resolve(build(id, root, o));
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}
