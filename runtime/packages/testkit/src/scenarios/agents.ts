// The agent rows of the catalogue (06 6.3: S04 one background subagent, S11 a running workflow, S12 a finished one). A
// running agent has age 0: that keeps it 60 s from the 60 s threshold of a subagent (05 4.11.3).
import type { JsonRecord, TranscriptBuilder } from '../transcript.ts';
import { scenarioPrompt, type AgentPlan, type ScenarioId, type ScenarioPlan } from './types.ts';

const S11_RUN = 'wf_fixture-s11';
const S12_RUN = 'wf_fixture-s12';
const WORKFLOW_TASK = 'task_fixture_workflow';

function agentRound(b: TranscriptBuilder, tag: string): void {
  b.user(`FIXTURE agent task ${tag}`);
  const id = b.toolUse('Bash', { command: 'echo FIXTURE agent step' }, { messageId: `msg_fixture_${tag}_0` });
  b.toolResult(id, { content: 'FIXTURE agent step output' });
}

/** An agent that is still writing: its last record is an answer that has not stopped. */
function runningAgent(tag: string): AgentPlan['script'] {
  return (b) => {
    agentRound(b, tag);
    b.assistant({ messageId: `msg_fixture_${tag}_1`, text: 'FIXTURE agent still working', stop: null });
  };
}

function workflowMeta(key: string): Record<string, unknown> {
  return {
    agentType: 'workflow-subagent',
    description: `FIXTURE ${key}`,
    spawnDepth: 1,
    workflowPhase: 'FIXTURE phase',
  };
}

/** The `Workflow` call of the main agent and its answer (`runId`); returns the `tool_use_id`. */
function launchWorkflow(b: TranscriptBuilder, id: ScenarioId, runId: string): string {
  b.user(scenarioPrompt(id, 'review in parallel'));
  const call = b.toolUse(
    'Workflow',
    { description: 'FIXTURE parallel review' },
    { messageId: `msg_fixture_${id}_launch` },
  );
  const result: JsonRecord = {
    runId,
    taskId: WORKFLOW_TASK,
    taskType: 'local_workflow',
    workflowName: 'FIXTURE-review',
    status: 'async_launched',
  };
  b.toolResult(call, { content: 'FIXTURE workflow launched', toolUseResult: result });
  return call;
}

const S11_AGENTS = ['one', 'two', 'three'] as const;
const S12_AGENTS = ['one', 'two', 'three', 'four'] as const;

export const AGENT_PLANS: readonly ScenarioPlan[] = [
  {
    id: 'S04',
    title: 'waiting for a child agent',
    sessions: [
      {
        key: 'main',
        ageS: 300,
        lifecycle: 'waiting_agent', // S-8a: the turn ended with one background agent pending
        script: (b) => {
          b.user(scenarioPrompt('S04', 'hand the work to a background agent'));
          b.agentLaunch({ agentId: 'a0000000000000004', background: true });
          b.turnEnd({ pendingBackgroundAgentCount: 1 });
        },
        agents: [
          {
            key: 'a0000000000000004',
            ageS: 0,
            meta: { agentType: 'general-purpose', description: 'FIXTURE agent task' },
            script: runningAgent('S04'),
          },
        ],
      },
    ],
  },
  {
    id: 'S11',
    title: 'workflow running',
    sessions: [
      {
        key: 'main',
        ageS: 300,
        lifecycle: 'waiting_agent', // S-8a: the turn ended with one workflow pending
        script: (b) => {
          launchWorkflow(b, 'S11', S11_RUN);
          b.turnEnd({ pendingWorkflowCount: 1 });
        },
        agents: S11_AGENTS.map((key, i) => ({
          key,
          ageS: i === 0 ? 180 : 0,
          meta: workflowMeta(key),
          script:
            i === 0
              ? (b: TranscriptBuilder): void => {
                  agentRound(b, `S11_${key}`);
                  b.assistant({ messageId: `msg_fixture_S11_${key}_1`, text: 'FIXTURE agent finished' });
                }
              : runningAgent(`S11_${key}`),
        })),
        workflow: {
          runId: S11_RUN,
          finished: false,
          journal: [
            ...S11_AGENTS.map((agent) => ({ type: 'started' as const, agent })),
            { type: 'result' as const, agent: 'one' },
          ],
        },
      },
    ],
  },
  {
    id: 'S12',
    title: 'workflow completed',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended', // S-8e: the notification turn ended with nothing pending
        script: (b) => {
          const call = launchWorkflow(b, 'S12', S12_RUN);
          b.turnEnd({ pendingWorkflowCount: 1 });
          b.advance(10_000);
          b.taskNotification({ taskId: WORKFLOW_TASK, toolUseId: call, status: 'completed' });
          b.turnEnd();
        },
        agents: S12_AGENTS.map((key) => ({
          key,
          ageS: 600,
          meta: workflowMeta(key),
          script: (b: TranscriptBuilder): void => {
            agentRound(b, `S12_${key}`);
            b.endTurnTool('StructuredOutput');
          },
        })),
        workflow: {
          runId: S12_RUN,
          finished: true,
          journal: [
            ...S12_AGENTS.map((agent) => ({ type: 'started' as const, agent })),
            { type: 'result' as const, agent: 'one' },
            { type: 'result' as const, agent: 'two' },
            { type: 'result' as const, agent: 'three' },
            { type: 'failed' as const, agent: 'four' },
          ],
        },
      },
    ],
  },
];
