// TC-CTL-90..94: the HTTP side of `term` (ADR 0119). The credential is the script grant in `CAW_GRANT` and nothing else; the
// bearer never leaves the client in an output or an error; a refusal of the server becomes its CLI code; a request that may
// have typed something and got no answer is `stalled`, never "failed".
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';

import { CLI_NAME, McsError, type CliErrorCode } from '@mcs/shared';
import { allocatePort } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import {
  GRANT_VARIABLE,
  createControlClient,
  grantOfEnv,
  requireGrant,
  type ControlHttpAttempt,
  type ControlHttpCall,
  type ControlTransport,
} from './client.ts';

const BEARER = `cawg_${'A1b2_-'.repeat(7)}Z`;
const BASE = 'http://127.0.0.1:18123';
const TOKEN = 'pt_1_0123456789ab';
const AT = '2026-12-25T10:00:00.000Z';
const STATE = {
  readiness: 'ready',
  reason: null,
  lifecycle: 'turn_ended',
  rule: 'S-8b',
  basis: null,
  confidence: null,
};

function thrown(run: () => unknown): McsError {
  try {
    run();
  } catch (error) {
    if (error instanceof McsError) return error;
    throw error;
  }
  throw new Error('nothing was thrown');
}

async function rejected(promise: Promise<unknown>): Promise<McsError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof McsError) return error;
    throw error;
  }
  throw new Error('nothing was rejected');
}

function scripted(answer: ControlHttpAttempt | ((call: ControlHttpCall) => ControlHttpAttempt)) {
  const calls: ControlHttpCall[] = [];
  const transport: ControlTransport = (call) => {
    calls.push(call);
    return Promise.resolve(typeof answer === 'function' ? answer(call) : answer);
  };
  return { calls, client: createControlClient({ baseUrl: BASE, bearer: BEARER, transport }) };
}

const ok = (body: unknown): ControlHttpAttempt => ({ ok: true, status: 200, body: JSON.stringify(body) });
const refusal = (status: number, code: string, message: string, details?: unknown): ControlHttpAttempt => ({
  ok: true,
  status,
  body: JSON.stringify({
    error: { code, message, requestId: 'r-000000000000', ...(details === undefined ? {} : { details }) },
  }),
});

describe('TC-CTL-90 the credential of `term` is CAW_GRANT and nothing else', () => {
  it('reads the bearer of a script grant', () => {
    expect(GRANT_VARIABLE).toBe('CAW_GRANT');
    expect(grantOfEnv({ CAW_GRANT: BEARER })).toBe(BEARER);
    expect(requireGrant({ CAW_GRANT: BEARER })).toBe(BEARER);
  });

  it('has no grant when the variable is unset or empty, and does not look at the marker of a terminal', () => {
    for (const env of [{}, { CAW_GRANT: '' }, { CAW_TERMINAL: 'api-1', CAW_ENV: '1' }]) {
      expect(grantOfEnv(env)).toBeNull();
      const error = thrown(() => requireGrant(env));
      expect(error.code).toBe('USAGE');
      expect(error.message).toContain('CAW_GRANT');
      expect(`${error.message} ${error.hint ?? ''}`).toContain(CLI_NAME);
    }
  });

  it('refuses a value that is not a bearer, without repeating it', () => {
    for (const value of ['cawg_short', `${BEARER}x`, ` ${BEARER}`, 'f'.repeat(64), `cawg_${'!'.repeat(43)}`]) {
      const error = thrown(() => grantOfEnv({ CAW_GRANT: value }));
      expect(error.code).toBe('USAGE');
      expect(JSON.stringify([error.message, error.hint, error.details])).not.toContain(value);
    }
  });
});

describe('TC-CTL-91 the request on the wire', () => {
  const servers: Server[] = [];
  afterEach(async () => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  async function listen(body: unknown) {
    const seen: { method: string; url: string; headers: IncomingHttpHeaders; body: string }[] = [];
    const server = createServer((req, res) => {
      let text = '';
      req.setEncoding('utf8');
      req.on('data', (chunk: string) => (text += chunk));
      req.on('end', () => {
        seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: text });
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(body));
      });
    });
    servers.push(server);
    const port = await allocatePort();
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    return { seen, port, client: createControlClient({ baseUrl: `http://127.0.0.1:${String(port)}`, bearer: BEARER }) };
  }

  it('sends the bearer and the write headers to the loopback address, and never an Origin or a cookie', async () => {
    const { seen, port, client } = await listen({ token: TOKEN, submittedAt: AT, state: STATE, duplicate: false });
    await expect(client.prompt('api-1', { text: 'FIXTURE task', key: 'k1' })).resolves.toMatchObject({ token: TOKEN });
    expect(seen).toHaveLength(1);
    const [call] = seen;
    expect(call?.method).toBe('POST');
    expect(call?.url).toBe('/api/v3/control/sessions/api-1/prompt');
    expect(call?.headers).toMatchObject({
      authorization: `Bearer ${BEARER}`,
      host: `127.0.0.1:${String(port)}`,
      'content-type': 'application/json',
      'x-mcs-request': '1',
      connection: 'close',
    });
    expect(call?.headers.origin).toBeUndefined();
    expect(call?.headers.cookie).toBeUndefined();
    expect(call?.headers['sec-fetch-site']).toBeUndefined();
    expect(JSON.parse(call?.body ?? '')).toEqual({ text: 'FIXTURE task', key: 'k1' });
  });

  it('refuses a base address that is not 127.0.0.1 before anything is sent', () => {
    for (const baseUrl of ['http://localhost:18123', 'http://10.0.0.1:18123', 'https://127.0.0.1:18123']) {
      expect(() => createControlClient({ baseUrl, bearer: BEARER })).toThrow(McsError);
    }
  });

  it('builds the query of a wait and of a result', async () => {
    const wait = scripted(ok({ outcome: 'timeout', state: STATE, turn: null, evidence: [], elapsedMs: 1000 }));
    await wait.client.wait('api-1', { after: TOKEN, until: ['ready', 'ended'], timeoutMs: 5000 });
    expect(wait.calls[0]?.path).toBe(
      `/api/v3/control/sessions/api-1/wait?after=${TOKEN}&until=ready%2Cended&timeoutMs=5000`,
    );
    expect(wait.calls[0]?.method).toBe('GET');
    expect(wait.calls[0]?.body).toBeNull();
    // the request outlives the wait of the server
    expect(wait.calls[0]?.timeoutMs).toBeGreaterThan(5000);
    const result = scripted(refusal(409, 'not_observable', 'x'));
    await rejected(result.client.result('api-1', 'last'));
    expect(result.calls[0]?.path).toBe('/api/v3/control/sessions/api-1/result?turn=last');
  });
});

describe('TC-CTL-92 the bearer is never part of what comes back', () => {
  it('is replaced in an answer and in the sentence of a refusal that echo it', async () => {
    const echo = scripted(ok({ name: 'api-1', expiresAt: AT }));
    await echo.client.note('api-1', { text: 'x' });
    const result = scripted(
      ok({
        trust: 'untrusted-transcript-text',
        turn: null,
        text: `FIXTURE ${BEARER} end`,
        truncated: false,
        complete: true,
        toolCalls: 0,
        errors: 0,
        tokens: { delta: null, lowerBound: false },
        matched: null,
        startedAt: null,
        endedAt: null,
      }),
    );
    const answer = await result.client.result('api-1', 'last');
    expect(JSON.stringify(answer)).not.toContain(BEARER);
    expect(answer.text).toBe('FIXTURE [redacted] end');
    const refused = scripted(refusal(403, 'grant_scope', `no ${BEARER}`));
    const error = await rejected(refused.client.sessions());
    expect(JSON.stringify([error.message, error.hint, error.details, error.stack])).not.toContain(BEARER);
  });

  it('is not in the error of an answer that cannot be read or of a transport that failed', async () => {
    for (const attempt of [
      { ok: true, status: 200, body: 'not json' },
      { ok: true, status: 200, body: '{}' },
      { ok: true, status: 500, body: '<html>' },
      { ok: false, reason: 'error' },
    ] as const) {
      const error = await rejected(scripted(attempt).client.sessions());
      expect(error.code).toBe('API_ERROR');
      expect(JSON.stringify([error.message, error.hint, error.details, error.stack])).not.toContain(BEARER);
    }
  });
});

describe('TC-CTL-93 a refusal of the server is the CLI code of its API code', () => {
  const rows: readonly (readonly [number, string, CliErrorCode])[] = [
    [409, 'session_blocked', 'CTL_BLOCKED'],
    [409, 'session_replaced', 'CTL_REPLACED'],
    [409, 'not_observable', 'CTL_NOT_OBSERVABLE'],
    [503, 'prompt_unverified', 'CTL_NOT_OBSERVABLE'],
    [409, 'session_busy', 'CTL_BUSY'],
    [409, 'human_active', 'CTL_BUSY'],
    [403, 'control_disabled', 'CTL_DENIED'],
    [401, 'grant_required', 'CTL_DENIED'],
    [409, 'taken_over', 'CTL_DENIED'],
    [429, 'control_budget', 'CTL_SCOPE'],
    [403, 'grant_scope', 'CTL_SCOPE'],
    [404, 'terminal_not_found', 'CTL_SCOPE'],
    [400, 'prompt_invalid', 'CTL_REJECTED'],
    [409, 'spawn_launch_unsafe', 'CTL_REJECTED'],
    [400, 'folder_invalid', 'CTL_REJECTED'],
    [400, 'validation_failed', 'CTL_REJECTED'],
    [504, 'prompt_stalled', 'CTL_STALLED'],
    [504, 'interrupt_stalled', 'CTL_STALLED'],
    [429, 'terminal_limit', 'API_ERROR'],
    [500, 'internal_error', 'API_ERROR'],
  ];

  it.each(rows)('%i %s is %s', async (status, apiCode, cliCode) => {
    const error = await rejected(
      scripted(refusal(status, apiCode, 'A fixed sentence.', [{ path: 'text', issue: 'leading_mode' }])).client.prompt(
        'api-1',
        { text: 'x' },
      ),
    );
    expect(error.code).toBe(cliCode);
    expect(error.message).toBe('A fixed sentence. (text: leading_mode)');
    expect(error.details).toMatchObject({ reason: apiCode, status });
    for (const hint of [error.hint ?? '']) expect(hint).not.toMatch(/\bmcs term\b.*\bundefined\b/);
  });
});

describe('TC-CTL-94 a transport that fails', () => {
  it('is "not running" when nothing listens: nothing was sent', async () => {
    const down = scripted({ ok: false, reason: 'refused' });
    for (const call of [
      down.client.sessions(),
      down.client.prompt('api-1', { text: 'x' }),
      down.client.startSession({ prompt: 'x' }),
    ]) {
      const error = await rejected(call);
      expect(error.code).toBe('INSTANCE_NOT_RUNNING');
      expect(error.hint).toContain(`${CLI_NAME} start`);
    }
  });

  it('is "stalled" for a request that may have typed something, and an ordinary failure for any other', async () => {
    for (const attempt of [
      { ok: false, reason: 'timeout' },
      { ok: false, reason: 'error' },
      { ok: true, status: 200, body: 'cut off' },
    ] as const) {
      const lost = scripted(attempt);
      await expect(lost.client.prompt('api-1', { text: 'x' })).rejects.toMatchObject({ code: 'CTL_STALLED' });
      await expect(lost.client.startSession({ prompt: 'x' })).rejects.toMatchObject({ code: 'CTL_STALLED' });
      await expect(lost.client.startSession({})).rejects.toMatchObject({ code: 'API_ERROR' });
      await expect(lost.client.kill('api-1')).rejects.toMatchObject({ code: 'API_ERROR' });
    }
  });
});

describe('TC-CTL-93 a refused launch says what to change', () => {
  const MESSAGE = 'New sessions would start without permission prompts, or with hooks off.';
  const refused = async (details: unknown): Promise<McsError> => {
    const { client } = scripted(refusal(409, 'spawn_launch_unsafe', MESSAGE, details));
    return rejected(client.startSession({}));
  };

  it.each([
    ['settings.user', 'permissive_mode', 'sets `manual` or `plan`'],
    ['settings.project', 'permissive_mode', 'the shared and the local settings file'],
    ['settings.local', 'unreadable', 'in .claude of the folder of the session'],
    ['settings.local', 'invalid', 'repairs'],
    ['terminal.args', 'permissive_flag', 'terminal.args'],
    ['settings', 'no_mode', 'user settings'],
    ['settings.project', 'hooks_disabled', 'removes disableAllHooks from the named settings file'],
    ['terminal.args', 'bare_flag', 'takes --bare and --safe-mode out of terminal.args'],
    ['terminal.args', 'safe_mode_flag', 'takes --bare and --safe-mode out of terminal.args'],
  ])('names %s (%s) and hints at what a person does', async (path, issue, hinted) => {
    const error = await refused([{ path, issue }]);
    expect(error.message).toBe(`${MESSAGE} (${path}: ${issue})`);
    expect(error.hint).toContain(hinted);
    expect(error.hint).toContain('new grant');
  });

  it('keeps a hint of another refusal apart from the words of a launch', async () => {
    const { client } = scripted(refusal(400, 'validation_failed', 'bad', [{ path: 'text', issue: 'invalid' }]));
    const error = await rejected(client.startSession({}));
    expect(error.hint).toBeUndefined();
  });
});
