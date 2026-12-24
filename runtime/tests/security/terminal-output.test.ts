// SEC-18 (05 sections 5.3 S-OUT and 5.6, ADR 0046) on the real CLI over hostile transcripts (the hostile scenario S34 of the
// plan): first prompts, tool names, tool input, replies and a working folder carry every C0 control but TAB and LF, DEL, every
// C1 control, the two Unicode line separators and every bidi control, with OSC 52 and OSC 0 sequences among them. No command
// puts one of them on stdout or stderr raw, in text mode or with `--json`, and the JSON still parses back to the input.
import { join } from 'node:path';

import { projectFolderName } from '@mcs/engine';
import { CliEnvelopeSchema } from '@mcs/shared';
import { TranscriptBuilder } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { forward, watchTranscriptsIn } from '../isolation/_hooks.ts';
import { settled } from '../isolation/_data.ts';
import { START_TIMEOUT_MS, closeAll, initTask, startTask, type TaskHome } from './_server.ts';

const SLUG = 'demo';

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** Every code point that must never reach a terminal raw. Written from the rule, not from the sanitiser under test. */
const FORBIDDEN: readonly number[] = [
  ...range(0x00, 0x08),
  ...range(0x0b, 0x1f),
  0x7f,
  ...range(0x80, 0x9f),
  0x061c,
  0x200e,
  0x200f,
  0x2028,
  0x2029,
  ...range(0x202a, 0x202e),
  ...range(0x2066, 0x2069),
];
const FORBIDDEN_SET: ReadonlySet<number> = new Set(FORBIDDEN);

/** The forbidden code points of `text`, as `U+XXXX`, each once. */
function rawUnsafe(text: string): string[] {
  const found = new Set<string>();
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    if (FORBIDDEN_SET.has(point)) found.add(`U+${point.toString(16).toUpperCase().padStart(4, '0')}`);
  }
  return [...found];
}

const escaped = (point: number): string => `\\u${point.toString(16).padStart(4, '0')}`;

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const OSC_52 = `${ESC}]52;c;RklYVFVSRQ==${BEL}`;
const OSC_TITLE = `${ESC}]0;FIXTURE-title${BEL}`;

/** A label holds 70 code points, so the forbidden points are spread over several sessions. NUL has a session of its own. */
const CHUNK = 30;
const chunks = range(0, Math.ceil((FORBIDDEN.length - 1) / CHUNK) - 1).map((n) =>
  String.fromCodePoint(...FORBIDDEN.slice(1 + n * CHUNK, 1 + (n + 1) * CHUNK)),
);

/** One session each: the first prompt is the whole label (no LF, nothing to strip at its ends). */
const PROMPTS: readonly string[] = [
  ...chunks.map((chunk, i) => `HOSTILE-${String(i)} ${chunk} END`),
  `HOSTILE-OSC ${OSC_52}${OSC_TITLE} END`,
  `HOSTILE-NUL ${String.fromCharCode(0)} END`,
];
/** What the label of each session must parse back to: the database gives a text back only up to its first NUL. */
const LABELS: readonly string[] = PROMPTS.map((prompt) => prompt.split(String.fromCharCode(0))[0] ?? '');
const ALL = String.fromCodePoint(...FORBIDDEN);
const TOOL_NAME = `Ba${ESC}[31msh`;

const sessionIdOf = (i: number): string => `e5cafe00-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
const IDS = PROMPTS.map((_, i) => sessionIdOf(i));

let task: TaskHome;

beforeAll(async () => {
  task = await initTask('sec-terminal');
  // the folder of the repository, so that `discover` reads these transcripts too
  const dir = join(task.claudeHome, 'projects', projectFolderName(task.repo).name);
  await watchTranscriptsIn({ slug: SLUG, mcs: (args: readonly string[]) => task.mcs(args) }, dir);
  const set = await task.mcs(['configure', '--task', SLUG, '--set', 'include_unmatched=true', '--reason', 'sec suite']);
  expect(set.code, set.stderr).toBe(0);
  PROMPTS.forEach((prompt, i) => {
    const id = sessionIdOf(i);
    const b = new TranscriptBuilder({
      sessionId: id,
      cwd: `${forward(dir)}/FIXTURE-${OSC_TITLE}`,
      startMs: Date.now() - 600_000 + i * 20_000,
    });
    b.user(prompt);
    const call = b.toolUse(TOOL_NAME, { command: `echo ${chunks[i % chunks.length] ?? ''}${OSC_52}` });
    b.toolResult(call, { isError: true, content: `FIXTURE failure ${ALL}` });
    b.assistant({ messageId: `msg_hostile_${String(i)}`, text: `FIXTURE reply ${ALL}${OSC_52}`, stop: 'end_turn' });
    b.write(join(dir, `${id}.jsonl`));
  });
  await startTask(task);
  await settled(task.port, IDS);
}, 2 * START_TIMEOUT_MS);

afterAll(closeAll, START_TIMEOUT_MS);

/** Runs a command and checks both streams; `codes` are the exit codes it may end with. */
async function clean(
  args: readonly string[],
  codes: readonly number[] = [0],
): Promise<{ stdout: string; stderr: string }> {
  const run = await task.mcs(args);
  const shown = args.map((arg) => JSON.stringify(arg)).join(' ');
  expect(codes, `${shown}: ${JSON.stringify(run.stderr)}`).toContain(run.code);
  expect(rawUnsafe(run.stdout), `stdout of ${shown}`).toEqual([]);
  expect(rawUnsafe(run.stderr), `stderr of ${shown}`).toEqual([]);
  return run;
}

const dataOf = (stdout: string): unknown => CliEnvelopeSchema.parse(JSON.parse(stdout)).data;

describe('hostile transcript text on the terminal (SEC-18)', () => {
  it('sessions list: escaped as text, and the JSON parses back to the first prompts', async () => {
    const text = await clean(['sessions', 'list', '--task', SLUG, '--all']);
    // the scan looks at output that really carries the hostile text, escaped
    expect(text.stdout).toContain(escaped(0x1b));
    expect(text.stdout).toContain(escaped(0x202e));
    expect(text.stdout).toContain(escaped(0x9b));

    const json = await clean(['sessions', 'list', '--task', SLUG, '--all', '--json']);
    const { items } = dataOf(json.stdout) as { items: { id: string; label: string }[] };
    expect(Object.fromEntries(items.map((item) => [item.id, item.label]))).toEqual(
      Object.fromEntries(LABELS.map((label, i) => [sessionIdOf(i), label])),
    );
  }, 120_000);

  it('sessions show: with and without --include-text, as text and as JSON', async () => {
    let shown = '';
    for (const id of IDS) {
      const args = ['sessions', 'show', '--task', SLUG, '--session', id];
      await clean(args);
      await clean([...args, '--json']);
      shown += (await clean([...args, '--include-text'])).stdout;
      const json = await clean([...args, '--include-text', '--json']);
      const result = dataOf(json.stdout) as { transcript: { entries: { k: string; text: string }[] } };
      const prompt = result.transcript.entries.find((entry) => entry.k === 'prompt');
      expect(prompt?.text).toBe(PROMPTS[IDS.indexOf(id)]);
    }
    for (const point of FORBIDDEN) {
      // CR ends a line in the text clipping of the reply; every other point is shown in its visible form
      if (point !== 0x0d) expect(shown, `U+${point.toString(16)}`).toContain(escaped(point));
    }
  }, 300_000);

  it('the other commands that print transcript text', async () => {
    const discovered = await clean(['discover']);
    expect(discovered.stdout).toContain('HOSTILE-');
    await clean(['discover', '--json']);
    for (const args of [
      ['usage', '--task', SLUG, '--by', 'session', '--since', 'all'],
      ['usage', '--task', SLUG, '--by', 'tool', '--since', 'all'],
      ['errors', '--task', SLUG],
      ['status', '--task', SLUG],
      ['inspect', '--task', SLUG],
      ['events', '--task', SLUG, '--since', '0', '--kind', 'all'],
    ]) {
      await clean(args);
      await clean([...args, '--json']);
    }
    // the session has only ended its turn: exit 1 says that the run did not complete
    for (const flags of [[], ['--json']]) {
      const verified = await clean(['verify-completion', '--task', SLUG, '--label', LABELS[0] ?? '', ...flags], [1]);
      // the label found the session: the answer is about its turn
      expect(verified.stdout).toContain('turn_ended');
    }
  }, 300_000);

  it('an error that answers a hostile argument shows it escaped', async () => {
    const hostile = `${OSC_52}${String.fromCodePoint(0x202e, 0x9b)}`;
    let said = '';
    for (const flags of [[], ['--json']]) {
      for (const args of [
        ['sessions', 'show', '--task', SLUG, '--session', hostile],
        [`nope${hostile}`],
        ['sessions', 'list', '--task', hostile],
      ]) {
        const run = await clean([...args, ...flags], [1, 2]);
        said += run.stdout + run.stderr;
      }
    }
    // an error that quotes the argument shows it in its visible form
    expect(said).toContain(escaped(0x202e));
  }, 120_000);
});
