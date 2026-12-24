// The stale-state audit of the lifecycle (ADR 0109, docs/design/stale-state-audit.md): cases where the evidence a session
// left behind could keep it in a state that is no longer true. TC-STALE-01..05 are H-1..H-5 of the audit.
// Events come from the real normalizers (hook envelopes, transcript records) and are folded with `applyEvent`.
import { attentionEventOf, attentionOf, TranscriptRecordShape, type AttentionClass } from '@mcs/shared';
import { canonicalJsonHash, type EnvelopeDataValue, type HookEnvelopeV1 } from '@mcs/shared/protocol';
import { describe, expect, it } from 'vitest';

import { FIXTURE_AGENT_ID, FIXTURE_SESSION_ID, fixtureEnvelope } from '../../test/fixtures/hooks.ts';
import type { LogicalEvent } from '../ingest/event-row.ts';
import { normalizeEnvelope } from '../ingest/hooks/normalize-envelope.ts';
import { normalizeRecord } from '../ingest/transcripts/normalize-record.ts';
import { sessionFile } from '../../test/fixtures/transcripts.ts';
import { deriveModel } from './derive-session.ts';
import { DEFAULT_LIFECYCLE_CFG, type LifecycleView } from './facts.ts';
import { applyEvent, emptyModel, type EventOrigin } from './merge.ts';

const T = 1_791_727_200_000;
const CFG = DEFAULT_LIFECYCLE_CFG;
const SID = FIXTURE_SESSION_ID;
const sec = (n: number): number => n * 1000;
const min = (n: number): number => n * 60_000;
const DAY = 86_400_000;
const HASH = '0123456789abcdef0123456789abcdef';
const TOOL = 'toolu_fixture_hook_001';

interface Tagged {
  readonly event: LogicalEvent;
  readonly origin: EventOrigin;
}

// ---- builders -------------------------------------------------------------------------------------------------------

function hook(
  event: string,
  dt: number,
  data: Record<string, EnvelopeDataValue> = {},
  top: Partial<HookEnvelopeV1> = {},
): Tagged[] {
  const envelope = fixtureEnvelope(event, {
    receivedAt: T + dt,
    eventUid: `uid-${event}-${String(dt)}`,
    data,
    top,
  });
  return normalizeEnvelope(envelope).events.map((e) => ({ event: e, origin: 'hook' as const }));
}

const prompt = (dt: number): Tagged[] => hook('UserPromptSubmit', dt);
const preTool = (dt: number): Tagged[] => hook('PreToolUse', dt);
const permission = (dt: number): Tagged[] => hook('PermissionRequest', dt);
const notification = (dt: number, type: string): Tagged[] => hook('Notification', dt, { notification_type: type });
const stop = (dt: number, backgroundTasks = 0): Tagged[] =>
  hook('Stop', dt, { background_task_count: backgroundTasks });
const start = (dt: number, source: string): Tagged[] => hook('SessionStart', dt, { source });
const end = (dt: number): Tagged[] => hook('SessionEnd', dt);

function registry(
  status: 'busy' | 'idle' | 'waiting',
  dt: number,
  over: { waitingFor?: string; pidAlive?: boolean } = {},
): Tagged[] {
  return [
    {
      event: {
        k: 'external.registry',
        sessionId: SID,
        status,
        ...(over.waitingFor === undefined ? {} : { waitingFor: over.waitingFor }),
        pid: 4242,
        pidAlive: over.pidAlive ?? true,
        observedAt: T + dt,
      },
      origin: 'external',
    },
  ];
}

/** One transcript record through the record normalizer; `text` is the JSON line as Claude Code writes it. */
function transcript(dt: number, type: 'user' | 'assistant', text: string): Tagged[] {
  const record = TranscriptRecordShape.parse({
    type,
    uuid: `uuid-${String(dt)}`,
    sessionId: SID,
    timestamp: new Date(T + dt).toISOString(),
    ...(JSON.parse(text) as Record<string, unknown>),
  });
  const out = normalizeRecord(record, sessionFile({ sessionId: SID }), { offset: dt, length: 1, lineNo: 1 });
  return out.events.map((e) => ({ event: e, origin: 'transcript' as const }));
}

const toolResult = (dt: number, denied: boolean): Tagged[] =>
  transcript(
    dt,
    'user',
    JSON.stringify({
      ...(denied ? { toolDenialKind: 'user' } : {}),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: TOOL, is_error: denied }] },
    }),
  );

const interrupted = (dt: number): Tagged[] =>
  transcript(dt, 'user', JSON.stringify({ message: { role: 'user', content: '[Request interrupted by user]' } }));

function viewAt(events: readonly Tagged[], dt: number): LifecycleView {
  const model = events.reduce((m, { event, origin }) => applyEvent(m, event, origin), emptyModel());
  return deriveModel(model, T + dt, CFG).session;
}

function attention(view: LifecycleView): AttentionClass {
  return attentionOf({
    state: view.state,
    rule: view.ruleId,
    waitReason: view.waitReason,
    turnOutcome: view.turnOutcome,
  });
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, at) =>
    permutations([...items.slice(0, at), ...items.slice(at + 1)]).map((rest) => [item, ...rest]),
  );
}

// ---- H-1 --------------------------------------------------------------------------------------------------------------

describe('TC-STALE-01 late hooks after a Stop never revive working', () => {
  const turn = [...prompt(0), ...preTool(sec(1)), ...hook('PostToolUse', sec(2)), ...stop(sec(3))];
  const agentTop = { agent_id: FIXTURE_AGENT_ID, agent_type: 'general-purpose' };
  const late: Tagged[][] = [
    hook('SubagentStop', sec(4), {}, agentTop),
    hook('PostToolUse', sec(5)),
    hook('PreCompact', sec(6)),
    stop(sec(7)),
    notification(sec(8), 'idle_prompt'),
  ];

  it('in every delivery order, after each late hook', () => {
    const busy = new Set(['working', 'running', 'waiting_tool', 'waiting_agent']);
    const seen = new Set<string>();
    for (const order of permutations(late)) {
      let events: Tagged[] = turn;
      for (const next of order) {
        events = [...events, ...next];
        for (const at of [sec(9), min(3), min(40)]) {
          const view = viewAt(events, at);
          if (busy.has(view.state)) seen.add(`${view.state} ${view.ruleId}`);
        }
      }
    }
    expect([...seen]).toEqual([]);
  });

  it('waiting_agent comes back only with a later SubagentStart', () => {
    const events = [...turn, ...late.flat(), ...hook('SubagentStart', sec(20), {}, agentTop)];
    expect(viewAt(events, sec(21))).toMatchObject({ state: 'waiting_agent', ruleId: 'S-8a' });
  });
});

// ---- H-2 --------------------------------------------------------------------------------------------------------------

describe('TC-STALE-02 an answered permission stops asking', () => {
  /** Prompt, the tool call, the dialog at 2 s. */
  const asked = [...prompt(0), ...preTool(sec(1)), ...permission(sec(2))];
  /** `asked` plus the notification Claude Code sends when the dialog stays open. */
  const notified = [...asked, ...notification(sec(8), 'permission_prompt')];

  it('denied: the PermissionDenied hook or the denied transcript result closes it', () => {
    expect(viewAt(asked, sec(30)).ruleId).toBe('S-6a');
    for (const closing of [hook('PermissionDenied', sec(9)), toolResult(sec(9), true)]) {
      const view = viewAt([...notified, ...closing], sec(30));
      expect(view.state).not.toBe('waiting_input');
      expect(attention(view).posture).toBe('working');
    }
  });

  it('answered: the end or the batch of the same input closes it', () => {
    for (const closing of [hook('PostToolUse', sec(9)), hook('PostToolBatch', sec(9)), toolResult(sec(9), false)]) {
      expect(viewAt([...notified, ...closing], sec(30)).state).not.toBe('waiting_input');
    }
  });

  it('approved, long tool: a busy registry observed after the dialog ends needs_you', () => {
    const view = viewAt([...asked, ...registry('busy', sec(20))], min(10));
    expect(view).toMatchObject({ state: 'waiting_tool', ruleId: 'S-7c' });
    expect(attention(view).posture).toBe('working');
  });

  it('approved after the permission_prompt notification: the notification stops asking too', () => {
    const view = viewAt([...notified, ...registry('busy', sec(20))], min(10));
    expect(view).toMatchObject({ state: 'waiting_tool', ruleId: 'S-7c' });
  });

  it('a busy stamp up to one registry poll after the request does not veto', () => {
    const limit = sec(2) + CFG.registryPollMs;
    for (const at of [sec(1), sec(2), limit]) {
      expect(viewAt([...asked, ...registry('busy', at)], min(10)).ruleId).toBe('S-6a');
    }
    expect(viewAt([...asked, ...registry('busy', limit + 1)], min(10)).ruleId).toBe('S-7c');
  });

  it('never when the registry says waiting, idle or a dead process', () => {
    const waiting = registry('waiting', sec(20), { waitingFor: 'permission prompt' });
    expect(viewAt([...asked, ...waiting], min(10)).ruleId).toBe('S-6a');
    // the latest observation counts, whatever an earlier one said
    expect(viewAt([...asked, ...registry('busy', sec(10)), ...waiting], min(10)).ruleId).toBe('S-6a');
    expect(viewAt([...asked, ...registry('idle', sec(20))], min(10)).ruleId).toBe('S-6a');
    expect(viewAt([...asked, ...registry('busy', sec(20), { pidAlive: false })], min(10)).ruleId).toBe('S-6a');
  });

  it('a request made after the busy stamp is open again', () => {
    const again = hook('PermissionRequest', sec(60), { tool_input_hash: 'f'.repeat(32) });
    expect(viewAt([...notified, ...registry('busy', sec(20)), ...again], min(10))).toMatchObject({
      ruleId: 'S-6a',
      waitReason: 'permission',
    });
  });

  it('only the permission dialog is vetoed: an elicitation still asks', () => {
    const asks = [...prompt(0), ...preTool(sec(1)), ...notification(sec(8), 'elicitation_dialog')];
    expect(viewAt([...asks, ...registry('busy', sec(20))], min(10))).toMatchObject({
      ruleId: 'S-6c',
      waitReason: 'elicitation',
    });
  });

  // ---- H-2d: one input, hashed as the hook shim does (from the stdin payload) and by the transcript normalizer -------
  // The shim calls `canonicalJsonHash` on `tool_input`; that it does is pinned in cli/src/hook/foreign-callers.test.ts.

  const INPUTS: readonly string[] = [
    '{"command":"echo FIXTURE"}',
    '{"command":"echo FIXTURE","description":"d","timeout":120000}',
    '{"text":"caf\\u00e9 \\u4f60\\u597d \\ud83d\\ude00"}',
    '{"a":{"b":{"c":{"d":[1,[2,[3,{}]]]}}}}',
    '{"edits":[{"old":"x","new":"y"},{"new":"w","old":"z"}]}',
    '{"big":1e21,"unsafe":9007199254740993,"tiny":5e-324}',
    '{"negative":-0,"sum":0.30000000000000004,"exp":1E+2}',
    '{}',
    '{"empty":"","nothing":null,"off":false,"list":[]}',
    '{"quoted":"a \\"b\\" \\\\ c","lines":"1\\n2\\r\\t\\u0000"}',
    `{"content":"${'x'.repeat(40_000)}"}`,
    '{"lone":"\\ud800","10":1,"2":2,"__proto__":{"a":1}}',
  ];

  /** The same value with every object's keys in reverse order. */
  function reordered(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(reordered);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([key, child]) => [key, reordered(child)]),
    );
  }

  it.each(INPUTS.map((input, at) => [at + 1, input] as const))(
    'input %i hashes the same from the hook payload and from the transcript',
    (_at, input) => {
      const stdin = JSON.parse(`{"tool_name":"Bash","tool_input":${input}}`) as Record<string, unknown>;
      const fromHook = canonicalJsonHash(stdin['tool_input']);
      const block = { type: 'tool_use', id: TOOL, name: 'Bash', input: reordered(stdin['tool_input']) };
      const events = transcript(
        sec(1),
        'assistant',
        JSON.stringify({ message: { role: 'assistant', id: 'msg_1', content: [block] } }),
      );
      const call = events.map((e) => e.event).find((e) => e.k === 'tool.start');
      expect(fromHook).toMatch(/^[0-9a-f]{32}$/);
      expect(call?.k === 'tool.start' ? call.inputHash : undefined).toBe(fromHook);
    },
  );

  it('the fixture hook hash is the one the builders share', () => {
    expect(asked.map((e) => e.event).find((e) => e.k === 'permission.request')).toMatchObject({ inputHash: HASH });
  });
});

// ---- H-3 --------------------------------------------------------------------------------------------------------------

describe('TC-STALE-03 Escape with a permission dialog open', () => {
  it('ends the turn as interrupted and never asks again, without a Stop', () => {
    const events = [
      ...prompt(0),
      ...preTool(sec(1)),
      ...permission(sec(2)),
      ...notification(sec(8), 'permission_prompt'),
      ...interrupted(sec(12)),
    ];
    for (const at of [sec(13), min(10), min(45)]) {
      const view = viewAt(events, at);
      expect(view).toMatchObject({ state: 'turn_ended', ruleId: 'S-8e', turnOutcome: 'interrupted' });
      expect(attention(view)).toMatchObject({ posture: 'ready', reason: 'interrupted' });
    }
  });
});

// ---- H-4 --------------------------------------------------------------------------------------------------------------

describe('TC-STALE-04 a background shell with an idle registry', () => {
  // The deterministic part. Whether Claude Code counts a background dev server in `background_task_count` is not verified
  // (spike D): as long as a count above 0 means pending work, S-8a stands until the session was quiet for staleAfter.
  const turn = (count: number): Tagged[] => [...prompt(0), ...stop(sec(10), count)];

  it('a count of 0 is ready at once', () => {
    expect(viewAt([...turn(0), ...registry('idle', sec(12))], sec(13))).toMatchObject({ ruleId: 'S-8b' });
  });

  it('a counted task is waiting_agent, then ready after staleAfter', () => {
    expect(viewAt([...turn(1), ...registry('idle', sec(12))], sec(13))).toMatchObject({
      state: 'waiting_agent',
      ruleId: 'S-8a',
    });
    const later = sec(10) + sec(CFG.staleAfterSeconds);
    const view = viewAt([...turn(1), ...registry('idle', later)], later + 1);
    expect(view).toMatchObject({ state: 'waiting_input', ruleId: 'S-8b' });
  });
});

// ---- H-5 --------------------------------------------------------------------------------------------------------------

describe('TC-STALE-05 a session resumed after SessionEnd', () => {
  const yesterday = [...prompt(0), ...stop(sec(10)), ...end(sec(20))];

  it('is ready again, not completed, and the resume is no `done`', () => {
    const before = viewAt(yesterday, DAY);
    expect(before).toMatchObject({ state: 'completed', ruleId: 'S-3b' });
    const events = [...yesterday, ...start(DAY + sec(1), 'resume'), ...registry('idle', DAY + sec(2))];
    const view = viewAt(events, DAY + sec(3));
    expect(view).toMatchObject({ state: 'waiting_input', ruleId: 'S-8b', presence: 'open' });
    expect(attention(view).posture).toBe('ready');
    expect(attentionEventOf(attention(before), attention(view), { baseline: false })).toBeNull();
  });

  it('is not completed when the registry says nothing', () => {
    const view = viewAt([...yesterday, ...start(DAY, 'resume')], DAY + min(1));
    expect(view).toMatchObject({ state: 'turn_ended', ruleId: 'S-8e' });
  });

  it('forgets the dialog, the tool and the background task of the closed process', () => {
    const open = [
      ...prompt(0),
      ...preTool(sec(1)),
      ...permission(sec(2)),
      ...notification(sec(8), 'permission_prompt'),
      ...end(sec(20)),
      ...start(DAY, 'resume'),
      ...registry('idle', DAY + sec(1)),
    ];
    // closed during its first turn: nothing of that turn is left, so it waits for a prompt like a new session
    const view = viewAt(open, DAY + sec(2));
    expect(view).toMatchObject({ state: 'waiting_input', ruleId: 'S-8f', waitReason: 'user' });
    expect(attention(view).posture).toBe('ready');
    const silent = viewAt(open.slice(0, -1), DAY + min(20));
    expect(silent).toMatchObject({ state: 'waiting_input', ruleId: 'S-8f' });
    expect(attention(silent).posture).toBe('ready');
    const background = [...prompt(0), ...stop(sec(10), 1), ...end(sec(20)), ...start(DAY, 'resume')];
    expect(viewAt([...background, ...registry('idle', DAY + sec(1))], DAY + sec(2)).ruleId).toBe('S-8b');
  });

  const agentTop = { agent_id: FIXTURE_AGENT_ID, agent_type: 'general-purpose' };
  const subagent = (dt: number): Tagged[] => hook('SubagentStart', dt, {}, agentTop);
  const workflow = (dt: number): Tagged[] =>
    hook('PostToolUse', dt, { tool_name: 'Workflow', run_id: 'wf_fixture-001' });

  it.each([
    ['subagent', subagent],
    ['workflow run', workflow],
  ])('a %s of the closed process is not waited for, so its silence is no `done` later', (_kind, child) => {
    const closed = [...prompt(0), ...child(sec(5)), ...stop(sec(10), 1), ...end(sec(20))];
    expect(viewAt(closed.slice(0, -1), sec(15))).toMatchObject({ state: 'waiting_agent', ruleId: 'S-8a' });
    const resumed = [...closed, ...start(sec(120), 'resume')];
    for (const at of [sec(122), min(20), min(45)]) {
      const view = viewAt([...resumed, ...registry('idle', at - sec(1))], at);
      expect(view).toMatchObject({ state: 'waiting_input', ruleId: 'S-8b' });
      expect(attention(view).posture).toBe('ready');
    }
  });

  it.each([
    ['subagent', subagent],
    ['workflow run', workflow],
  ])('a %s the resumed process starts is waited for', (_kind, child) => {
    const events = [...yesterday, ...start(DAY, 'resume'), ...prompt(DAY + sec(1)), ...child(DAY + sec(2))];
    const view = viewAt([...events, ...stop(DAY + sec(3))], DAY + sec(4));
    expect(view).toMatchObject({ state: 'waiting_agent', ruleId: 'S-8a' });
  });

  it('a new turn of the resumed process counts as usual', () => {
    const events = [...yesterday, ...start(DAY, 'resume'), ...prompt(DAY + sec(5)), ...permission(DAY + sec(6))];
    expect(viewAt(events, DAY + sec(7)).ruleId).toBe('S-6a');
  });

  it('only a resume beyond the tolerance reopens, and a later end closes again', () => {
    expect(viewAt([...yesterday, ...start(sec(20) + CFG.reopenToleranceMs, 'resume')], DAY).ruleId).toBe('S-3b');
    for (const source of ['startup', 'compact']) {
      expect(viewAt([...yesterday, ...start(DAY, source)], DAY + sec(1)).ruleId).toBe('S-3b');
    }
    const closed = [...yesterday, ...start(DAY, 'resume'), ...end(DAY + min(5))];
    expect(viewAt(closed, DAY + min(6))).toMatchObject({ state: 'completed', ruleId: 'S-3b' });
  });
});
