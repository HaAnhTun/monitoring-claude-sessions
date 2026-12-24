// The hook rows of the catalogue (06 6.3: S31, S32). A row holds raw payloads only: a consumer runs them through the real
// handler (`runHookHandler`), so no envelope is ever built by hand. S32 disorders the spool lines that handler wrote.
import { rmSync, utimesSync } from 'node:fs';

import type { TranscriptBuilder } from '../transcript.ts';
import {
  scenarioPrompt,
  type BuiltScenario,
  type ScenarioPlan,
  type ScenarioResult,
  type SessionPlan,
  type UsageTotals,
} from './types.ts';

const AGE_S = 10;
const S31_CALL = 'toolu_fixture_S31_1';
const S31_INPUT = { command: 'echo FIXTURE still running' };
const S31_PROMPT = scenarioPrompt('S31', 'a session whose hooks arrive first');
const S32_PROMPT = scenarioPrompt('S32', 'hooks beside a transcript');
const S32_ROUNDS = [0, 1, 2] as const;
/** S32 repeats this line, so it needs at least one more than its index. */
const REPEATED = 3;

const s32Call = (i: number): string => `toolu_fixture_S32_${String(i)}`;
const s32Input = (i: number): { command: string } => ({ command: `echo FIXTURE round ${String(i)}` });

function s32Script(b: TranscriptBuilder): void {
  b.user(S32_PROMPT);
  for (const i of S32_ROUNDS) {
    const id = b.toolUse('Bash', s32Input(i), { messageId: `msg_fixture_S32_${String(i)}`, id: s32Call(i) });
    b.toolResult(id, { content: `FIXTURE round ${String(i)} output` });
  }
}

const S32_HOOKS: NonNullable<SessionPlan['hooks']> = [
  { event: 'UserPromptSubmit', extra: { prompt: S32_PROMPT } },
  ...S32_ROUNDS.flatMap((i) => {
    const call = { tool_name: 'Bash', tool_input: s32Input(i), tool_use_id: s32Call(i) };
    return [
      { event: 'PreToolUse' as const, extra: call },
      { event: 'PostToolUse' as const, extra: call },
    ];
  }),
];

/**
 * The disorder of S32: the second and third line swapped, the fourth repeated (same `event_uid`), and two lines that are no
 * envelope, appended as raw text.
 */
function disorder(lines: readonly string[]): string[] {
  const repeated = lines[REPEATED];
  const [first, second, third, ...rest] = lines;
  if (first === undefined || second === undefined || third === undefined || repeated === undefined)
    throw new RangeError(`S32: the disorder needs at least ${String(REPEATED + 1)} lines`);
  return [first, third, second, ...rest, repeated, '{"v":1,"kind":"event", FIXTURE torn envelope', 'FIXTURE no json'];
}

const NOTHING: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, turns: 0 };

/** S31: the transcript is not there yet; `grow(0)` writes it, with the call the `PreToolUse` payload names. */
function transcriptLater({ result, nowMs, builder, expectations }: BuiltScenario): ScenarioResult {
  const file = result.sessions[0]?.transcriptPath ?? '';
  rmSync(file);
  let written = false;
  const later: ScenarioResult = {
    ...result,
    // what a reader of the hooks alone finds: one open call, no tokens, no prompt text to classify
    expected: {
      sessions: {
        main: {
          usageOwn: NOTHING,
          usageTotal: NOTHING,
          lifecycle: 'working',
          pendingTools: 1,
          toolCalls: 1,
          toolErrors: 0,
          invalidLines: 0,
          matched: false,
        },
      },
      instanceUsage: NOTHING,
    },
  };
  later.grow = (step) => {
    if (step >= 1) return Promise.resolve(false);
    if (step !== 0 || written) return Promise.reject(new RangeError(`S31: step ${String(step)} is not the next step`));
    written = true;
    builder('main').write(file);
    const at = new Date(nowMs - AGE_S * 1000);
    utimesSync(file, at, at);
    later.expected = expectations();
    return Promise.resolve(true);
  };
  return later;
}

export const HOOK_PLANS: readonly ScenarioPlan[] = [
  {
    id: 'S31',
    title: 'hooks before the transcript',
    sessions: [
      {
        key: 'main',
        ageS: AGE_S,
        lifecycle: 'working', // S-7b: the call of the PreToolUse hook is young
        pendingTools: 1,
        hooks: [
          { event: 'SessionStart' },
          { event: 'UserPromptSubmit', extra: { prompt: S31_PROMPT } },
          { event: 'PreToolUse', extra: { tool_name: 'Bash', tool_input: S31_INPUT, tool_use_id: S31_CALL } },
        ],
        script: (b) => {
          b.user(S31_PROMPT);
          b.toolUse('Bash', S31_INPUT, { messageId: 'msg_fixture_S31_0', id: S31_CALL });
        },
      },
    ],
    finish: transcriptLater,
  },
  {
    id: 'S32',
    title: 'hooks and transcript, disordered',
    sessions: [{ key: 'main', ageS: AGE_S, lifecycle: 'working', script: s32Script, hooks: S32_HOOKS }],
    finish: ({ result }) => ({ ...result, disorder }),
  },
];
