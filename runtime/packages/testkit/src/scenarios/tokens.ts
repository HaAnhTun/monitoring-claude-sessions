// The token rows of the catalogue (06 6.3: S08 zeroed top-level usage, S13 a resumed copy, S15 compaction, S19 parallel
// tool calls). All of them rest after an ended turn (rule S-8e).
import type { TranscriptBuilder } from '../transcript.ts';
import { scenarioPrompt, type ScenarioPlan } from './types.ts';

/** Turns of the shared part of S13: one prompt, one answer and its duration record each, one message id per turn. */
const COPIED_TURNS = 12;
const S13_ORIGINAL_AGE_S = 1200;
const S13_RESUMED_AGE_S = 600;
/** Records after the shared part of the resumed file, one second apart. */
const S13_NEW_RECORDS = 3;

/** 40 records with a uuid: 12 turns of 3 and one attachment after every third turn. */
function sharedPart(b: TranscriptBuilder): void {
  for (let i = 0; i < COPIED_TURNS; i += 1) {
    b.user(i === 0 ? scenarioPrompt('S13', 'a long task that is resumed') : `FIXTURE prompt ${String(i)}`);
    b.turnEnd();
    if (i % 3 === 0) b.attachment('environment');
  }
}

export const TOKEN_PLANS: readonly ScenarioPlan[] = [
  {
    id: 'S08',
    title: 'zeroed top-level usage',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended',
        script: (b) => {
          b.user(scenarioPrompt('S08', 'counters only in iterations'));
          b.assistant({
            messageId: 'msg_fixture_S08_a',
            zeroTopLevel: true,
            usage: {
              input_tokens: 30,
              output_tokens: 150,
              cache_read_input_tokens: 4000,
              cache_creation_input_tokens: 500,
            },
          });
          b.user('FIXTURE and again');
          b.assistant({
            messageId: 'msg_fixture_S08_b',
            zeroTopLevel: true,
            usage: {
              input_tokens: 22,
              output_tokens: 240,
              cache_read_input_tokens: 5000,
              cache_creation_input_tokens: 200,
            },
          });
        },
      },
    ],
  },
  {
    id: 'S13',
    title: 'resumed session copy',
    sessions: [
      {
        key: 'original',
        ageS: S13_ORIGINAL_AGE_S,
        lifecycle: 'turn_ended',
        script: (b, context) => {
          sharedPart(b);
          b.bookkeeping('continued-in', { continuedInSessionId: context.sessionId('resumed') });
        },
      },
      {
        key: 'resumed',
        ageS: S13_RESUMED_AGE_S,
        lifecycle: 'turn_ended',
        uuidsOf: 'original',
        script: (b) => {
          sharedPart(b);
          // the shared records keep their times: the gap is what remains of the age difference after the new records
          b.advance((S13_ORIGINAL_AGE_S - S13_RESUMED_AGE_S - S13_NEW_RECORDS) * 1000);
          b.user('FIXTURE resumed prompt');
          b.turnEnd();
        },
      },
    ],
  },
  {
    id: 'S15',
    title: 'compaction',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended',
        script: (b) => {
          b.user(scenarioPrompt('S15', 'a task that outgrows the context'));
          const id = b.toolUse('Bash', { command: 'echo FIXTURE' }, { messageId: 'msg_fixture_S15_tool' });
          b.toolResult(id);
          b.assistant({ messageId: 'msg_fixture_S15_before' });
          b.compact();
          b.assistant({ messageId: 'msg_fixture_S15_after', text: 'FIXTURE after the first compaction' });
          b.user('FIXTURE go on');
          b.assistant({ messageId: 'msg_fixture_S15_more' });
          b.compact({ attachment: true });
          b.turnEnd();
        },
      },
    ],
  },
  {
    id: 'S19',
    title: 'parallel tool calls',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended',
        script: (b) => {
          b.user(scenarioPrompt('S19', 'two calls at once'));
          const messageId = 'msg_fixture_S19_parallel';
          const first = b.toolUse('Bash', { command: 'echo FIXTURE first' }, { messageId });
          const second = b.toolUse('Bash', { command: 'echo FIXTURE second' }, { messageId });
          b.toolResult(first, { content: 'FIXTURE first output' });
          b.toolResult(second, { content: 'FIXTURE second output' });
          b.assistant({ messageId: 'msg_fixture_S19_done', text: 'FIXTURE both done' });
        },
      },
    ],
  },
];
