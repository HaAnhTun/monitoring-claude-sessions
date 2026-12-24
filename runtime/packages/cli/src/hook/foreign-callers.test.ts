// The stale-state audit of the hook handler (ADR 0109, docs/design/stale-state-audit.md), H-7: another agent tool that
// runs the Claude Code hooks must not create a session that never ends. A payload is dropped only when it carries the
// tool's marker AND names an event Claude Code does not send; everything else goes through (fail open).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';

import {
  INSTALLED_HOOK_EVENTS,
  canonicalJsonHash,
  routeKey,
  type HookEnvelopeV1,
  type HookRouteV1,
} from '@mcs/shared/protocol';
import { buildRepo, buildTaskWorkspace, hookPayload, useTempDirs } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { handleHook, sanitizeEventData, type HookDeps } from './main.ts';

const makeTemp = useTempDirs();
const SID = '11111111-2222-4333-8444-555555555555';
const INSTANCE = '6a0f3c1e-1b2c-4d3e-8f40-0123456789ab';
/** A value no log line may repeat. */
const SECRET = 'FIXTURE-FOREIGN-TEXT';

interface World {
  readonly transcript: string;
  /** `afterMs` moves the clock of the handler. */
  send(payload: Record<string, unknown>, argvEvent: string, afterMs?: number): Promise<void>;
  spooled(): HookEnvelopeV1[];
  logged(): Record<string, unknown>[];
}

function world(): World {
  const root = makeTemp('foreign').path;
  const { repo } = buildRepo(join(root, 'repo'));
  const workspace = buildTaskWorkspace(repo, { slug: 'task-a', config: {}, instance: { instanceId: INSTANCE } })
    .split(sep)
    .join('/');
  const transcripts = join(root, 'projects', 'p').split(sep).join('/');
  const home = join(root, 'home');
  mkdirSync(join(home, 'routes'), { recursive: true });
  const spoolDir = `${workspace}/data/spool`;
  const route: HookRouteV1 = {
    v: 1,
    instanceId: INSTANCE,
    workspace,
    spoolDir,
    stateFile: `${workspace}/state.json`,
    enabled: true,
    match: { transcriptsDirs: [routeKey(transcripts)], sessionIds: [] },
    stoppedAt: null,
    spoolUntil: null,
    updatedAt: 1,
  };
  writeFileSync(join(home, 'routes', `${INSTANCE}.json`), JSON.stringify(route));
  const lines = (file: string): unknown[] =>
    readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as unknown);
  return {
    transcript: `${transcripts}/${SID}.jsonl`,
    async send(payload, argvEvent, afterMs = 0) {
      const bytes = Buffer.from(JSON.stringify(payload));
      const deps: HookDeps = {
        env: { MCS_HOME: home },
        now: () => Date.UTC(2026, 9, 11, 14, 5) + afterMs,
        pid: 99,
        stdinIsTty: false,
        readStdin: () => Promise.resolve({ kept: bytes, total: bytes.length }),
      };
      await handleHook(['--mcs-hook', argvEvent], deps);
    },
    spooled() {
      if (!existsSync(spoolDir)) return [];
      return readdirSync(spoolDir).flatMap((name) => lines(join(spoolDir, name)) as HookEnvelopeV1[]);
    },
    logged() {
      const file = join(home, 'logs', 'hook-handler.jsonl');
      return existsSync(file) ? (lines(file) as Record<string, unknown>[]) : [];
    },
  };
}

/** What a foreign tool sends: its own event names, its marker, ids of the same shape. */
function foreign(w: World, event: string): Record<string, unknown> {
  return {
    session_id: SID,
    transcript_path: w.transcript,
    cwd: 'C:/FIXTURE/repo',
    hook_event_name: event,
    cursor_version: '2.0.0',
    prompt: SECRET,
  };
}

describe('TC-STALE-07 foreign hook callers', () => {
  it.each(['stop', 'beforeSubmitPrompt', 'preToolUse', 'sessionEnd'])(
    'drops %s with the marker: no envelope, no spool line, one log line without payload text',
    async (event) => {
      const w = world();
      await w.send(foreign(w, event), 'Stop');
      expect(w.spooled()).toEqual([]);
      expect(w.logged()).toEqual([
        {
          at: Date.UTC(2026, 9, 11, 14, 5),
          code: 'FOREIGN_CALLER',
          event,
          instanceId: null,
          pid: 99,
          detail: 'cursor_version',
        },
      ]);
    },
  );

  it('logs a repeating caller once an hour', async () => {
    const w = world();
    for (const afterMs of [0, 1, 3_599_999, 3_600_000]) await w.send(foreign(w, 'stop'), 'Stop', afterMs);
    expect(w.spooled()).toEqual([]);
    const first = Date.UTC(2026, 9, 11, 14, 5);
    expect(w.logged().map((line) => line['at'])).toEqual([first, first + 3_600_000]);
  });

  it('logs nothing for a session this machine does not monitor', async () => {
    const w = world();
    await w.send({ ...foreign(w, 'stop'), transcript_path: 'C:/FIXTURE/elsewhere/x.jsonl', session_id: null }, 'Stop');
    expect(w.spooled()).toEqual([]);
    expect(w.logged()).toEqual([]);
  });

  it.each(INSTALLED_HOOK_EVENTS)(
    'keeps the Claude payload of %s untouched, with or without the marker',
    async (name) => {
      const w = world();
      const plain = hookPayload(name, { sessionId: SID, cwd: 'C:/FIXTURE/repo', transcriptPath: w.transcript });
      await w.send(plain, name);
      await w.send({ ...plain, cursor_version: '2.0.0' }, name);
      const lines = w.spooled();
      expect(lines.map((line) => line.event)).toEqual([name, name]);
      for (const line of lines) expect(line.data).toEqual(sanitizeEventData(name, plain).data);
      expect(w.logged()).toEqual([]);
    },
  );

  it('keeps an unknown event name without the marker, and the marker without an event name', async () => {
    const w = world();
    const without = (key: string, event: string): Record<string, unknown> =>
      Object.fromEntries(Object.entries(foreign(w, event)).filter(([name]) => name !== key));
    await w.send(without('cursor_version', 'SomethingNew'), 'Stop');
    await w.send(without('hook_event_name', 'stop'), 'Stop');
    expect(w.spooled().map((line) => line.event)).toEqual(['SomethingNew', 'Stop']);
    expect(w.logged()).toEqual([]);
  });
});

// The hook half of H-2d (lifecycle/stale-state.test.ts holds the transcript half): the shim hashes the input it was given
// with the one shared function, so a permission request and the transcript result of the same call meet.
describe('TC-STALE-02 the hash of the hook shim', () => {
  it.each([
    { command: 'echo FIXTURE', description: 'd' },
    { b: { d: 1, c: [2, { f: 3, e: 4 }] }, a: 1e21 },
    { text: 'caf\u00e9 \u{1F600}', lone: '\ud800', empty: {}, nothing: null },
  ])('is canonicalJsonHash of tool_input', (input) => {
    for (const event of ['PreToolUse', 'PermissionRequest']) {
      const { data } = sanitizeEventData(event, { tool_name: 'Bash', tool_input: input });
      expect(data['tool_input_hash']).toBe(canonicalJsonHash(input));
    }
  });
});
