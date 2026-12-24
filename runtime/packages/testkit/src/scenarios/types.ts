// Types of the scenario catalogue (06 6.2): what `buildScenario` returns, and the plan a catalogue row is written as. A plan
// states the builder inputs (the records, the ages) and what the lifecycle rules of 02 7.4 say about them; token and tool
// numbers are never typed in, `expectations.ts` computes them from the builders.
import type { LifecycleState } from '@mcs/shared';

import type { HookEventName } from '../hooks.ts';
import type { TranscriptBuilder } from '../transcript.ts';

/** The 35 ids of the catalogue. The registry in `index.ts` names the ones that are built. */
export type ScenarioId =
  | 'S01'
  | 'S02'
  | 'S03'
  | 'S04'
  | 'S05'
  | 'S06'
  | 'S06b'
  | 'S07'
  | 'S08'
  | 'S09'
  | 'S10'
  | 'S11'
  | 'S12'
  | 'S13'
  | 'S14'
  | 'S15'
  | 'S16'
  | 'S17'
  | 'S18'
  | 'S19'
  | 'S20'
  | 'S21'
  | 'S22'
  | 'S23'
  | 'S24'
  | 'S25'
  | 'S26'
  | 'S27'
  | 'S28'
  | 'S29'
  | 'S30'
  | 'S31'
  | 'S32'
  | 'S33'
  | 'S34';

export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  /** Counted message ids, synthetic ones included (02 6.2 rule 10). */
  turns: number;
}

export interface SessionExpectation {
  /** The messages of the main file that this session owns. */
  usageOwn: UsageTotals;
  /** `usageOwn` plus the messages of the agent files. */
  usageTotal: UsageTotals;
  lifecycle: LifecycleState;
  /** `tool_use` blocks of all files of the session that no record ever answers. */
  pendingTools: number;
  toolCalls: number;
  toolErrors: number;
  invalidLines: number;
  label?: string;
  matched?: boolean;
}

export interface ScenarioExpectation {
  /** By `ScenarioSession.key`. */
  sessions: Record<string, SessionExpectation>;
  /** Every message id of the scenario once. */
  instanceUsage: UsageTotals;
}

export interface ScenarioSession {
  key: string;
  sessionId: string;
  transcriptPath: string;
  agents: { agentId: string; transcriptPath: string; workflow: string | null }[];
}

export interface ScenarioResult {
  id: ScenarioId;
  /** Fake `CLAUDE_CONFIG_DIR`. */
  claudeHome: string;
  /** `<claudeHome>/projects/<folder of the scenario>`; `configJson.transcripts_dir` names it. */
  projectDir: string;
  /** The monitored repo (an empty one). */
  repo: string;
  sessions: ScenarioSession[];
  expected: ScenarioExpectation;
  /** Raw stdin payloads (`hookPayload`), in delivery order; spool lines only come from the real handler. */
  hookPayloads: { event: HookEventName; payload: Record<string, unknown> }[];
  /** A `config.json` for the instance, `schema_version: 1`, patterns in JavaScript syntax. */
  configJson: Record<string, unknown>;
  /**
   * Only the scenarios whose files change later (S30, S31): writes step `step` (0, 1, ... in order) and resolves true, or
   * false when there is no such step. After a step `expected` says what a reader of the files must find then.
   */
  grow?: (step: number) => Promise<boolean>;
  /** Only the scenario of two instances (S33): the first one is the `repo`, `projectDir` and `configJson` above. */
  instances?: readonly ScenarioInstance[];
  /** Only the scenario of disordered hooks (S32): the real spool lines, permuted, one repeated, two malformed ones added. */
  disorder?: (lines: readonly string[]) => string[];
}

/** One monitored repo of a scenario that has two, over the same Claude home. */
export interface ScenarioInstance {
  repo: string;
  projectDir: string;
  configJson: Record<string, unknown>;
  /** `ScenarioSession.key` of the sessions of this instance. */
  sessions: readonly string[];
  /** Every message id of those sessions once. */
  instanceUsage: UsageTotals;
}

// ---- plans -------------------------------------------------------------------------------------------------------------

export interface PlanContext {
  /** The session id of another session of the same scenario. */
  sessionId(key: string): string;
}

export interface AgentPlan {
  /** Stands for the agent inside the plan; the agent id is derived from it. */
  key: string;
  /** Age of the last record and of the file at `nowMs`, seconds. */
  ageS: number;
  meta: Record<string, unknown>;
  script: (b: TranscriptBuilder) => void;
}

export interface WorkflowPlan {
  runId: string;
  /** Writes `workflows/<runId>.json` with status `completed`. */
  finished: boolean;
  /** The records of `journal.jsonl` after `launched`, in order; `agent` is the key of an agent of the session. */
  journal: readonly { type: 'started' | 'result' | 'failed'; agent: string }[];
}

export interface SessionPlan {
  key: string;
  /** Age of the last record and of the file at `nowMs`, seconds. */
  ageS: number;
  /** What 02 7.4 says for these records at this age. */
  lifecycle: LifecycleState;
  /** Calls of the records that no record answers (default 0). */
  pendingTools?: number;
  script: (b: TranscriptBuilder, context: PlanContext) => void;
  /** The `cwd` of the records, when it is not the one of the scenario. */
  cwd?: string;
  /** Lines of the written file that no reader can parse (default 0). */
  invalidLines?: number;
  /** Record uuids and ids are those of the named session (a resumed copy). */
  uuidsOf?: string;
  agents?: readonly AgentPlan[];
  workflow?: WorkflowPlan;
  /** A registry entry of this session with a live pid. */
  registry?: { status: 'busy' | 'idle' | 'waiting'; waitingFor?: string };
  hooks?: readonly { event: HookEventName; extra?: Record<string, unknown> }[];
}

export interface ScenarioPlan {
  id: ScenarioId;
  title: string;
  /** False when no prompt of the scenario can match the session rule. */
  matched?: boolean;
  sessions: readonly SessionPlan[];
  /** The `cwd` of the records (default `/FIXTURE/scenarios/<id>`). */
  cwd?: string;
  /** The folder below `projects/` (default `FIXTURE-<id>`). */
  project?: string;
  /** Distinct running processes `finish` needs for registry entries; with fewer the build refuses and writes nothing. */
  liveProcesses?: number;
  /** What a row needs beyond a Claude home, or changes in it, once the home is written. */
  finish?: (built: BuiltScenario) => ScenarioResult;
}

/** What `ScenarioPlan.finish` is given. */
export interface BuiltScenario {
  readonly result: ScenarioResult;
  /** The folder the scenario is written into. */
  readonly root: string;
  readonly nowMs: number;
  /** The distinct processes a registry entry may name as alive (`BuildScenarioOptions.pid` and `morePids`). */
  readonly livePids: readonly number[];
  /** The builder that wrote the main file of a session. */
  readonly builder: (key: string) => TranscriptBuilder;
  /** The expectations computed from the builders as they are now. */
  readonly expectations: () => ScenarioExpectation;
}

/** The first prompt of a session: it matches the `session_rules` of the scenario configuration. */
export function scenarioPrompt(id: ScenarioId, what: string): string {
  return `FIXTURE scenario ${id}: ${what}`;
}
