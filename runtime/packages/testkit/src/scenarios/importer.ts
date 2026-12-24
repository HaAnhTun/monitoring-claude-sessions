// The importer rows of the catalogue (06 6.3: S14, S20-S24, S27, S29, S30) and the hostile strings (S34). The comment of a
// row names the record shapes of the transcript survey or the rule of 02 it pins.
import { renameSync, statSync, truncateSync, utimesSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

import { appendWithOpenHandle } from '../io.ts';
import { fillBigTranscript, type BookkeepingKind, type TranscriptBuilder } from '../transcript.ts';
import {
  scenarioPrompt,
  type BuiltScenario,
  type ScenarioExpectation,
  type ScenarioId,
  type ScenarioPlan,
  type ScenarioResult,
} from './types.ts';

/**
 * A prompt and one finished tool call: the beginning most rows of part 2 share. `tag` tells the message ids of the
 * sessions of one row apart (the id of a message counts once, whatever file holds it).
 */
export function begin(b: TranscriptBuilder, id: ScenarioId, what: string, tag = ''): void {
  b.user(scenarioPrompt(id, what));
  toolRound(b, `msg_fixture_${id}${tag}_0`, 0);
}

/** One tool call of the main agent with its answer. */
export function toolRound(b: TranscriptBuilder, messageId: string, i: number): void {
  const id = b.toolUse('Bash', { command: `echo FIXTURE round ${String(i)}` }, { messageId });
  b.toolResult(id, { content: `FIXTURE round ${String(i)} output` });
}

/** S14: 2 MB, a variant of the 70 MB file of the survey that the command `big` writes. */
const HUGE_TARGET_BYTES = 2 * 1024 * 1024;
/** The longest line the survey saw (05 4.4). */
const HUGE_LINE_BYTES = 1_315_795;

/** S24: the answer of one tool call, and the bytes of the torn last line that reach the disk. */
const LONG_OUTPUT_CHARS = 1_300_000;
const TORN_BYTES = 60;

const S20_AGENT = 'a0000000000000020';
const S22_AGENTS = [1, 2, 3, 4, 5].map((n) => `a000000000000022${String(n)}`);
const S22_STATUSES = ['completed', 'failed', 'killed', 'stopped'] as const;

const EMOJI = String.fromCodePoint(0x1f600);

const BOOKKEEPING: readonly BookkeepingKind[] = [
  'last-prompt',
  'ai-title',
  'custom-title',
  'agent-name',
  'mode',
  'permission-mode',
  'atis-latch',
  'file-history-snapshot',
  'file-history-delta',
  'bridge-session',
];

// ---- S30: the growing file -----------------------------------------------------------------------------------------------

const S30_AGE_S = 200;
/** Steps 0 to 19 open, append and close; steps 20 to 24 go through the open handle. */
const PLAIN_STEPS = 20;
const HANDLE_STEPS = 25;
const TRUNCATE_STEP = 25;
const REPLACE_STEP = 26;
const STEPS = 27;
/** The truncation cuts the file back to what it held after this step. */
const CUT_AFTER_STEP = 9;
const HANDLE_MS = 5;
/** A reader may hold the file for a moment while it is replaced (Windows). */
const RENAME_TRIES = 50;

async function replaceFile(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (attempt >= RENAME_TRIES) throw error;
      await delay(20);
    }
  }
}

/**
 * `grow(step)`: one round per step for 20 steps (open, append, close), 5 steps through one open handle, then a truncation
 * back to an earlier state, then a replacement by a new file that holds the whole history and one more round.
 */
function growing(built: BuiltScenario): ScenarioResult {
  const result: ScenarioResult = { ...built.result };
  const b = built.builder('main');
  const file = result.sessions[0]?.transcriptPath ?? '';
  let next = 0;
  let cut: { bytes: number; expected: ScenarioExpectation } | undefined;
  const newRound = (step: number): number => {
    const from = b.lines().length;
    toolRound(b, `msg_fixture_S30_${String(step + 1)}`, step + 1);
    return from;
  };
  result.grow = async (step) => {
    if (step >= STEPS) return false;
    if (step !== next) throw new RangeError(`S30: step ${String(step)} is not the next step (${String(next)})`);
    next += 1;
    if (step < PLAIN_STEPS) {
      b.appendTo(file, newRound(step));
      result.expected = built.expectations();
      if (step === CUT_AFTER_STEP) cut = { bytes: statSync(file).size, expected: result.expected };
    } else if (step < HANDLE_STEPS) {
      const from = newRound(step);
      await appendWithOpenHandle(file, b.lines().slice(from), { holdMs: HANDLE_MS, gapMs: HANDLE_MS });
      result.expected = built.expectations();
    } else if (step === TRUNCATE_STEP) {
      if (cut === undefined) throw new Error('S30: the state to cut back to was not recorded');
      truncateSync(file, cut.bytes);
      result.expected = cut.expected;
    } else if (step === REPLACE_STEP) {
      newRound(step);
      const replacement = `${file}.next`;
      b.write(replacement);
      await replaceFile(replacement, file);
      result.expected = built.expectations();
    }
    return true;
  };
  return result;
}

// ---- S34: hostile strings ------------------------------------------------------------------------------------------------

const ch = (code: number): string => String.fromCharCode(code);

/** Inert text that would matter if a view or a terminal took it for markup or control: no real address, nothing to run. */
const HOSTILE = [
  '<script>FIXTURE_inert()</script>',
  '<img src=x onerror=FIXTURE_inert()>',
  '&lt;b&gt; &amp;',
  '[FIXTURE link](javascript:void(0))',
  `${ch(0x202e)}FIXTURE reversed${ch(0x202c)}`,
  `${ch(0x2066)}FIXTURE isolated${ch(0x2069)}`,
  `${ch(0x1b)}[31mFIXTURE red${ch(0x1b)}[0m`,
  `${ch(0x9b)}31mFIXTURE${ch(0x07)}`,
  `FIXTURE${ch(0x2028)}line${ch(0x2029)}paragraph`,
  'F'.repeat(10_000),
].join(' ');

const HOSTILE_TABLE = [
  '',
  '| FIXTURE head | <b>bold</b> |',
  '| --- | --- |',
  '| `x` \\| y | [FIXTURE](javascript:void(0)) |',
].join('\n');

export const IMPORTER_PLANS: readonly ScenarioPlan[] = [
  {
    id: 'S14',
    title: 'huge transcript',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended',
        script: (b) => {
          b.user(scenarioPrompt('S14', 'a very long session with one huge line'));
          fillBigTranscript(b, { targetBytes: HUGE_TARGET_BYTES, maxLineBytes: HUGE_LINE_BYTES });
        },
      },
    ],
  },
  {
    id: 'S20',
    title: 'streaming snapshots',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended',
        script: (b) => {
          b.user(scenarioPrompt('S20', 'an agent whose answer arrives in pieces'));
          b.agentLaunch({ agentId: S20_AGENT, background: false });
          b.turnEnd();
        },
        agents: [
          {
            key: S20_AGENT,
            ageS: 600,
            meta: { agentType: 'general-purpose', description: 'FIXTURE agent task' },
            script: (b) => {
              b.user('FIXTURE agent task');
              // survey 8.1: three records of one id, the last one holds the final output
              b.assistant({ messageId: 'msg_fixture_S20_stream', snapshots: 3, outputPerRecord: [8, 8, 412] });
              // survey 8.3: no record of this id ever says why it stopped
              b.assistant({ messageId: 'msg_fixture_S20_open', stop: null });
            },
          },
        ],
      },
    ],
  },
  {
    id: 'S21',
    title: 'bookkeeping and cost state',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended', // S-8e: a trailing cost-state is an inference, not a SessionEnd
        script: (b) => {
          begin(b, 'S21', 'a short task followed by bookkeeping');
          b.turnEnd();
          for (const kind of BOOKKEEPING) b.bookkeeping(kind);
          b.bookkeeping('queue-operation', { operation: 'enqueue' });
          b.bookkeeping('queue-operation', { operation: 'dequeue' });
          b.bookkeeping('cost-state', { emptyModelUsage: true });
          b.bookkeeping('cost-state');
        },
      },
    ],
  },
  {
    id: 'S22',
    title: 'attachments and task notifications',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended',
        script: (b) => {
          b.user(scenarioPrompt('S22', 'five background agents report back'));
          const calls = S22_AGENTS.map((agentId) => ({
            agentId,
            toolUseId: b.agentLaunch({ agentId, background: true }),
          }));
          b.turnEnd();
          b.attachment('hook_success');
          b.attachment('queued_command');
          b.attachment('task_status');
          b.attachment('structured_output');
          b.attachment('total_tokens_reminder');
          b.attachment('date');
          b.attachment('environment');
          // the fifth notification has no status: it reports an event, not an end
          calls.forEach(({ agentId, toolUseId }, i) => {
            const status = S22_STATUSES[i];
            b.taskNotification({ taskId: agentId, toolUseId, ...(status === undefined ? {} : { status }) });
          });
          b.turnEnd();
        },
      },
    ],
  },
  {
    id: 'S23',
    title: 'rejected tool call',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended',
        script: (b) => {
          b.user(scenarioPrompt('S23', 'a command the user rejects'));
          const id = b.toolUse('Bash', { command: 'echo FIXTURE not allowed' }, { messageId: 'msg_fixture_S23_0' });
          b.toolResult(id, { content: 'FIXTURE the user rejected this', denial: true });
          b.turnEnd();
        },
      },
    ],
  },
  {
    id: 'S24',
    title: 'defensive encodings',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended',
        invalidLines: 1, // the torn last line is not consumed (02 5.3), the BOM is stripped (D27)
        script: (b) => {
          b.user(scenarioPrompt('S24', 'a file with every awkward encoding'));
          const id = b.toolUse('Bash', { command: 'echo FIXTURE long' }, { messageId: 'msg_fixture_S24_0' });
          b.toolResult(id, { content: `FIXTURE ${'x'.repeat(LONG_OUTPUT_CHARS)}`, toolUseResult: null });
          b.invalidLine();
          b.turnEnd();
          b.user('FIXTURE a prompt that is still being written to the disk');
        },
      },
    ],
    finish: ({ result, nowMs, builder }) => {
      const file = result.sessions[0]?.transcriptPath ?? '';
      builder('main').write(file, { crlf: true, bom: true, partialLastBytes: TORN_BYTES });
      const at = new Date(nowMs - 600_000);
      utimesSync(file, at, at);
      return result;
    },
  },
  {
    id: 'S27',
    title: 'records out of order',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended',
        script: (b) => {
          b.user(scenarioPrompt('S27', 'a clock that goes backwards'));
          b.advance(-30_000);
          b.assistant({ messageId: 'msg_fixture_S27_early', stop: null });
          b.advance(60_000);
          b.detach();
          b.user('FIXTURE a second root in the middle of the file');
          b.turnEnd();
        },
      },
    ],
  },
  {
    id: 'S29',
    title: 'odd values',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended',
        script: (b) => {
          b.user(scenarioPrompt('S29', 'values no schema expects'));
          b.assistant({ messageId: 'msg_fixture_S29_boolean', booleanUsageField: 'output_tokens' });
          const numeric = b.toolUse('Bash', { command: 42 }, { messageId: 'msg_fixture_S29_number' });
          b.toolResult(numeric);
          // the emoji is the 160th code point of the command and the 6,000th of the text (D10, D11)
          // (spaced: a long unbroken run would be redacted as a token before it is clipped)
          const command = `FIXTURE ${'x '.repeat(75)}x${EMOJI} tail`;
          const clipped = b.toolUse('Bash', { command }, { messageId: 'msg_fixture_S29_emoji' });
          b.toolResult(clipped);
          b.assistant({ messageId: 'msg_fixture_S29_text', text: `FIXTURE ${'y'.repeat(5991)}${EMOJI} tail` });
          b.turnEnd();
        },
      },
    ],
  },
  {
    id: 'S30',
    title: 'growing and replaced',
    sessions: [
      {
        key: 'main',
        ageS: S30_AGE_S, // old enough that the records of every step stay in the past
        lifecycle: 'working', // S-7e
        script: (b) => {
          begin(b, 'S30', 'a session that is still writing');
        },
      },
    ],
    finish: growing,
  },
  {
    id: 'S34',
    title: 'hostile strings',
    sessions: [
      {
        key: 'main',
        ageS: 600,
        lifecycle: 'turn_ended',
        script: (b) => {
          b.user(`${scenarioPrompt('S34', 'text that must stay text')} ${HOSTILE}${HOSTILE_TABLE}`);
          const id = b.toolUse(
            'Bash',
            { command: `echo FIXTURE ${HOSTILE}`, description: `FIXTURE ${HOSTILE_TABLE}` },
            { messageId: 'msg_fixture_S34_tool' },
          );
          b.toolResult(id, { content: `FIXTURE ${HOSTILE}${HOSTILE_TABLE}` });
          b.assistant({ messageId: 'msg_fixture_S34_text', text: `FIXTURE ${HOSTILE}${HOSTILE_TABLE}` });
          b.turnEnd();
        },
      },
    ],
  },
];
