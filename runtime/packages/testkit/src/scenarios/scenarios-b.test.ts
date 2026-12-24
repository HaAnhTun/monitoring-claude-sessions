// The part 2 scenario catalogue (06 6.3): attempts evidence, importer cases, hooks, discovery and registry, hostile text.
// Two builds give the same bytes, every age sits far from every threshold that could decide a state (05 4.11.3), and the
// files are what each row of the catalogue says, measured on the written files.
import type * as Fs from 'node:fs';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { SID_RE } from '@mcs/shared/protocol';
import { describe, expect, it, vi } from 'vitest';

import { CANARY } from '../canary.ts';
import { FIXTURE_MARKER_TEXT, useTempDirs } from '../temp.ts';
import { projectDirName } from '../transcript.ts';
import { snapshotTree } from '../workspace.ts';
import { buildScenario, type ScenarioId, type ScenarioResult } from './index.ts';

/** Every path that was opened for reading (or read as a whole) by the code under test. */
const reads = vi.hoisted(() => [] as string[]);

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>();
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      reads.push(String(args[0]));
      return actual.readFileSync(...args);
    },
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      if (args[1] === 'r' || args[1] === 'r+') reads.push(String(args[0]));
      return actual.openSync(...args);
    },
  };
});

const makeTemp = useTempDirs();
const NOW = Date.UTC(2026, 9, 11, 14, 0, 0);

const PART_TWO = [
  'S06b',
  'S07',
  'S14',
  'S20',
  'S21',
  'S22',
  'S23',
  'S24',
  'S25',
  'S26',
  'S27',
  'S28',
  'S29',
  'S30',
  'S31',
  'S32',
  'S33',
  'S34',
] as const;

/** The defaults of the runtime that a config.json cannot set (02 7.8), in seconds. */
const SUBAGENT_ACTIVE_S = 60;
const STALE_AFTER_S = 1800;
const ABANDONED_AFTER_S = 86_400;
const MARGIN_S = 60;

/** The longest line the survey saw (05 4.4): the huge line of S14. */
const HUGE_LINE_BYTES = 1_315_795;
const MIB = 1024 * 1024;
const BOM = String.fromCharCode(0xfeff);
const DEAD_PID = 2_000_000_000;

type Json = Record<string, unknown>;

async function build(id: ScenarioId, purpose = 'scenario-b'): Promise<ScenarioResult> {
  return buildScenario(id, join(makeTemp(purpose).path, 'root'), { nowMs: NOW });
}

function parsed(line: string): Json | null {
  try {
    return JSON.parse(line.startsWith(BOM) ? line.slice(1) : line) as Json;
  } catch {
    return null;
  }
}

function jsonlFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.jsonl') && !name.endsWith('journal.jsonl'))
    .map((name) => join(dir, name));
}

const linesOf = (file: string): string[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line !== '');

const recordsOf = (file: string): Json[] =>
  linesOf(file)
    .map(parsed)
    .filter((record) => record !== null);

function blocks(record: Json): Json[] {
  const content = (record['message'] as Json | undefined)?.['content'];
  return Array.isArray(content) ? (content as Json[]) : [];
}

/** Every free text of a record that stands for something a person or a model wrote. */
function userTexts(record: Json): string[] {
  if (record['type'] !== 'user' && record['type'] !== 'assistant') return [];
  const content = (record['message'] as Json | undefined)?.['content'];
  const out: string[] = typeof content === 'string' ? [content] : [];
  for (const block of blocks(record)) {
    if (typeof block['text'] === 'string') out.push(block['text']);
    if (typeof block['content'] === 'string') out.push(block['content']);
    const input = block['input'] as Json | undefined;
    for (const key of ['command', 'description', 'prompt', 'note']) {
      if (typeof input?.[key] === 'string') out.push(input[key]);
    }
  }
  return out;
}

const sessionOf = (result: ScenarioResult, key: string): ScenarioResult['sessions'][number] => {
  const found = result.sessions.find((session) => session.key === key);
  if (found === undefined) throw new Error(`no session ${key}`);
  return found;
};

const transcriptOf = (result: ScenarioResult, key = 'main'): string => sessionOf(result, key).transcriptPath;

async function growAll(result: ScenarioResult): Promise<number> {
  if (result.grow === undefined) throw new Error('the scenario does not grow');
  let steps = 0;
  while (await result.grow(steps)) steps += 1;
  return steps;
}

describe.each(PART_TWO)('scenario %s', (id) => {
  it('built twice into two folders gives the same tree', async () => {
    const a = makeTemp('scenario-b-a').path;
    const b = makeTemp('scenario-b-b').path;
    const first = await buildScenario(id, join(a, 'root'), { nowMs: NOW });
    const second = await buildScenario(id, join(b, 'root'), { nowMs: NOW });
    expect(snapshotTree(join(a, 'root'))).toBe(snapshotTree(join(b, 'root')));
    expect(second.expected).toEqual(first.expected);
    expect(second.sessions.map((s) => s.sessionId)).toEqual(first.sessions.map((s) => s.sessionId));
  });

  it('has valid session ids, the marker, an expectation per session and no unlisted transcript', async () => {
    const result = await build(id);
    expect(result.id).toBe(id);
    expect(result.sessions.length).toBeGreaterThan(0);
    expect(Object.keys(result.expected.sessions)).toEqual(result.sessions.map((s) => s.key));
    for (const session of result.sessions) expect(session.sessionId).toMatch(SID_RE);
    expect(readFileSync(join(result.claudeHome, 'FIXTURE.md'), 'utf8')).toBe(FIXTURE_MARKER_TEXT);
    const listed = result.sessions.flatMap((s) => [s.transcriptPath, ...s.agents.map((a) => a.transcriptPath)]);
    // the transcript of S31 does not exist yet
    const onDisk = jsonlFiles(join(result.claudeHome, 'projects'));
    expect(onDisk.sort()).toEqual(id === 'S31' ? [] : listed.sort());
    expect(result.configJson['transcripts_dir']).toBe(result.projectDir);
    expect(result.configJson['repo']).toBe(result.repo);
  });

  it('uses only FIXTURE text', async () => {
    const result = await build(id);
    for (const file of jsonlFiles(join(result.claudeHome, 'projects'))) {
      for (const text of recordsOf(file).flatMap(userTexts)) {
        expect(text.includes('FIXTURE'), text.slice(0, 80)).toBe(true);
      }
    }
  });

  it('keeps every age at least 60 s from every threshold', async () => {
    const result = await build(id);
    const active = result.configJson['active_seconds'] as number;
    const grace = result.configJson['pending_tool_grace_seconds'] as number;
    const agentFiles = new Set(result.sessions.flatMap((s) => s.agents.map((a) => a.transcriptPath)));
    for (const file of jsonlFiles(join(result.claudeHome, 'projects'))) {
      const thresholds = agentFiles.has(file)
        ? [SUBAGENT_ACTIVE_S, STALE_AFTER_S]
        : [active, grace, STALE_AFTER_S, ABANDONED_AFTER_S];
      const records = recordsOf(file);
      const answered = new Set(records.flatMap((r) => blocks(r).map((b) => b['tool_use_id'] as string | undefined)));
      const stamps = records.flatMap((r) => (typeof r['timestamp'] === 'string' ? [Date.parse(r['timestamp'])] : []));
      const openCalls = records.flatMap((r) =>
        blocks(r)
          .filter((block) => block['type'] === 'tool_use' && !answered.has(block['id'] as string))
          .map(() => Date.parse(r['timestamp'] as string)),
      );
      for (const at of [statSync(file).mtimeMs, Math.max(...stamps), ...openCalls]) {
        const age = (NOW - at) / 1000;
        expect(age).toBeGreaterThanOrEqual(-1);
        for (const threshold of thresholds) {
          expect(Math.abs(age - threshold), `age ${String(age)} vs ${String(threshold)}`).toBeGreaterThanOrEqual(
            MARGIN_S - 0.01,
          );
        }
      }
    }
  });
});

describe('attempts evidence', () => {
  it.each([
    ['S06b', 'exit=0 status=PASS', 'completed'],
    ['S07', 'exit=1 status=FAIL', 'failed'],
  ] as const)('%s has a chain log that the attempts patterns of its config read', async (id, end, lifecycle) => {
    const result = await build(id);
    expect(result.configJson['chain_log']).toBe('logs/chain.log');
    const attempts = result.configJson['attempts'] as { label_prefix: string; start: string; end: string };
    const lines = linesOf(join(result.repo, 'logs', 'chain.log'));
    expect(lines).toHaveLength(2);
    const started = new RegExp(attempts.start, 'v').exec(lines[0] ?? '')?.groups;
    const ended = new RegExp(attempts.end, 'v').exec(lines[1] ?? '')?.groups;
    expect(`${attempts.label_prefix}${started?.['part'] ?? ''}`).toBe(result.expected.sessions['main']?.label);
    expect(ended?.['part']).toBe(started?.['part']);
    expect(lines[1]).toContain(end);
    // the run starts just before the first record of the session (the matching window is -15 s to +600 s)
    const first = Date.parse(recordsOf(transcriptOf(result))[0]?.['timestamp'] as string);
    const startedAt = Date.parse((started?.['time'] ?? '').replace(' ', 'T').replace(' +0000', 'Z'));
    expect(first - startedAt).toBeGreaterThanOrEqual(0);
    expect(first - startedAt).toBeLessThan(10_000);
    expect(result.expected.sessions['main']?.lifecycle).toBe(lifecycle);
  });

  it('S07 also has the StopFailure payload of its session', async () => {
    const result = await build('S07');
    expect(result.hookPayloads.map((p) => [p.event, p.payload['error']])).toEqual([['StopFailure', 'server_error']]);
  });
});

describe('importer cases', () => {
  it('S14 is a 2 MB transcript with one line of exactly the longest length seen', async () => {
    const result = await build('S14');
    const file = transcriptOf(result);
    expect(statSync(file).size).toBeGreaterThanOrEqual(2 * MIB);
    expect(statSync(file).size).toBeLessThan(2.1 * MIB);
    const lengths = linesOf(file).map((line) => Buffer.byteLength(line));
    expect(lengths.filter((n) => n === HUGE_LINE_BYTES)).toHaveLength(1);
    expect(Math.max(...lengths)).toBe(HUGE_LINE_BYTES);
    const ids = new Set(
      recordsOf(file).flatMap((r) => (r['type'] === 'assistant' ? [(r['message'] as Json)['id']] : [])),
    );
    expect(result.expected.instanceUsage.turns).toBe(ids.size);
  });

  it('S20 streams one subagent message in three records and leaves one unfinalized', async () => {
    const result = await build('S20');
    const agent = sessionOf(result, 'main').agents[0];
    const messages = recordsOf(agent?.transcriptPath ?? '').flatMap((r) =>
      r['type'] === 'assistant' ? [r['message'] as Json] : [],
    );
    const streamed = messages.filter((m) => m['id'] === messages[0]?.['id']);
    expect(streamed.map((m) => (m['usage'] as Json)['output_tokens'])).toEqual([8, 8, 412]);
    expect(messages.at(-1)?.['stop_reason']).toBeNull();
    expect(messages.at(-1)?.['id']).not.toBe(messages[0]?.['id']);
  });

  it('S21 ends the turn and then holds every bookkeeping record, with both cost-state forms', async () => {
    const result = await build('S21');
    const records = recordsOf(transcriptOf(result));
    const end = records.findIndex((r) => r['subtype'] === 'turn_duration');
    const after = records.slice(end + 1);
    expect(after.filter((r) => r['uuid'] !== undefined)).toEqual([]);
    expect(new Set(after.map((r) => r['type']))).toEqual(
      new Set([
        'last-prompt',
        'ai-title',
        'custom-title',
        'agent-name',
        'mode',
        'permission-mode',
        'atis-latch',
        'queue-operation',
        'file-history-snapshot',
        'file-history-delta',
        'bridge-session',
        'cost-state',
      ]),
    );
    const costs = after.filter((r) => r['type'] === 'cost-state').map((r) => Object.keys(r['modelUsage'] as Json));
    expect(costs).toHaveLength(2);
    expect(costs[0]).toEqual([]);
    expect(costs[1]?.some((key) => key.endsWith('[1m]'))).toBe(true);
    expect(after.at(-1)?.['type']).toBe('cost-state');
  });

  it('S22 has every attachment type, the four notification statuses and one event-only notification', async () => {
    const result = await build('S22');
    const records = recordsOf(transcriptOf(result));
    const types = records.flatMap((r) => (r['type'] === 'attachment' ? [(r['attachment'] as Json)['type']] : []));
    expect(new Set(types)).toEqual(
      new Set([
        'hook_success',
        'queued_command',
        'task_status',
        'structured_output',
        'total_tokens_reminder',
        'date',
        'environment',
      ]),
    );
    const statuses = records
      .flatMap(userTexts)
      .filter((text) => text.startsWith('<task-notification>'))
      .map((text) => /<status>([a-z]+)<\/status>/.exec(text)?.[1] ?? null);
    expect(statuses).toEqual(['completed', 'failed', 'killed', 'stopped', null]);
  });

  it('S23 has one rejected tool call', async () => {
    const result = await build('S23');
    const denied = recordsOf(transcriptOf(result)).filter((r) => r['toolDenialKind'] === 'user-rejected');
    expect(denied).toHaveLength(1);
    expect(result.expected.sessions['main']?.toolErrors).toBe(1);
  });

  it('S24 has a BOM, CRLF lines, one invalid line, a 1.3 MB line and a partial last line', async () => {
    const result = await build('S24');
    const bytes = readFileSync(transcriptOf(result));
    expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const pieces = bytes.toString('utf8').slice(1).split('\n');
    const partial = pieces.pop() ?? '';
    expect(partial).not.toBe('');
    expect(parsed(partial)).toBeNull();
    expect(pieces.every((line) => line.endsWith('\r'))).toBe(true);
    expect(pieces.filter((line) => parsed(line.slice(0, -1)) === null)).toHaveLength(1);
    expect(Math.max(...pieces.map((line) => Buffer.byteLength(line)))).toBeGreaterThan(1_300_000);
    expect(parsed(pieces[0] ?? '')).not.toBeNull();
    expect(result.expected.sessions['main']?.invalidLines).toBe(1);
  });

  it('S27 has a record earlier than its predecessor and a second root in the middle', async () => {
    const result = await build('S27');
    const records = recordsOf(transcriptOf(result)).filter((r) => r['uuid'] !== undefined);
    const times = records.map((r) => Date.parse(r['timestamp'] as string));
    expect(times.some((at, i) => i > 0 && at < (times[i - 1] ?? 0))).toBe(true);
    // the first record in file order is not the earliest one (D29)
    expect(Math.min(...times)).toBeLessThan(times[0] ?? 0);
    expect(records.filter((r) => r['parentUuid'] === null)).toHaveLength(2);
  });

  it('S29 has a boolean counter, a numeric command and emoji on the 160 and 6,000 boundaries', async () => {
    const result = await build('S29');
    const records = recordsOf(transcriptOf(result));
    const usages = records.flatMap((r) => (r['type'] === 'assistant' ? [(r['message'] as Json)['usage'] as Json] : []));
    expect(usages.some((usage) => usage['output_tokens'] === true)).toBe(true);
    const commands = records.flatMap(blocks).flatMap((b) => {
      const input = b['input'] as Json | undefined;
      return input === undefined ? [] : [input['command']];
    });
    expect(commands.some((command) => typeof command === 'number')).toBe(true);
    const emoji = String.fromCodePoint(0x1f600);
    const points = records.flatMap(userTexts).map((text) => Array.from(text));
    expect(points.some((text) => text[159] === emoji && text.length > 160)).toBe(true);
    expect(points.some((text) => text[5999] === emoji && text.length > 6000)).toBe(true);
  });

  it('S30 grows one round per step, then through an open handle, is cut, and is replaced', async () => {
    const result = await build('S30');
    const file = transcriptOf(result);
    const grow = result.grow;
    if (grow === undefined) throw new Error('S30 has no grow');
    const rounds = (): number => recordsOf(file).filter((r) => r['type'] === 'assistant').length;
    const initial = rounds();
    const sizes = [statSync(file).size];
    const turns = [result.expected.instanceUsage.turns];
    let steps = 0;
    while (await grow(steps)) {
      steps += 1;
      sizes.push(statSync(file).size);
      turns.push(result.expected.instanceUsage.turns);
      expect(result.expected.instanceUsage.turns).toBe(rounds());
    }
    expect(steps).toBe(27);
    for (let i = 1; i <= 25; i += 1) {
      expect(sizes[i]).toBeGreaterThan(sizes[i - 1] ?? 0);
      expect(turns[i]).toBe((turns[i - 1] ?? 0) + 1);
    }
    expect(turns[0]).toBe(initial);
    // step 26 cuts the file back, step 27 replaces it with the whole history and one more round
    expect(sizes[26]).toBeLessThan(sizes[25] ?? 0);
    expect(turns[26]).toBeLessThan(turns[25] ?? 0);
    expect(sizes[27]).toBeGreaterThan(sizes[25] ?? 0);
    expect(turns[27]).toBe((turns[25] ?? 0) + 1);
    expect(await grow(steps)).toBe(false);
    expect(readdirSync(result.projectDir)).toEqual([`${result.sessions[0]?.sessionId ?? ''}.jsonl`]);
  });

  it('S30 takes its steps in order', async () => {
    const result = await build('S30');
    await expect(result.grow?.(3)).rejects.toThrow(RangeError);
  });

  it('S30 gives the same bytes after the same steps', async () => {
    const a = makeTemp('grow-a').path;
    const b = makeTemp('grow-b').path;
    await growAll(await buildScenario('S30', join(a, 'root'), { nowMs: NOW }));
    await growAll(await buildScenario('S30', join(b, 'root'), { nowMs: NOW }));
    expect(snapshotTree(join(a, 'root'))).toBe(snapshotTree(join(b, 'root')));
  });
});

describe('hooks', () => {
  it('S31 has the three payloads of a session whose transcript appears later', async () => {
    const result = await build('S31');
    const file = transcriptOf(result);
    expect(result.hookPayloads.map((p) => p.event)).toEqual(['SessionStart', 'UserPromptSubmit', 'PreToolUse']);
    expect(statSync(file, { throwIfNoEntry: false })).toBeUndefined();
    expect(result.expected.sessions['main']).toMatchObject({ lifecycle: 'working', toolCalls: 1, pendingTools: 1 });
    expect(result.expected.instanceUsage.turns).toBe(0);
    expect(await growAll(result)).toBe(1);
    const calls = recordsOf(file)
      .flatMap(blocks)
      .filter((block) => block['type'] === 'tool_use');
    expect(calls.map((block) => block['id'])).toEqual([result.hookPayloads[2]?.payload['tool_use_id']]);
    expect(result.expected.sessions['main']).toMatchObject({ toolCalls: 1, pendingTools: 1, matched: true });
    expect(result.expected.instanceUsage.turns).toBe(1);
  });

  it('S32 permutes two lines, repeats one and appends two malformed lines', async () => {
    const result = await build('S32');
    const lines = ['a', 'b', 'c', 'd', 'e'];
    const out = result.disorder?.(lines) ?? [];
    expect(out.slice(0, 5)).toEqual(['a', 'c', 'b', 'd', 'e']);
    expect(out).toHaveLength(8);
    expect(out[5]).toBe('d');
    for (const line of out.slice(6)) expect(parsed(line)).toBeNull();
    expect(lines).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(() => result.disorder?.(['a'])).toThrow(RangeError);
  });
});

describe('discovery, registry and hostile text', () => {
  it('S25 writes busy, idle, waiting, background and dead entries, each with a key decoy nothing reads', async () => {
    reads.length = 0;
    const result = await build('S25');
    expect(reads.filter((path) => path.endsWith('.key'))).toEqual([]);
    const dir = join(result.claudeHome, 'sessions');
    const names = readdirSync(dir);
    const entries = names
      .filter((n) => n.endsWith('.json'))
      .map((n) => JSON.parse(readFileSync(join(dir, n), 'utf8')) as Json);
    expect(names.filter((n) => n.endsWith('.key'))).toHaveLength(entries.length);
    for (const name of names.filter((n) => n.endsWith('.key'))) {
      expect(statSync(join(dir, name)).size).toBe(CANARY.key.length);
    }
    const bySession = new Map(entries.map((entry) => [entry['sessionId'], entry]));
    const entryOf = (key: string): Json | undefined => bySession.get(sessionOf(result, key).sessionId);
    expect(entryOf('waiting')).toMatchObject({ pid: process.pid, status: 'waiting', kind: 'interactive' });
    expect(entryOf('idle')).toMatchObject({ status: 'idle', kind: 'interactive' });
    expect(entryOf('background')).toMatchObject({ status: 'busy', kind: 'bg' });
    expect(entryOf('dead')).toMatchObject({ pid: DEAD_PID, status: 'idle' });
    expect(new Set(entries.map((entry) => entry['pid'])).size).toBe(4);
    // the two idle entries differ only in their process: the dead one is not believed (S-8b needs a live entry)
    expect(Object.fromEntries(Object.entries(result.expected.sessions).map(([k, v]) => [k, v.lifecycle]))).toEqual({
      waiting: 'waiting_input',
      idle: 'waiting_input',
      background: 'working',
      dead: 'turn_ended',
    });
  });

  it('S25 built for another process names only processes the caller gave, never the builder', async () => {
    // a number that stands for a second running process: the builder trusts its caller and probes nothing
    const other = 424_242;
    const root = join(makeTemp('scenario-b').path, 'root');
    const result = await buildScenario('S25', root, { nowMs: NOW, pid: process.ppid, morePids: [other] });
    const dir = join(result.claudeHome, 'sessions');
    const entries = readdirSync(dir)
      .filter((n) => n.endsWith('.json'))
      .map((n) => JSON.parse(readFileSync(join(dir, n), 'utf8')) as Json);
    expect(entries).toHaveLength(4);
    const dead = sessionOf(result, 'dead').sessionId;
    const live = entries.filter((entry) => entry['sessionId'] !== dead).map((entry) => entry['pid']);
    expect(new Set(live).size).toBe(3);
    expect(live).toEqual(expect.arrayContaining([process.ppid, other]));
    expect(live).not.toContain(process.pid);
    expect(live).not.toContain(DEAD_PID);
  });

  it('S25 refuses to build without three processes for its live rows, and writes nothing', async () => {
    const root = join(makeTemp('scenario-b').path, 'root');
    for (const options of [
      { pid: process.ppid },
      { pid: process.ppid, morePids: [] },
      { pid: process.ppid, morePids: [process.ppid] },
    ]) {
      await expect(buildScenario('S25', root, { nowMs: NOW, ...options })).rejects.toThrow(
        /3 distinct running processes/,
      );
    }
    expect(existsSync(root)).toBe(false);
  });

  it('S26 has cwds with dots and spaces, both drive letter cases and a move into a subfolder', async () => {
    const result = await build('S26');
    const cwds = result.sessions.map((s) => [
      ...new Set(recordsOf(s.transcriptPath).flatMap((r) => (typeof r['cwd'] === 'string' ? [r['cwd']] : []))),
    ]);
    const launch = cwds.map((list) => list[0] ?? '');
    expect(launch.every((cwd) => cwd.includes('.') && cwd.includes(' '))).toBe(true);
    expect(new Set(launch.map((cwd) => cwd.charAt(0)))).toEqual(new Set(['C', 'c']));
    expect(new Set(launch.map((cwd) => cwd.toLowerCase())).size).toBe(1);
    const moved = cwds.find((list) => list.length === 2) ?? [];
    expect(moved[1]?.startsWith(`${moved[0] ?? ''}\\`)).toBe(true);
    expect(relative(join(result.claudeHome, 'projects'), result.projectDir)).toBe(
      projectDirName(launch.find((cwd) => cwd.startsWith('C')) ?? ''),
    );
  });

  it('S28 has a plain subagent in a project whose path contains workflows', async () => {
    const result = await build('S28');
    expect(result.projectDir).toContain('workflows');
    const agent = result.sessions[0]?.agents[0];
    expect(agent?.workflow).toBeNull();
    expect(relative(result.projectDir, agent?.transcriptPath ?? '').split(sep)).toHaveLength(3);
  });

  it('S33 builds two repos with overlapping rule labels', async () => {
    const result = await build('S33');
    const instances = result.instances ?? [];
    expect(instances).toHaveLength(2);
    expect(new Set(instances.map((i) => i.repo)).size).toBe(2);
    expect(new Set(instances.map((i) => i.projectDir)).size).toBe(2);
    expect(instances[0]).toMatchObject({ repo: result.repo, projectDir: result.projectDir });
    for (const instance of instances) {
      expect(statSync(join(instance.repo, '.claude', 'monitor', 'tasks')).isDirectory()).toBe(true);
      expect(instance.configJson).toMatchObject({ repo: instance.repo, transcripts_dir: instance.projectDir });
      expect(instance.configJson['session_rules']).toEqual(result.configJson['session_rules']);
      expect(jsonlFiles(instance.projectDir)).toEqual(instance.sessions.map((key) => transcriptOf(result, key)));
    }
    const labels = Object.values(result.expected.sessions).map((s) => s.label);
    expect(labels).toEqual(['scenario S33', 'scenario S33']);
    expect(instances.reduce((sum, i) => sum + i.instanceUsage.turns, 0)).toBe(result.expected.instanceUsage.turns);
  });

  it('S34 holds hostile strings as inert text, with no real address', async () => {
    const result = await build('S34');
    const texts = recordsOf(transcriptOf(result)).flatMap(userTexts);
    const all = texts.join('\n');
    for (const needle of ['<script>', '](javascript:void(0))', '| --- |']) expect(all).toContain(needle);
    for (const code of [0x1b, 0x9b, 0x202e, 0x2066, 0x2028, 0x2029]) {
      expect(all.includes(String.fromCharCode(code)), code.toString(16)).toBe(true);
    }
    expect(texts.some((text) => text.split(/\s/u).some((word) => word.length >= 10_000))).toBe(true);
    expect(all).not.toMatch(/https?:\/\//);
  });
});
