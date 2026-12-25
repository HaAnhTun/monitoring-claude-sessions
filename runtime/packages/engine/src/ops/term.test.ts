// TC-CTL-95..97: the operations of `term status`, `ls`, `audit` and `pause` (ADR 0119) with a scripted app: the probe, the
// control channel and the HTTP transport. `status` and `pause` work over the channel with no grant; `audit` reads the file
// with no app at all; a command of a grant checks the grant before it looks for the app.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { systemClock, type ControlAuditLine } from '@mcs/shared';
import type { ControlRequest } from '@mcs/shared/protocol';
import { useTempDirs } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import type { ControlHttpCall, ControlHttpAttempt } from '../terminal-control/client.ts';
import { userInstanceDirOf, userOpContext } from '../user-instance/paths.ts';
import type { ControlAttempt, ProbeResult } from './probe.ts';
import { audit, list, pause, status, type TermDeps } from './term.ts';
import type { OpContext } from './workspace.ts';

const makeTemp = useTempDirs();
const BEARER = `cawg_${'b'.repeat(43)}`;
const TOKEN = 'c'.repeat(64);
const INSTANCE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const AT = '2026-12-25T10:00:00.000Z';

function context(env: Record<string, string> = {}): OpContext {
  const home = makeTemp('term-ops').path;
  return userOpContext({
    skillDir: path.join(home, 'skill'),
    runtimeDir: path.join(home, 'runtime'),
    launcherPath: 'launcher',
    env: { MCS_HOME: home, ...env },
    clock: systemClock,
    log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined } as never,
  });
}

function probed(state: ProbeResult['state'], answers = true): ProbeResult {
  return {
    state,
    engine: 'node',
    pid: 1,
    url: 'http://127.0.0.1:18111',
    port: 18111,
    identity: answers ? ({ op: 'identify', instanceId: INSTANCE, phase: 'ready' } as never) : null,
    stateFile: null,
    stateFileBytes: null,
    reason: state,
  };
}

const WHOAMI = {
  mode: 'on',
  grant: {
    id: 'g_0123456789ab',
    label: 'script',
    kind: 'script',
    subject: null,
    verbs: ['observe'],
    budgets: { maxChildren: 3, maxLive: 3, maxPrompts: 50, promptsPerMinute: 6 },
    used: { children: 0, live: 0, prompts: 0, uses: 1 },
    expiresAt: AT,
    idleExpiresAt: null,
  },
  launchUnprompted: false,
  promptsEnabled: true,
};

interface Script {
  readonly state?: ProbeResult['state'];
  readonly answers?: boolean;
  readonly channel?: (request: ControlRequest) => ControlAttempt;
  readonly http?: (call: ControlHttpCall) => ControlHttpAttempt;
  readonly token?: string | null;
}

function scripted(script: Script = {}) {
  const channel: ControlRequest[] = [];
  const http: ControlHttpCall[] = [];
  let probes = 0;
  const deps: TermDeps = {
    probe: () => {
      probes += 1;
      return Promise.resolve(probed(script.state ?? 'running', script.answers ?? true));
    },
    token: () => Promise.resolve(script.token === undefined ? TOKEN : script.token),
    control: (_address, message) => {
      channel.push(message);
      return Promise.resolve(
        script.channel?.(message) ?? {
          kind: 'reply',
          response: { v: 1, ok: true, op: 'control-status', mode: 'on', grants: 2 },
        },
      );
    },
    transport: (call) => {
      http.push(call);
      return Promise.resolve(script.http?.(call) ?? { ok: true, status: 200, body: JSON.stringify(WHOAMI) });
    },
  };
  return { deps, channel, http, probes: () => probes };
}

const off: ControlAttempt = {
  kind: 'reply',
  response: { v: 1, ok: true, op: 'control-status', mode: 'off', grants: 0 },
};

describe('TC-CTL-95 term status', () => {
  it('reads the switch over the control channel with the control token and, with a grant, what the grant may do', async () => {
    const app = scripted();
    const answer = await status(context({ CAW_GRANT: BEARER }), app.deps);
    expect(app.channel).toEqual([{ v: 1, op: 'control-status', instanceId: INSTANCE, token: TOKEN }]);
    expect(answer).toEqual({ data: { mode: 'on', grants: 2, whoami: WHOAMI }, warnings: [] });
  });

  it('answers without a grant, and asks nothing of the API while control is off', async () => {
    const without = scripted();
    expect((await status(context(), without.deps)).data.whoami).toBeNull();
    expect(without.http).toEqual([]);
    const closed = scripted({ channel: () => off });
    const answer = await status(context({ CAW_GRANT: BEARER }), closed.deps);
    expect(answer.data).toEqual({ mode: 'off', grants: 0, whoami: null });
    expect(closed.http).toEqual([]);
  });

  it('says that the grant of the shell is refused, and still answers the switch', async () => {
    const app = scripted({
      http: () => ({
        ok: true,
        status: 401,
        body: JSON.stringify({
          error: { code: 'grant_required', message: 'A valid control grant is required.', requestId: 'r-000000000000' },
        }),
      }),
    });
    const answer = await status(context({ CAW_GRANT: BEARER }), app.deps);
    expect(answer.data).toEqual({ mode: 'on', grants: 2, whoami: null });
    expect(answer.warnings).toHaveLength(1);
    expect(answer.warnings.join(' ')).not.toContain(BEARER);
  });

  it('is "not running" without an app, and a usage error for a value that is no bearer, before the app is looked for', async () => {
    const stopped = scripted({ state: 'stopped', answers: false });
    await expect(status(context(), stopped.deps)).rejects.toMatchObject({ code: 'INSTANCE_NOT_RUNNING' });
    expect(stopped.channel).toEqual([]);
    const bad = scripted();
    await expect(status(context({ CAW_GRANT: 'nonsense' }), bad.deps)).rejects.toMatchObject({ code: 'USAGE' });
    expect(bad.probes()).toBe(0);
  });
});

describe('TC-CTL-96 term ls, pause', () => {
  it('lists with the grant over the API of the running app', async () => {
    const app = scripted({ http: () => ({ ok: true, status: 200, body: '{"sessions":[]}' }) });
    expect(await list(context({ CAW_GRANT: BEARER }), app.deps)).toEqual({ sessions: [] });
    expect(app.http[0]).toMatchObject({ port: 18111, path: '/api/v3/control/sessions' });
  });

  it('needs a grant, and checks it before it looks for the app', async () => {
    const app = scripted();
    await expect(list(context({ CAW_TERMINAL: 'api-1' }), app.deps)).rejects.toMatchObject({ code: 'USAGE' });
    expect(app.probes()).toBe(0);
    expect(app.http).toEqual([]);
  });

  it('sends nothing to an app that is not running', async () => {
    for (const state of ['stopped', 'starting', 'unhealthy', 'stale'] as const) {
      const app = scripted({ state });
      await expect(list(context({ CAW_GRANT: BEARER }), app.deps)).rejects.toMatchObject({
        code: 'INSTANCE_NOT_RUNNING',
      });
      expect(app.http).toEqual([]);
    }
  });

  it('pauses over the control channel with no grant, also when the HTTP side of the app hangs', async () => {
    const app = scripted({
      state: 'unhealthy',
      channel: () => ({ kind: 'reply', response: { v: 1, ok: true, op: 'control-pause', mode: 'paused' } }),
    });
    expect(await pause(context(), app.deps)).toEqual({ mode: 'paused' });
    expect(app.channel).toEqual([{ v: 1, op: 'control-pause', instanceId: INSTANCE, token: TOKEN }]);
    expect(app.http).toEqual([]);
  });

  it('fails when the channel refuses, is gone or there is no control token', async () => {
    const refused = scripted({ channel: () => ({ kind: 'refusal', error: 'FORBIDDEN' }) });
    await expect(pause(context(), refused.deps)).rejects.toMatchObject({ code: 'API_ERROR' });
    const gone = scripted({ channel: () => ({ kind: 'absent' }) });
    await expect(pause(context(), gone.deps)).rejects.toMatchObject({ code: 'INSTANCE_NOT_RUNNING' });
    const tokenless = scripted({ token: null });
    await expect(pause(context(), tokenless.deps)).rejects.toMatchObject({ code: 'INSTANCE_NOT_RUNNING' });
    expect(tokenless.channel).toEqual([]);
  });
});

describe('TC-CTL-97 term audit reads the file', () => {
  const line = (seq: number): ControlAuditLine => ({
    v: 1,
    seq,
    t: AT,
    grant: 'g_0123456789ab',
    label: 'script',
    subject: null,
    verb: 'prompt',
    session: 'api-1',
    outcome: 'ok',
    bytes: 12,
    fp: '0123456789ab',
    count: 1,
    prev: null,
  });

  it('answers the newest lines with no app and no grant', async () => {
    const ctx = context();
    const folder = path.join(userInstanceDirOf(ctx.env), 'audit');
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      path.join(folder, 'control.jsonl'),
      `${[1, 2, 3].map((seq) => JSON.stringify(line(seq))).join('\n')}\n`,
    );
    const app = scripted({ state: 'stopped' });
    // these lines name no line before them: the chain of the whole log, not only of the lines asked for, says so
    expect(await audit(ctx, { last: 2 })).toEqual({
      lines: [line(2), line(3)],
      total: 3,
      chain: { checked: 3, broken: 2, first: { file: 'control.jsonl', line: 2 } },
    });
    expect(app.probes()).toBe(0);
  });

  it('is empty when the app never wrote one', async () => {
    expect(await audit(context(), { last: 50 })).toEqual({
      lines: [],
      total: 0,
      chain: { checked: 0, broken: 0, first: null },
    });
  });
});
