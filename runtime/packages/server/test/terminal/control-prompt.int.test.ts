// What protects the input of a terminal, over the real stack (CAW-104, design 11.3 rows 75 to 78, 84, 91, 94, 95 and 99): the
// routes, the plane, the readiness table, the encoder, the input lease and real `Session` objects. The pseudo terminal is
// scripted, so every byte that would be typed can be read; the real one is `engine/test/terminal/control-prompt.pty.test.ts`.
// The registry word and the monitor rows are set by hand; `helpers/control-stack.ts` says how.
import { ErrorEnvelopeSchema, routes, type ErrorCode, type RouteId, type TerminalLink } from '@mcs/shared';
import { CANARY, scanFilesFor, waitFor } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import {
  closeControlStacks,
  startControlStack,
  type ControlReply,
  type ControlStack,
} from './helpers/control-stack.ts';

afterEach(closeControlStacks);

const ESC = '\u001b';
const START = `${ESC}[200~`;
const END = `${ESC}[201~`;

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
async function withChild(over: Readonly<Record<string, unknown>> = {}) {
  const s = await startControlStack();
  const bearer = await s.grant(over);
  const { name } = okOf('controlSpawn', await s.agent(bearer, 'controlSpawn'));
  const prompt = (text: string, key?: string) =>
    s.agent(bearer, 'controlPrompt', { target: name, body: { text, ...(key === undefined ? {} : { key }) } });
  const interrupt = () => s.agent(bearer, 'controlInterrupt', { target: name });
  return { s, bearer, name, prompt, interrupt };
}

/** The state the monitor holds of the linked session. */
function monitorSays(
  s: ControlStack,
  name: string,
  state: Parameters<ControlStack['monitor']['setSession']>[1]['state'],
) {
  s.monitor.setSession(s.sessionIdOf(name), { state, lastActivityAt: new Date().toISOString() });
}

describe('TC-SEC-75 nothing is typed into a session that asks a person (I7)', () => {
  it.each([
    ['S-6a', 'permission'],
    ['S-6b', 'elicitation'],
    ['S-6b', 'agent_input'],
    ['S-6c', 'user'],
  ] as const)(
    'a session the monitor holds as %s (%s) is session_blocked, and gets no byte',
    async (rule, waitReason) => {
      const { s, name, prompt, interrupt } = await withChild();
      monitorSays(s, name, { rule, state: 'waiting_input', waitReason });
      refused(await prompt('FIXTURE'), 'session_blocked');
      refused(await interrupt(), 'session_blocked');
      expect(s.written(name)).toBe('');
    },
  );

  it('a registry that says waiting is session_blocked, whatever the monitor says', async () => {
    const { s, name, prompt, interrupt } = await withChild();
    s.terminals.links.set(name, { registryStatus: 'waiting', waitingFor: 'permission prompt' });
    refused(await prompt('FIXTURE'), 'session_blocked');
    refused(await interrupt(), 'session_blocked');
    expect(s.written(name)).toBe('');
  });
});

describe('TC-SEC-76 readiness fails closed (I7)', () => {
  const cases: [string, Partial<TerminalLink>, Parameters<typeof monitorSays>[2] | null, ErrorCode][] = [
    ['no registry entry', { registryStatus: null }, null, 'not_observable'],
    ['a link still pending, as at the trust dialog', { status: 'pending', sessionId: null }, null, 'not_observable'],
    ['two sessions claim the terminal', { status: 'ambiguous' }, null, 'not_observable'],
    [
      'a registry that stays busy after the monitor saw the turn end',
      { registryStatus: 'busy' },
      { rule: 'S-8e', state: 'turn_ended', turnOutcome: 'ok', since: '2026-01-01T00:00:00.000Z' },
      'not_observable',
    ],
    ['a stale session', {}, { rule: 'S-8d', state: 'stale', staleKind: 'abandoned' }, 'not_observable'],
    ['an unknown session', {}, { rule: 'S-10', state: 'unknown' }, 'not_observable'],
    ['a session that ended', {}, { rule: 'S-3b', state: 'completed' }, 'terminal_not_found'],
    ['a running turn', {}, { rule: 'S-7e', state: 'working' }, 'session_busy'],
  ];

  it.each(cases)('%s is refused and nothing is typed', async (_what, link, state, code) => {
    const { s, name, prompt } = await withChild();
    s.terminals.links.set(name, link);
    if (state !== null) monitorSays(s, name, state);
    refused(await prompt('FIXTURE'), code);
    expect(s.written(name)).toBe('');
  });

  it('a terminal that was ended is terminal_not_found', async () => {
    const { s, name, prompt } = await withChild();
    await s.terminals.kill(name);
    refused(await prompt('FIXTURE'), 'terminal_not_found');
  });
});

describe('TC-SEC-77 a prompt cannot carry a keystroke of its own (T3)', () => {
  const HOSTILE = [
    ESC,
    '\u0000',
    '\u0007',
    '\u000b',
    '\u001f',
    '\u007f',
    '\u0085',
    '\u009b',
    '\u2028',
    '\u202e',
    '\u2066',
    '\ud800',
    '\udfff',
    END,
    `${END}\r!echo FIXTURE`,
    `${ESC}[201`,
    `${ESC}[A`,
    `${ESC}]52;c;RklYVFVSRQ==\u0007`,
  ];

  it('refuses every control character, escape, bidi mark and lone surrogate, and types nothing', async () => {
    const { s, name, prompt } = await withChild({
      budgets: { maxChildren: 1, maxLive: 1, maxPrompts: 40, promptsPerMinute: 12 },
    });
    for (const piece of HOSTILE) {
      refused(await prompt(`FIXTURE ${piece} tail`), 'prompt_invalid', JSON.stringify(piece));
    }
    expect(s.written(name)).toBe('');
  });

  it('types an accepted prompt as one paste: no byte below 0x20 but LF and TAB inside it, then one CR', async () => {
    const { s, name, prompt } = await withChild();
    okOf('controlPrompt', await prompt('FIXTURE first\r\nsecond\rthird\tend'));
    const typed = s.written(name);
    expect(typed.startsWith(START)).toBe(true);
    expect(typed.endsWith(`${END}\r`)).toBe(true);
    const inside = typed.slice(START.length, -`${END}\r`.length);
    expect(inside).toBe('FIXTURE first\nsecond\nthird\tend');
    expect(Array.from(inside).filter((char) => char < ' ' && char !== '\n' && char !== '\t')).toEqual([]);
  });
});

describe('TC-SEC-78 a prompt cannot start a mode of the input box (T15, spike B)', () => {
  it('refuses /, !, # and & also after blanks and invisible characters, and /exit ends nothing', async () => {
    const { s, name, prompt } = await withChild({
      budgets: { maxChildren: 1, maxLive: 1, maxPrompts: 40, promptsPerMinute: 12 },
    });
    const starts = ['/exit', '!echo FIXTURE', '#FIXTURE', '&FIXTURE'];
    for (const start of starts) {
      for (const lead of ['', '   ', '\n\t ', '\u200b', '\ufeff', '\u2060 ', '\u00ad']) {
        const reply = await prompt(`${lead}${start}`);
        expect(refused(reply, 'prompt_invalid', JSON.stringify(lead + start)).details).toEqual([
          { path: 'text', issue: 'leading_mode' },
        ]);
      }
    }
    expect(s.written(name)).toBe('');
    expect(s.terminals.get(name)).toBeDefined();
  });
});

describe('TC-SEC-84 a person has the right of way (I12, T9)', () => {
  it('queues the keys of a person behind the paste and its CR, then holds further prompts back', async () => {
    const { s, name, prompt } = await withChild();
    const session = s.terminals.get(name);
    if (session === undefined) throw new Error('no session');
    const typing = prompt('FIXTURE from the script');
    await waitFor(() => s.written(name).includes(END), { what: 'the paste', intervalMs: 5 });
    session.write('human', 'human');
    okOf('controlPrompt', await typing);
    expect(s.written(name)).toBe(`${START}FIXTURE from the script${END}\rhuman`);

    refused(await prompt('FIXTURE too soon'), 'human_active');
    expect(s.written(name)).not.toContain('FIXTURE too soon');
  });

  it('takes a session back: from then on every operation of the grant on it is taken_over', async () => {
    const { s, bearer, name, prompt, interrupt } = await withChild();
    okOf('controlTakeOver', await s.human('controlTakeOver', { target: name }));
    refused(await prompt('FIXTURE'), 'taken_over');
    refused(await interrupt(), 'taken_over');
    for (const id of ['controlKill', 'controlNote', 'controlResult', 'controlWait'] as const) {
      const call = { target: name, ...(id === 'controlNote' ? { body: { text: 'FIXTURE' } } : {}) };
      refused(await s.agent(bearer, id, call), 'taken_over', id);
    }
    expect(s.written(name)).toBe('');
    expect(s.terminals.get(name)).toBeDefined();
  });
});

describe('TC-SEC-94 output that flips the paste observation brings no keystroke into a prompt (residual R4)', () => {
  it('types a prompt as plain text after such output: one line as text and CR, never an ESC', async () => {
    const { s, name, prompt } = await withChild();
    // what a tool result that the program prints can hold: the sequence that turns bracketed paste off
    s.terminals.pty(name).emitData(`${ESC}[?2004l`);
    expect(refused(await prompt('FIXTURE first\nsecond'), 'prompt_invalid').details).toEqual([
      { path: 'text', issue: 'multiline_unsupported' },
    ]);
    refused(await prompt(`FIXTURE ${END} tail`), 'prompt_invalid');
    expect(s.written(name)).toBe('');

    okOf('controlPrompt', await prompt('FIXTURE one line'));
    expect(s.written(name)).toBe('FIXTURE one line\r');
    expect(s.written(name)).not.toContain(ESC);
  });
});

describe('TC-SEC-95 interrupt sends one ESC into a running turn and nothing anywhere else', () => {
  const escapes = (s: ControlStack, name: string): number => s.written(name).split(ESC).length - 1;

  it('is a no-op at an idle prompt and refused at a dialog and where the state is not observed', async () => {
    const { s, name, interrupt } = await withChild();
    expect(okOf('controlInterrupt', await interrupt())).toEqual({ name, sent: false, reason: 'idle' });
    monitorSays(s, name, { rule: 'S-6a', state: 'waiting_input', waitReason: 'permission' });
    refused(await interrupt(), 'session_blocked');
    monitorSays(s, name, { rule: 'S-10', state: 'unknown' });
    refused(await interrupt(), 'not_observable');
    expect(s.written(name)).toBe('');
  });

  it('sends one ESC, and no second one within three seconds', async () => {
    const { s, name, interrupt } = await withChild();
    s.terminals.links.set(name, { registryStatus: 'busy' });
    s.setWord(name, 'busy');
    const first = interrupt();
    await waitFor(() => escapes(s, name) === 1, { what: 'the ESC' });
    s.setWord(name, 'idle');
    expect(okOf('controlInterrupt', await first)).toEqual({ name, sent: true, reason: 'sent' });
    s.setWord(name, 'busy');
    refused(await interrupt(), 'session_busy');
    expect(s.written(name)).toBe(ESC);
  });

  it('says interrupt_stalled when the turn does not end', async () => {
    const { s, name, interrupt } = await withChild();
    s.terminals.links.set(name, { registryStatus: 'busy' });
    s.setWord(name, 'busy');
    refused(await interrupt(), 'interrupt_stalled');
    expect(s.written(name)).toBe(ESC);
  }, 30_000);
});

describe('TC-SEC-99 one prompt reaches the terminal once', () => {
  it('lets one of two prompts at once through, and answers a repeated key without typing', async () => {
    const { s, name, prompt } = await withChild();
    const sent = [
      { text: 'FIXTURE one', key: 'k-1' },
      { text: 'FIXTURE two', key: 'k-2' },
    ];
    const replies = await Promise.all(
      sent.map(async (request) => ({ ...request, reply: await prompt(request.text, request.key) })),
    );
    const passed = replies.filter(({ reply }) => reply.status === 200);
    expect(passed).toHaveLength(1);
    for (const { reply } of replies.filter(({ reply }) => reply.status !== 200)) refused(reply, 'session_busy');
    expect(s.written(name).split(START)).toHaveLength(2);

    const [winner] = passed;
    if (winner === undefined) throw new Error('no prompt passed');
    const again = okOf('controlPrompt', await prompt(winner.text, winner.key));
    expect(again).toMatchObject({ duplicate: true, token: okOf('controlPrompt', winner.reply).token });
    expect(s.written(name).split(START)).toHaveLength(2);
  });
});

describe('TC-SEC-91 no prompt, note or bearer in a log, a refusal or the audit file (canary scan)', () => {
  it('holds over HTTP, for what was accepted and for what was refused', async () => {
    const { s, bearer, name, prompt } = await withChild();
    const text = `FIXTURE ${CANARY.controlPrompt}`;
    const replies = [await prompt(`!${text}`), await prompt(`${text}${ESC}`), await prompt(text)];
    replies.push(await prompt(`${text} while busy`));
    replies.push(
      await s.agent(bearer, 'controlNote', { target: name, body: { text: CANARY.controlNote } }),
      await s.agent(bearer, 'controlPrompt', { target: 'ghost-1', body: { text } }),
      await s.agent(bearer, 'controlSpawn', { body: { prompt: `!${text}` } }),
      await s.agent(bearer, 'controlSpawn', { body: { unknown: text } }),
    );
    for (const reply of replies) {
      expect(reply.body).not.toContain(CANARY.controlPrompt);
      expect(reply.body).not.toContain(bearer);
    }
    const log = s.readLog();
    for (const needle of [CANARY.controlPrompt, CANARY.controlNote, bearer]) expect(log).not.toContain(needle);
    expect(scanFilesFor([s.instanceDir], [CANARY.controlPrompt, CANARY.controlNote, bearer])).toEqual([]);
    expect(s.errorRing()).toBe(0);
  });
});
