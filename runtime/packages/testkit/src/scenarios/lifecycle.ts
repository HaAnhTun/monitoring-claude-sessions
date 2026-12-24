// The lifecycle rows of the catalogue (06 6.3: S01, S02, S03, S05, S06, S09, S10, S16, S17, S18). The comment of each row
// names the rule of 02 7.4 that decides its state. Ages are seconds before `nowMs` and sit far from every threshold.
import type { TranscriptBuilder } from '../transcript.ts';
import { scenarioPrompt, type ScenarioId, type ScenarioPlan } from './types.ts';

/** The exact size of the S10 file: bookkeeping records only. */
const NO_RECORDS_BYTES = 216;

/** One tool call of the main agent with its answer. */
function round(b: TranscriptBuilder, messageId: string, i: number): void {
  const id = b.toolUse('Bash', { command: `echo FIXTURE round ${String(i)}` }, { messageId });
  b.toolResult(id, { content: `FIXTURE round ${String(i)} output` });
}

/** A prompt and one finished tool call: the beginning most rows share. */
function begin(b: TranscriptBuilder, id: ScenarioId, what: string): void {
  b.user(scenarioPrompt(id, what));
  round(b, `msg_fixture_${id}_0`, 0);
}

function pendingCall(b: TranscriptBuilder, messageId: string): void {
  b.toolUse('Bash', { command: 'echo FIXTURE still running' }, { messageId });
}

/**
 * Two bookkeeping lines of exactly `NO_RECORDS_BYTES` bytes together: the length of the prompt text of the second one
 * takes up what the first one and the fixed parts leave.
 */
function bookkeepingOnly(b: TranscriptBuilder): void {
  const sessionId = b.sessionId;
  const mode = { type: 'mode', mode: 'normal', sessionId };
  const last = (lastPrompt: string): { type: string; lastPrompt: string; sessionId: string } => ({
    type: 'last-prompt',
    lastPrompt,
    sessionId,
  });
  const bytes = (value: object): number => Buffer.byteLength(JSON.stringify(value)) + 1;
  const room = NO_RECORDS_BYTES - bytes(mode) - bytes(last('FIXTURE'));
  if (room < 0) throw new RangeError('bookkeepingOnly: the session id is too long for the fixed size');
  b.raw(mode).raw(last(`FIXTURE${'.'.repeat(room)}`));
}

export const LIFECYCLE_PLANS: readonly ScenarioPlan[] = [
  {
    id: 'S01',
    title: 'working',
    sessions: [
      {
        key: 'main',
        ageS: 10,
        lifecycle: 'working', // S-7e: in a turn, no open call, quiet below the stale threshold
        script: (b) => {
          b.user(scenarioPrompt('S01', 'three tool rounds'));
          for (let i = 0; i < 3; i += 1) round(b, `msg_fixture_S01_${String(i)}`, i);
        },
      },
    ],
  },
  {
    id: 'S02',
    title: 'waiting for input',
    sessions: [
      {
        key: 'main',
        ageS: 300,
        lifecycle: 'waiting_input', // S-6b: a live registry entry that says `waiting`
        registry: { status: 'waiting', waitingFor: 'permission prompt' },
        script: (b) => {
          begin(b, 'S02', 'ask before the next step');
          b.turnEnd();
        },
      },
    ],
  },
  {
    id: 'S03',
    title: 'waiting for a tool',
    sessions: [
      {
        key: 'main',
        ageS: 300,
        lifecycle: 'waiting_tool', // S-7c: a call open longer than active, shorter than the grace
        pendingTools: 1,
        script: (b) => {
          begin(b, 'S03', 'run a slow command');
          pendingCall(b, 'msg_fixture_S03_1');
        },
      },
    ],
  },
  {
    id: 'S05',
    title: 'turn ended',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended', // S-8e
        script: (b) => {
          begin(b, 'S05', 'one short task');
          b.turnEnd();
        },
      },
    ],
  },
  {
    id: 'S06',
    title: 'completed (hooks)',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'completed', // S-3b once the SessionEnd payload is delivered
        hooks: [
          { event: 'Stop', extra: { last_assistant_message: 'FIXTURE done' } },
          { event: 'SessionEnd', extra: { reason: 'other' } },
        ],
        script: (b) => {
          begin(b, 'S06', 'one short task, then exit');
          b.turnEnd();
          b.bookkeeping('cost-state');
        },
      },
    ],
  },
  {
    id: 'S09',
    title: 'tool open beyond the grace',
    sessions: [
      {
        key: 'main',
        ageS: 2000,
        lifecycle: 'unknown', // S-7d
        pendingTools: 1,
        script: (b) => {
          begin(b, 'S09', 'a command that never answers');
          pendingCall(b, 'msg_fixture_S09_1');
        },
      },
    ],
  },
  {
    id: 'S10',
    title: 'no records',
    matched: false,
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'unknown', // S-2: no conversational record and no hook
        script: bookkeepingOnly,
      },
    ],
  },
  {
    id: 'S16',
    title: 'API error',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        // S-8e: the synthetic record stops with `stop_sequence`; an API error alone is not a failure
        lifecycle: 'turn_ended',
        script: (b) => {
          begin(b, 'S16', 'a task that meets an overloaded API');
          b.apiError(529);
        },
      },
    ],
  },
  {
    id: 'S17',
    title: 'interrupted turn',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended', // S-8e with `turnOutcome: interrupted`
        script: (b) => {
          b.user(scenarioPrompt('S17', 'a task the user stops twice'));
          b.assistant({ messageId: 'msg_fixture_S17_aborted', abortedMidStream: true });
          b.interrupt();
          b.advance(5000);
          b.user('FIXTURE try again');
          const id = b.toolUse('Bash', { command: 'echo FIXTURE long' }, { messageId: 'msg_fixture_S17_tool' });
          b.toolResult(id, { content: 'FIXTURE interrupted', isError: true });
          b.interrupt({ forToolUse: true });
        },
      },
    ],
  },
  {
    id: 'S18',
    title: 'pending tool at the end, orphan call in the middle',
    sessions: [
      {
        key: 'main',
        ageS: 20,
        lifecycle: 'working', // S-7b: the orphan belongs to an ended turn, the last call is young
        pendingTools: 2,
        script: (b) => {
          b.user(scenarioPrompt('S18', 'a call that is never answered'));
          pendingCall(b, 'msg_fixture_S18_orphan');
          b.turnEnd();
          b.advance(300_000);
          b.user('FIXTURE go on');
          round(b, 'msg_fixture_S18_1', 1);
          pendingCall(b, 'msg_fixture_S18_2');
        },
      },
    ],
  },
];
