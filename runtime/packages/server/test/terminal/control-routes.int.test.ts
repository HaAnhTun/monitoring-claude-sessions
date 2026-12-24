// The 17 control routes over real HTTP and the real control plane (CAW-100, design 4.4 and 6.4; `helpers/control-stack.ts`):
// a person turns control on and creates a grant, a program works with it, a person takes back, pauses and revokes. What matters
// most is what is NOT typed: the leading characters that start a mode of the input box (spike B: `!` runs a shell command
// without asking), and anything while the registry does not say `idle`. The real wiring of a booted user instance is in
// `test/boot.int.test.ts`.
import { request } from 'node:http';

import { ErrorEnvelopeSchema, routes, type ErrorCode, type RouteId } from '@mcs/shared';
import { CANARY, httpRequest, waitFor } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import {
  ALL_VERBS,
  closeControlStacks,
  startControlStack,
  type ControlReply,
  type ControlStack,
} from './helpers/control-stack.ts';

afterEach(closeControlStacks);

const ESC = '\u001b';
const PASTED = (text: string): string => `${ESC}[200~${text}${ESC}[201~`;
const WAIT_MS = 20_000;
/** A control token of the shape boot writes; invented. */
const CONTROL_TOKEN = 'c0ffee'.repeat(10) + 'abcd';
const PROMPT = `FIXTURE ${CANARY.prompt}`;

function okOf<Id extends RouteId>(id: Id, reply: ControlReply) {
  expect(reply.status, `${id}: ${reply.body}`).toBe(200);
  const schema = routes[id].response;
  if (schema === null) throw new Error(`${id} has no response schema`);
  return schema.parse(reply.json) as ReturnType<NonNullable<(typeof routes)[Id]['response']>['parse']>;
}

function refused(reply: ControlReply, code: ErrorCode, label: string = code) {
  const { error } = ErrorEnvelopeSchema.parse(reply.json);
  expect(error.code, `${label}: ${reply.body}`).toBe(code);
  return error;
}

/** A grant and one session that it started, at its prompt, with nothing typed into it. */
async function withChild(s: ControlStack): Promise<{ bearer: string; name: string }> {
  const bearer = await s.grant();
  const { name } = okOf('controlSpawn', await s.agent(bearer, 'controlSpawn'));
  return { bearer, name };
}

describe('TC-CTL-83 a program works with a grant that a person made', () => {
  it('starts a session with a prompt, waits for the turn, reads the answer, prompts again, interrupts, notes and ends it', async () => {
    const s = await startControlStack();
    expect(okOf('controlState', await s.human('controlState')).mode).toBe('off');
    const bearer = await s.grant();

    const me = okOf('controlWhoami', await s.agent(bearer, 'controlWhoami'));
    expect(me).toMatchObject({ mode: 'on', grant: { label: 'script', verbs: ALL_VERBS }, promptsEnabled: true });
    expect(okOf('controlSessions', await s.agent(bearer, 'controlSessions')).sessions).toEqual([]);

    const spawned = okOf('controlSpawn', await s.agent(bearer, 'controlSpawn', { body: { prompt: PROMPT } }));
    expect(spawned).toMatchObject({ folder: 'app', startedReady: true });
    const { name } = spawned;
    const token = spawned.prompt?.token ?? '';
    expect(s.written(name)).toBe(`${PASTED(PROMPT)}\r`);

    const early = okOf(
      'controlWait',
      await s.agent(bearer, 'controlWait', { target: name, query: `?after=${token}&timeoutMs=1000` }),
    );
    expect(early).toMatchObject({ outcome: 'timeout', turn: token });
    const waiting = s.agent(bearer, 'controlWait', {
      target: name,
      query: `?after=${token}&timeoutMs=${String(WAIT_MS)}`,
    });
    s.finishTurn(name, 'FIXTURE answer');
    expect(okOf('controlWait', await waiting)).toMatchObject({ outcome: 'ready', turn: token });

    expect(okOf('controlResult', await s.agent(bearer, 'controlResult', { target: name }))).toMatchObject({
      trust: 'untrusted-transcript-text',
      turn: token,
      text: 'FIXTURE answer',
      matched: 'fingerprint',
      complete: true,
    });

    const next = { body: { text: 'FIXTURE second', key: 'k-1' }, target: name };
    const first = okOf('controlPrompt', await s.agent(bearer, 'controlPrompt', next));
    const repeated = okOf('controlPrompt', await s.agent(bearer, 'controlPrompt', next));
    expect(repeated).toMatchObject({ token: first.token, duplicate: true });
    expect(s.written(name).split('FIXTURE second')).toHaveLength(2);

    s.terminals.links.set(name, { registryStatus: 'busy' });
    expect(okOf('controlInterrupt', await s.agent(bearer, 'controlInterrupt', { target: name }))).toEqual({
      name,
      sent: true,
      reason: 'sent',
    });
    expect(s.written(name).endsWith(`\r${ESC}`)).toBe(true);

    okOf('controlNote', await s.agent(bearer, 'controlNote', { target: name, body: { text: 'FIXTURE note' } }));
    expect(okOf('controlSessions', await s.agent(bearer, 'controlSessions')).sessions).toMatchObject([
      { name, role: 'child', folder: 'app', note: 'FIXTURE note', lastPrompt: { token: first.token } },
    ]);
    expect(okOf('controlState', await s.human('controlState'))).toMatchObject({
      controlled: [{ name, role: 'child' }],
      notes: [{ name, text: 'FIXTURE note' }],
    });

    expect(okOf('controlKill', await s.agent(bearer, 'controlKill', { target: name }))).toEqual({ name });
    await waitFor(() => s.terminals.get(name) === undefined, { what: 'the session to end' });

    // the audit and the log hold what happened, and no prompt, no answer and no bearer (the read-only verbs are counted into
    // one line per grant and minute, so they are not in the tail yet)
    const audit = okOf('controlAudit', await s.human('controlAudit', { query: '?limit=100' }));
    expect(new Set(audit.lines.map((line) => line.verb))).toEqual(
      new Set(['mode', 'grant_create', 'spawn', 'prompt', 'interrupt', 'note', 'kill']),
    );
    for (const text of [JSON.stringify(audit), s.readLog()]) {
      expect(text).not.toContain(CANARY.prompt);
      expect(text).not.toContain('FIXTURE answer');
      expect(text).not.toContain(bearer);
    }
    expect(s.errorRing()).toBe(0);
  }, 60_000);

  it('loses a session that a person takes back, everything at Pause, and the grant at revoke', async () => {
    const s = await startControlStack();
    const { bearer, name } = await withChild(s);
    expect(okOf('controlTakeOver', await s.human('controlTakeOver', { target: name }))).toEqual({ name, grants: 1 });
    const prompted = await s.agent(bearer, 'controlPrompt', { target: name, body: { text: 'FIXTURE taken' } });
    refused(prompted, 'taken_over');
    expect(s.written(name)).toBe('');

    expect(okOf('controlPause', await s.human('controlPause'))).toMatchObject({ mode: 'paused', grants: [] });
    const paused = await s.agent(bearer, 'controlWhoami');
    expect(paused.status).toBe(403);
    refused(paused, 'control_disabled');
    expect(okOf('controlResume', await s.human('controlResume'))).toMatchObject({ mode: 'on', grants: [] });
    refused(await s.agent(bearer, 'controlWhoami'), 'grant_required', 'a grant of before the pause');

    const second = await s.grant();
    const [grant] = okOf('controlState', await s.human('controlState')).grants;
    const id = grant?.id ?? '';
    expect(okOf('controlRevokeGrant', await s.human('controlRevokeGrant', { target: id }))).toEqual({ id });
    const revoked = await s.agent(second, 'controlWhoami');
    expect(revoked.status).toBe(401);
    expect(revoked.headers['www-authenticate']).toBe('CAW-Grant');
    refused(await s.human('controlRevokeGrant', { target: id }), 'grant_not_found');
    refused(await s.human('controlTakeOver', { target: 'ghost-1' }), 'terminal_not_found');
  });

  it('keeps a session of a person out of reach: it does not exist for the grant', async () => {
    const s = await startControlStack();
    const own = await s.startTerminal();
    const bearer = await s.grant();
    for (const id of ['controlPrompt', 'controlKill', 'controlInterrupt'] as const) {
      const body = id === 'controlPrompt' ? { text: 'FIXTURE' } : {};
      refused(await s.agent(bearer, id, { target: own, body }), 'terminal_not_found', id);
    }
    expect(s.written(own)).toBe('');
    expect(s.terminals.get(own)).toBeDefined();
  });
});

describe('TC-CTL-84 the input box is never put into a mode (spike B: `!` runs a shell command without asking)', () => {
  const STARTS = ['!echo FIXTURE', '/clear', '#FIXTURE', '&FIXTURE', '   !echo FIXTURE', '\u200b!echo FIXTURE'];

  it('refuses every such prompt to a session, and types nothing', async () => {
    const s = await startControlStack();
    const { bearer, name } = await withChild(s);
    for (const text of STARTS) {
      const reply = await s.agent(bearer, 'controlPrompt', { target: name, body: { text } });
      expect(refused(reply, 'prompt_invalid', JSON.stringify(text)).details).toEqual([
        { path: 'text', issue: 'leading_mode' },
      ]);
    }
    expect(s.written(name)).toBe('');
  });

  it('refuses such a first prompt of a new session before the session is started', async () => {
    const s = await startControlStack();
    const bearer = await s.grant();
    for (const prompt of STARTS) {
      refused(await s.agent(bearer, 'controlSpawn', { body: { prompt } }), 'prompt_invalid', JSON.stringify(prompt));
    }
    expect(s.terminals.created).toEqual([]);
  });

  it('refuses a control character that would end the paste', async () => {
    const s = await startControlStack();
    const { bearer, name } = await withChild(s);
    const text = `FIXTURE ${ESC}[201~\r!echo`;
    refused(await s.agent(bearer, 'controlPrompt', { target: name, body: { text } }), 'prompt_invalid');
    expect(s.written(name)).toBe('');
  });
});

describe('TC-CTL-85 nothing is typed unless the registry says idle', () => {
  it.each([
    ['waiting', 'session_blocked'],
    ['busy', 'session_busy'],
    [null, 'not_observable'],
  ] as const)('a registry that reads %s refuses a prompt as %s', async (word, code) => {
    const s = await startControlStack();
    const { bearer, name } = await withChild(s);
    // the link still shows idle: only the read just before the paste sees the word
    s.setWord(name, word);
    refused(await s.agent(bearer, 'controlPrompt', { target: name, body: { text: 'FIXTURE' } }), code);
    expect(s.written(name)).toBe('');
  });

  it('answers session_blocked for a session at a dialog, and sends no ESC into it', async () => {
    const s = await startControlStack();
    const { bearer, name } = await withChild(s);
    s.terminals.links.set(name, { registryStatus: 'waiting', waitingFor: 'permission prompt' });
    refused(await s.agent(bearer, 'controlPrompt', { target: name, body: { text: 'FIXTURE' } }), 'session_blocked');
    refused(await s.agent(bearer, 'controlInterrupt', { target: name }), 'session_blocked');
    expect(s.written(name)).toBe('');
  });
});

describe('TC-CTL-86 the routes of an agent and of a person share no credential', () => {
  it('admits a grant route by its bearer alone: no cookie, no control token, no browser (TC-SEC-71)', async () => {
    const s = await startControlStack();
    const bearer = await s.grant();
    const url = routes.controlWhoami.path;
    const read = (headers: Record<string, string>) => httpRequest(s.port, url, { headers });
    expect((await read({ Authorization: `Bearer ${bearer}` })).status).toBe(200);
    expect((await read({ Cookie: s.cookie })).status).toBe(401);
    expect((await read({ Authorization: `Bearer ${CONTROL_TOKEN}` })).status).toBe(401);
    for (const origin of [`http://127.0.0.1:${String(s.port)}`, 'http://evil.example']) {
      const reply = await read({ Authorization: `Bearer ${bearer}`, Origin: origin });
      expect(reply.status, origin).toBe(403);
    }
    for (const site of ['same-origin', 'same-site', 'cross-site', 'none']) {
      const reply = await read({ Authorization: `Bearer ${bearer}`, 'Sec-Fetch-Site': site });
      expect(reply.status, site).toBe(403);
    }
  });

  it('opens no route of the app with a bearer: not the routes of a person and not a reader route', async () => {
    const s = await startControlStack();
    const bearer = await s.grant();
    const headers = { Authorization: `Bearer ${bearer}` };
    for (const url of [routes.controlState.path, routes.listToolCalls.path, routes.terminalState.path]) {
      const reply = await httpRequest(s.port, url, { headers });
      expect(reply.status, url).toBe(401);
      expect(ErrorEnvelopeSchema.parse(JSON.parse(reply.body)).error.code, url).toBe('access_required');
    }
  });

  it('is off until a person turns it on: every grant route answers control_disabled', async () => {
    const s = await startControlStack();
    const reply = await s.agent(`cawg_${'A'.repeat(43)}`, 'controlWhoami');
    expect(reply.status).toBe(403);
    refused(reply, 'control_disabled');
  });
});

describe('TC-CTL-87 a wait is answered within its time and never holds the server', () => {
  it('answers after timeoutMs although the request limit of the server is shorter', async () => {
    const s = await startControlStack({ requestTimeoutMs: 1000 });
    const { bearer, name } = await withChild(s);
    const waited = okOf(
      'controlWait',
      await s.agent(bearer, 'controlWait', { target: name, query: '?until=ended&timeoutMs=2500' }),
    );
    expect(waited.outcome).toBe('timeout');
    expect(waited.elapsedMs).toBeGreaterThanOrEqual(2400);
  });

  const usesOf = async (s: ControlStack): Promise<number> =>
    okOf('controlState', await s.human('controlState')).grants[0]?.used.uses ?? 0;

  /** The server admitted `count` requests more than `before`; a wait is registered in the turn of the loop that admits it. */
  const admitted = (s: ControlStack, before: number, count: number) =>
    waitFor(async () => (await usesOf(s)) >= before + count, { what: 'the waits to be admitted' });

  it('ends every wait when the control side closes, before the HTTP server does', async () => {
    const s = await startControlStack();
    const { bearer, name } = await withChild(s);
    const before = await usesOf(s);
    const replies = [1, 2].map(() =>
      s.agent(bearer, 'controlWait', { target: name, query: '?until=ended&timeoutMs=60000' }),
    );
    await admitted(s, before, 2);
    await s.control.close();
    for (const reply of await Promise.all(replies)) {
      expect(reply.status).toBe(403);
      refused(reply, 'control_disabled');
    }
    expect(s.errorRing()).toBe(0);
  });

  it('gives back the wait of a client that leaves, and records no failure for it', async () => {
    const s = await startControlStack();
    const { bearer, name } = await withChild(s);
    const before = await usesOf(s);
    const path = `${routes.controlWait.path.replace(':name', name)}?until=ended&timeoutMs=60000`;
    // all the waits that one grant may hold
    const clients = [1, 2, 3, 4].map(() => {
      const client = request({
        host: '127.0.0.1',
        port: s.port,
        path,
        headers: { Authorization: `Bearer ${bearer}` },
        agent: false,
      });
      client.on('error', () => undefined);
      client.end();
      return client;
    });
    await admitted(s, before, 4);
    const short = () => s.agent(bearer, 'controlWait', { target: name, query: '?until=ended&timeoutMs=1000' });
    refused(await short(), 'control_budget');
    for (const client of clients) client.destroy();
    await waitFor(async () => (await short()).status === 200, { what: 'the waits to be given back' });
    expect(s.errorRing()).toBe(0);
  });
});
