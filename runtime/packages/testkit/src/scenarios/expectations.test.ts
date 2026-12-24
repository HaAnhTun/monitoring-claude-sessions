// The expectations of the catalogue are computed from the builder inputs. This file checks them against a second opinion: a
// small reader that uses no builder code and no engine code and applies the token rules of 02 6.2 to the written files
// (message key = message id, the `iterations[0]` fallback, the per-field maximum of streaming snapshots, one count per id
// across all files with the oldest file as owner) and the line rules of 02 5.3 (a BOM is dropped, a last line without a
// line feed counts only when it is a whole object). A call that only a `PreToolUse` payload knows is an open call.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { useTempDirs } from '../temp.ts';
import { buildScenario, SCENARIO_IDS, type ScenarioId, type ScenarioResult, type UsageTotals } from './index.ts';

const makeTemp = useTempDirs();
const NOW = Date.UTC(2026, 9, 11, 14, 0, 0);

type Json = Record<string, unknown>;

const FIELDS = [
  ['input', 'input_tokens'],
  ['output', 'output_tokens'],
  ['cacheRead', 'cache_read_input_tokens'],
  ['cacheCreation', 'cache_creation_input_tokens'],
] as const;

type Values = Record<(typeof FIELDS)[number][0], number>;

interface ReadFile {
  readonly path: string;
  readonly session: string;
  readonly isAgent: boolean;
  readonly order: number;
  readonly usage: Map<string, Values>;
  readonly toolUses: string[];
  readonly results: Map<string, boolean>;
  readonly invalidLines: number;
}

const numberOf = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;

function valuesOf(usage: Json): Values {
  const iterations = usage['iterations'];
  const first = Array.isArray(iterations) ? (iterations[0] as Json | undefined) : undefined;
  const topIsEmpty = FIELDS.every(([, key]) => numberOf(usage[key]) === 0);
  const source =
    topIsEmpty && first !== undefined && FIELDS.some(([, key]) => numberOf(first[key]) > 0) ? first : usage;
  return Object.fromEntries(FIELDS.map(([name, key]) => [name, numberOf(source[key])])) as Values;
}

function maxInto(map: Map<string, Values>, id: string, values: Values): void {
  const known = map.get(id);
  if (known === undefined) {
    map.set(id, { ...values });
    return;
  }
  for (const [name] of FIELDS) known[name] = Math.max(known[name], values[name]);
}

/** The lines a reader takes from a transcript (02 5.3); a file that is not there yet has none. */
function linesOf(path: string): string[] {
  if (!existsSync(path)) return [];
  const pieces = readFileSync(path, 'utf8').replace(String.fromCharCode(0xfeff), '').split('\n');
  const tail = pieces.pop() ?? '';
  return isObjectText(tail) ? [...pieces, tail] : pieces;
}

function isObjectText(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

function readFile(path: string, session: string, isAgent: boolean): ReadFile {
  const usage = new Map<string, Values>();
  const toolUses: string[] = [];
  const results = new Map<string, boolean>();
  let invalidLines = 0;
  for (const line of linesOf(path)) {
    if (line === '') continue;
    let record: Json;
    try {
      record = JSON.parse(line) as Json;
    } catch {
      invalidLines += 1;
      continue;
    }
    const message = record['message'] as Json | undefined;
    if (record['type'] === 'assistant' && typeof message?.['id'] === 'string') {
      maxInto(usage, message['id'], valuesOf((message['usage'] ?? {}) as Json));
    }
    const content = message?.['content'];
    for (const block of Array.isArray(content) ? (content as Json[]) : []) {
      if (block['type'] === 'tool_use') toolUses.push(block['id'] as string);
      if (block['type'] === 'tool_result') results.set(block['tool_use_id'] as string, block['is_error'] === true);
    }
  }
  const stat = statSync(path, { throwIfNoEntry: false });
  const order = stat === undefined ? 0 : stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs;
  return { path, session, isAgent, order, usage, toolUses, results, invalidLines };
}

function totals(ids: Iterable<string>, global: Map<string, Values>): UsageTotals {
  const out = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, turns: 0 };
  for (const id of ids) {
    const values = global.get(id);
    if (values === undefined) continue;
    for (const [name] of FIELDS) out[name] += values[name];
    out.turns += 1;
  }
  return out;
}

function recompute(result: ScenarioResult): {
  sessions: Record<string, object>;
  instanceUsage: UsageTotals;
} {
  const files = result.sessions.flatMap((s) => [
    readFile(s.transcriptPath, s.key, false),
    ...s.agents.map((a) => readFile(a.transcriptPath, s.key, true)),
  ]);
  const global = new Map<string, Values>();
  const owner = new Map<string, ReadFile>();
  for (const file of files) {
    for (const [id, values] of file.usage) {
      maxInto(global, id, values);
      const current = owner.get(id);
      if (
        current === undefined ||
        file.order < current.order ||
        (file.order === current.order && file.path < current.path)
      ) {
        owner.set(id, file);
      }
    }
  }
  const owned = (keep: (file: ReadFile) => boolean): string[] =>
    [...owner].filter(([, file]) => keep(file)).map(([id]) => id);
  const sessions = Object.fromEntries(
    result.sessions.map((s) => {
      const mine = files.filter((f) => f.session === s.key);
      const results = new Map(mine.flatMap((f) => [...f.results]));
      const inFiles = mine.flatMap((f) => f.toolUses);
      const onlyHooked = result.hookPayloads.flatMap(({ event, payload }) => {
        const id = payload['tool_use_id'];
        return event === 'PreToolUse' && payload['session_id'] === s.sessionId && typeof id === 'string' ? [id] : [];
      });
      const uses = [...new Set([...inFiles, ...onlyHooked])];
      return [
        s.key,
        {
          usageOwn: totals(
            owned((f) => f.session === s.key && !f.isAgent),
            global,
          ),
          usageTotal: totals(
            owned((f) => f.session === s.key),
            global,
          ),
          toolCalls: uses.length,
          pendingTools: uses.filter((id) => !results.has(id)).length,
          toolErrors: [...results.values()].filter(Boolean).length,
          invalidLines: mine.reduce((sum, f) => sum + f.invalidLines, 0),
        },
      ];
    }),
  );
  return { sessions, instanceUsage: totals(global.keys(), global) };
}

async function build(id: ScenarioId): Promise<ScenarioResult> {
  return buildScenario(id, join(makeTemp('expect').path, 'root'), { nowMs: NOW });
}

describe('the expectations equal what an independent reader finds in the files', () => {
  it.each(SCENARIO_IDS)('%s', async (id) => {
    const result = await build(id);
    const read = recompute(result);
    expect(result.expected.instanceUsage).toEqual(read.instanceUsage);
    for (const [key, expected] of Object.entries(result.expected.sessions)) {
      const { usageOwn, usageTotal, toolCalls, pendingTools, toolErrors, invalidLines } = expected;
      expect({ usageOwn, usageTotal, toolCalls, pendingTools, toolErrors, invalidLines }, key).toEqual(
        read.sessions[key],
      );
    }
  });

  it('S08 takes the tokens from iterations[0], not from the zeroed top level', async () => {
    const result = await build('S08');
    const lines = readFileSync(result.sessions[0]?.transcriptPath ?? '', 'utf8');
    expect(lines).toContain('"input_tokens":0,"output_tokens":0');
    expect(result.expected.instanceUsage).toEqual({
      input: 52,
      output: 390,
      cacheRead: 9000,
      cacheCreation: 700,
      turns: 2,
    });
  });

  it('S13 gives the copied messages to the original and counts them once', async () => {
    const result = await build('S13');
    const [original, resumed] = result.sessions.map((s) => result.expected.sessions[s.key]);
    expect(original?.usageOwn.turns).toBe(12);
    expect(resumed?.usageOwn.turns).toBe(1);
    expect(result.expected.instanceUsage.turns).toBe(13);
  });

  it('S19 counts one message for the two parallel calls', async () => {
    const result = await build('S19');
    expect(result.expected.sessions['main']).toMatchObject({ toolCalls: 2, usageOwn: { turns: 2 } });
  });
});
