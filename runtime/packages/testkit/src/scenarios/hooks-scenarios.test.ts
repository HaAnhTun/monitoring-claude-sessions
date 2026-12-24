// The hook scenarios (06 6.3: S31, S32): their spool lines come from the real handler, run on the payloads of the scenario
// along a hand-written route file, never from a hand-built envelope. Every session id and tool use id of a line exists in
// the transcripts, and the disorder of S32 is made of those real lines.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { normalizePath, routeKey, type HookEnvelopeV1, type HookRouteV1 } from '@mcs/shared/protocol';
import { describe, expect, it } from 'vitest';

import { runHookHandler } from '../hooks.ts';
import { useTempDirs } from '../temp.ts';
import { buildScenario, type ScenarioId, type ScenarioResult } from './index.ts';

const makeTemp = useTempDirs();
const INSTANCE_ID = '11111111-1111-4111-8111-111111111111';

/** Runs every payload of the scenario through the handler and returns the spool lines in the order they were written. */
async function deliver(scenario: ScenarioResult, root: string): Promise<string[]> {
  const mcsHome = join(root, 'mcs-home');
  const workspace = normalizePath(join(root, 'workspace'));
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(mcsHome, 'routes'), { recursive: true });
  const route: HookRouteV1 = {
    v: 1,
    instanceId: INSTANCE_ID,
    workspace,
    spoolDir: `${workspace}/data/spool`,
    stateFile: `${workspace}/state.json`,
    enabled: true,
    match: { transcriptsDirs: [routeKey(scenario.projectDir)], sessionIds: [] },
    stoppedAt: null,
    spoolUntil: null,
    updatedAt: Date.now(),
  };
  writeFileSync(join(mcsHome, 'routes', `${INSTANCE_ID}.json`), JSON.stringify(route));
  for (const { event, payload } of scenario.hookPayloads) {
    const run = await runHookHandler(payload, { mcsHome, event });
    expect(run).toMatchObject({ code: 0, stdout: '', stderr: '' });
  }
  return readdirSync(route.spoolDir)
    .sort()
    .flatMap((name) => readFileSync(join(route.spoolDir, name), 'utf8').split('\n'))
    .filter((line) => line !== '');
}

/** The ids of every `tool_use` block of the transcripts of the scenario. */
function toolUseIds(scenario: ScenarioResult): Set<string> {
  const ids = new Set<string>();
  for (const session of scenario.sessions) {
    for (const file of [session.transcriptPath, ...session.agents.map((a) => a.transcriptPath)]) {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (line === '') continue;
        const record = JSON.parse(line) as { message?: { content?: unknown } };
        const content = record.message?.content;
        for (const block of Array.isArray(content) ? (content as { type?: string; id?: string }[]) : []) {
          if (block.type === 'tool_use' && block.id !== undefined) ids.add(block.id);
        }
      }
    }
  }
  return ids;
}

async function run(id: ScenarioId): Promise<{ scenario: ScenarioResult; lines: string[] }> {
  const root = makeTemp('hook-scenario').path;
  const scenario = await buildScenario(id, join(root, 'scenario'), { nowMs: Date.now() });
  return { scenario, lines: await deliver(scenario, root) };
}

function envelopes(lines: readonly string[]): HookEnvelopeV1[] {
  return lines.map((line) => JSON.parse(line) as HookEnvelopeV1);
}

function expectFromTranscripts(scenario: ScenarioResult, list: readonly HookEnvelopeV1[]): void {
  const sessions = new Set(scenario.sessions.map((s) => s.sessionId));
  const calls = toolUseIds(scenario);
  for (const envelope of list) {
    expect(sessions.has(envelope.session_id ?? '')).toBe(true);
    if (envelope.tool_use_id !== null) expect(calls).toContain(envelope.tool_use_id);
  }
}

describe('S31, hooks before the transcript', () => {
  it('spools one line per payload, and the transcript that appears later holds their ids', async () => {
    const { scenario, lines } = await run('S31');
    const list = envelopes(lines);
    expect(list.map((e) => e.event)).toEqual(['SessionStart', 'UserPromptSubmit', 'PreToolUse']);
    expect(statSync(scenario.sessions[0]?.transcriptPath ?? '', { throwIfNoEntry: false })).toBeUndefined();
    expect(await scenario.grow?.(0)).toBe(true);
    expectFromTranscripts(scenario, list);
    expect(list[2]?.tool_use_id).not.toBeNull();
  });
});

describe('S32, hooks beside the transcript, disordered', () => {
  it('spools real lines whose ids are in the transcript, and disorders only those lines', async () => {
    const { scenario, lines } = await run('S32');
    const list = envelopes(lines);
    expect(list).toHaveLength(scenario.hookPayloads.length);
    expectFromTranscripts(scenario, list);
    expect(list.filter((e) => e.tool_use_id !== null)).toHaveLength(6);

    const disordered = scenario.disorder?.(lines) ?? [];
    expect(disordered).toHaveLength(lines.length + 3);
    expect(disordered[1]).toBe(lines[2]);
    expect(disordered[2]).toBe(lines[1]);
    const readable = disordered.filter((line) => {
      try {
        JSON.parse(line);
        return true;
      } catch {
        return false;
      }
    });
    expect(disordered.length - readable.length).toBe(2);
    // the repeated line keeps its event uid
    const uids = envelopes(readable).map((e) => e.event_uid);
    expect(uids).toHaveLength(lines.length + 1);
    expect(new Set(uids)).toEqual(new Set(list.map((e) => e.event_uid)));
  });
});
