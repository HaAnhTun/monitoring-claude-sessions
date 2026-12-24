// The catalogue list and the part 1 scenarios (06 6.3; part 2 is `scenarios-b.test.ts`): two builds give the same bytes, ids
// are real session ids, every piece of user text is FIXTURE text, the files are what each row of the catalogue says, and
// every age sits far from every threshold that could decide a state (05 4.11.3), measured on the written files and not read
// from a comment.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { SID_RE } from '@mcs/shared/protocol';
import { describe, expect, it } from 'vitest';

import { FIXTURE_MARKER_TEXT, useTempDirs } from '../temp.ts';
import { snapshotTree } from '../workspace.ts';
import { buildScenario, listScenarios, SCENARIO_IDS, type ScenarioResult } from './index.ts';

const makeTemp = useTempDirs();
const NOW = Date.UTC(2026, 9, 11, 14, 0, 0);

const PART_ONE = [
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
] as const;

const CATALOGUE = [
  'S01',
  'S02',
  'S03',
  'S04',
  'S05',
  'S06',
  'S06b',
  'S07',
  'S08',
  'S09',
  'S10',
  'S11',
  'S12',
  'S13',
  'S14',
  'S15',
  'S16',
  'S17',
  'S18',
  'S19',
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

type Json = Record<string, unknown>;

interface FileRecords {
  readonly path: string;
  readonly isAgent: boolean;
  readonly records: Json[];
}

async function build(id: (typeof PART_ONE)[number], purpose = 'scenario'): Promise<ScenarioResult> {
  return buildScenario(id, join(makeTemp(purpose).path, 'root'), { nowMs: NOW });
}

function transcriptsOf(result: ScenarioResult): FileRecords[] {
  return result.sessions.flatMap((session) =>
    [
      { path: session.transcriptPath, isAgent: false },
      ...session.agents.map((agent) => ({ path: agent.transcriptPath, isAgent: true })),
    ].map((file) => ({
      ...file,
      records: readFileSync(file.path, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as Json),
    })),
  );
}

function jsonlFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.jsonl'));
}

function blocks(record: Json): Json[] {
  const message = record['message'] as Json | undefined;
  const content = message?.['content'];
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

describe('listScenarios', () => {
  it('is the exported id list in order, each with a title', () => {
    expect(SCENARIO_IDS).toEqual(CATALOGUE);
    expect(listScenarios().map((s) => s.id)).toEqual(CATALOGUE);
    for (const scenario of listScenarios()) expect(scenario.title).not.toBe('');
  });

  it('refuses an id that is not built and a time that is no number', async () => {
    const root = makeTemp('scenario-refused').path;
    // @ts-expect-error: an id outside the catalogue, as a caller without types could pass it
    await expect(buildScenario('S99', root, { nowMs: NOW })).rejects.toThrow(RangeError);
    await expect(buildScenario('S01', root, { nowMs: Number.NaN })).rejects.toThrow(RangeError);
  });
});

describe.each(PART_ONE)('scenario %s', (id) => {
  it('built twice into two folders gives the same tree', async () => {
    const a = makeTemp('scenario-a').path;
    const b = makeTemp('scenario-b').path;
    const first = await buildScenario(id, join(a, 'root'), { nowMs: NOW });
    const second = await buildScenario(id, join(b, 'root'), { nowMs: NOW });
    expect(snapshotTree(join(a, 'root'))).toBe(snapshotTree(join(b, 'root')));
    expect(second.expected).toEqual(first.expected);
    expect(second.sessions.map((s) => s.sessionId)).toEqual(first.sessions.map((s) => s.sessionId));
  });

  it('has valid session ids, the marker, an expectation per session and every listed file', async () => {
    const result = await build(id);
    expect(result.id).toBe(id);
    expect(result.sessions.length).toBeGreaterThan(0);
    expect(Object.keys(result.expected.sessions)).toEqual(result.sessions.map((s) => s.key));
    for (const session of result.sessions) expect(session.sessionId).toMatch(SID_RE);
    expect(readFileSync(join(result.claudeHome, 'FIXTURE.md'), 'utf8')).toBe(FIXTURE_MARKER_TEXT);
    const listed = transcriptsOf(result).map((f) => relative(result.projectDir, f.path));
    const onDisk = jsonlFiles(result.projectDir).filter((name) => !name.endsWith('journal.jsonl'));
    expect(listed.sort()).toEqual(onDisk.sort());
    expect(result.configJson['transcripts_dir']).toBe(result.projectDir);
    expect(result.configJson['repo']).toBe(result.repo);
  });

  it('uses only FIXTURE text', async () => {
    const result = await build(id);
    for (const file of transcriptsOf(result)) {
      for (const text of file.records.flatMap(userTexts)) {
        expect(text.startsWith('[Request interrupted by user') || text.includes('FIXTURE'), text.slice(0, 80)).toBe(
          true,
        );
      }
    }
  });

  it('keeps every age at least 60 s from every threshold', async () => {
    const result = await build(id);
    const active = result.configJson['active_seconds'] as number;
    const grace = result.configJson['pending_tool_grace_seconds'] as number;
    for (const file of transcriptsOf(result)) {
      const thresholds = file.isAgent
        ? [SUBAGENT_ACTIVE_S, STALE_AFTER_S]
        : [active, grace, STALE_AFTER_S, ABANDONED_AFTER_S];
      const answered = new Set(
        file.records.flatMap((r) => blocks(r).map((block) => block['tool_use_id'] as string | undefined)),
      );
      const stamps = file.records.flatMap((r) =>
        typeof r['timestamp'] === 'string' ? [Date.parse(r['timestamp'])] : [],
      );
      const openCalls = file.records.flatMap((r) =>
        blocks(r)
          .filter((block) => block['type'] === 'tool_use' && !answered.has(block['id'] as string))
          .map(() => Date.parse(r['timestamp'] as string)),
      );
      const times = [statSync(file.path).mtimeMs, ...(stamps.length === 0 ? [] : [Math.max(...stamps)]), ...openCalls];
      for (const at of times) {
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

describe('what particular rows of the catalogue hold', () => {
  it('S02 writes a registry entry with a live pid that waits for a permission', async () => {
    const result = await build('S02');
    const file = join(result.claudeHome, 'sessions', `${String(process.pid)}.json`);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
      pid: process.pid,
      sessionId: result.sessions[0]?.sessionId,
      status: 'waiting',
      waitingFor: 'permission prompt',
    });
  });

  it('S06 has the Stop and SessionEnd payloads of its session and ends in a cost-state record', async () => {
    const result = await build('S06');
    expect(result.hookPayloads.map((p) => p.event)).toEqual(['Stop', 'SessionEnd']);
    for (const { payload } of result.hookPayloads) {
      expect(payload['session_id']).toBe(result.sessions[0]?.sessionId);
      expect(payload['transcript_path']).toBe(result.sessions[0]?.transcriptPath);
    }
    expect(result.hookPayloads[1]?.payload['reason']).toBe('other');
    expect(transcriptsOf(result)[0]?.records.at(-1)?.['type']).toBe('cost-state');
  });

  it('S10 is a 216 byte file of bookkeeping records only', async () => {
    const result = await build('S10');
    expect(statSync(result.sessions[0]?.transcriptPath ?? '').size).toBe(216);
    for (const record of transcriptsOf(result)[0]?.records ?? []) expect(record['uuid']).toBeUndefined();
  });

  it('S11 has a running workflow: three agents, one result in the journal, no status file', async () => {
    const result = await build('S11');
    const session = result.sessions[0];
    expect(session?.agents).toHaveLength(3);
    const runId = session?.agents[0]?.workflow ?? '';
    const dir = join(result.projectDir, session?.sessionId ?? '', 'subagents', 'workflows', runId);
    const journal = readFileSync(join(dir, 'journal.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => (JSON.parse(line) as Json)['type']);
    expect(journal).toEqual(['launched', 'started', 'started', 'started', 'result']);
    expect(readdirSync(join(result.projectDir, session?.sessionId ?? ''))).not.toContain('workflows');
  });

  it('S12 has a completed workflow: four agents, three results and one failure', async () => {
    const result = await build('S12');
    const session = result.sessions[0];
    const runId = session?.agents[0]?.workflow ?? '';
    const sessionDir = join(result.projectDir, session?.sessionId ?? '');
    const journal = readFileSync(join(sessionDir, 'subagents', 'workflows', runId, 'journal.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => (JSON.parse(line) as Json)['type'] as string);
    expect(session?.agents).toHaveLength(4);
    expect(journal.filter((type) => type === 'result')).toHaveLength(3);
    expect(journal.filter((type) => type === 'failed')).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(sessionDir, 'workflows', `${runId}.json`), 'utf8'))).toMatchObject({
      status: 'completed',
    });
    for (const file of transcriptsOf(result).filter((f) => f.isAgent)) {
      expect(file.records.at(-1)?.['toolEndsTurn']).toBe(true);
    }
  });

  it('S13 copies 40 records and 12 message ids into a second session and marks the first as continued', async () => {
    const result = await build('S13');
    const [original, resumed] = transcriptsOf(result);
    const uuids = new Set(original?.records.flatMap((r) => (typeof r['uuid'] === 'string' ? [r['uuid']] : [])));
    const shared = (resumed?.records ?? []).filter((r) => uuids.has(r['uuid'] as string));
    expect(shared).toHaveLength(40);
    const ids = shared.flatMap((r) => {
      const messageId = (r['message'] as Json | undefined)?.['id'];
      return typeof messageId === 'string' ? [messageId] : [];
    });
    expect(new Set(ids).size).toBe(12);
    // a copy is the same record under the new session id
    for (const copy of shared) {
      const source = original?.records.find((r) => r['uuid'] === copy['uuid']);
      expect({ ...copy, sessionId: source?.['sessionId'] }).toEqual(source);
    }
    expect(original?.records.at(-1)).toMatchObject({
      type: 'continued-in',
      continuedInSessionId: result.sessions[1]?.sessionId,
    });
    // the original comes first in path order too, which decides the owner when the creation times are equal
    expect((original?.path ?? '') < (resumed?.path ?? '')).toBe(true);
  });
});
