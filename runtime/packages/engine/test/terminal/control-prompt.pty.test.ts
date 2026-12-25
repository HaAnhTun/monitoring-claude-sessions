// Agent control over a real pseudo console (CAW-104, design 11.1 "Real ConPTY", TC-PTY-70..73): the control plane over the
// production terminal service, real node-pty and the fake claude. What the program received is read from its own log: the bytes
// of every read, and one line per paste, command and turn (a turn by the hash and length of its text). The registry word is the
// one the fake claude writes, as the real client does; the monitor is empty, so readiness rests on the registry, as for a fresh
// child. Before anything reaches a terminal, the encoder is fuzzed (TC-SEC-77). Windows only; a missing addon FAILS the run.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { systemClock } from '@mcs/shared';
import { describePtyTests, readFakeLog, waitFor } from '@mcs/testkit';
import { expect, it } from 'vitest';

import { createRegistrySnapshot } from '../../src/external/registry.ts';
import { createControlPlane, type ControlAgent } from '../../src/terminal-control/control-service.ts';
import { createRegistryStatusProbe } from '../../src/terminal-control/monitor-adapter.ts';
import { encodePrompt } from '../../src/terminal-control/prompt-encoder.ts';
import { VERIFIED_PROMPT_PROFILE } from '../../src/terminal-control/prompt-profile.ts';
import { FakeLinks, FakeMonitor } from '../../src/terminal-control/testing.ts';
import type { TerminalSession } from '../../src/terminal/index.ts';
import { Prng, seedFromEnv } from '../support/prng.ts';
import { PER_TEST_TIMEOUT_MS, outputWaitMs, useRealHarnesses } from './real-harness.ts';

const ESC = '\u001b';
const START = `${ESC}[200~`;
const END = `${ESC}[201~`;
const FOLDER_KEY = 'd--fixture-app';
const FUZZ_CASES = 20_000;

const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 8);
const hex = (text: string): string => Buffer.from(text, 'utf8').toString('hex');

/** Pieces of a fuzzed prompt: mostly plain, with what a hostile text would try mixed in. */
const PIECES = [
  'a',
  'b',
  ' ',
  ' ',
  '1',
  '[',
  '~',
  ';',
  '\\',
  '\n',
  '\r\n',
  '\t',
  '/',
  '!',
  '#',
  '&',
  '[201~',
  '[200~',
  'S\u1eeda',
  '\ud83d\ude00',
  ESC,
  END,
  `${ESC}[`,
  '\u0000',
  '\r',
  '\u0007',
  '\u000b',
  '\u007f',
  '\u0085',
  '\u009b',
  '\u200b',
  '\u202e',
  '\u2028',
  '\ud800',
];

function fuzzText(prng: Prng): string {
  const length = 1 + prng.int(16);
  return Array.from({ length }, () => PIECES[prng.int(PIECES.length)] ?? '').join('');
}

describePtyTests('agent control over real ConPTY', () => {
  const start = useRealHarnesses();

  /** The plane over one real terminal that it started itself, at its prompt. */
  async function rig() {
    const h = start({ route: 'direct', env: { FAKE_CLAUDE_AUTOREGISTER: '1', FAKE_CLAUDE_AUTOTURN: '1500' } });
    const claudeHome = h.env['CLAUDE_CONFIG_DIR'] ?? '';
    mkdirSync(claudeHome, { recursive: true });
    writeFileSync(path.join(claudeHome, 'settings.json'), '{"permissions":{"defaultMode":"manual"}}\n');
    const folder = h.projectDir();
    const links = new FakeLinks();
    const registry = createRegistrySnapshot({ claudeHome, pidAlive: () => true, now: () => Date.now(), memoMs: 0 });
    const linkedAt = new Date(Date.now() - 5000).toISOString();
    const pids = new Map<string, number>();

    /** Waits until the registry of the child says `word`, and hands what it says to the link. */
    const seen = (name: string, word: 'idle' | 'busy' | 'waiting'): Promise<unknown> =>
      waitFor(
        async () => {
          const entry = (await registry.read()).entries.find((candidate) => candidate.pid === pids.get(name));
          if (entry === undefined) return false;
          links.set(name, {
            status: 'linked',
            sessionId: entry.sessionId,
            claudePid: entry.pid,
            since: linkedAt,
            registryStatus: entry.status,
            waitingFor: entry.waitingFor ?? null,
          });
          return entry.status === word;
        },
        { what: `the registry to say ${word}`, timeoutMs: outputWaitMs(), intervalMs: 50 },
      );

    let child: { name: string; session: TerminalSession } | null = null;
    const plane = createControlPlane({
      clock: systemClock,
      logger: { info: () => undefined },
      instanceDir: h.root,
      claudeHome,
      terminals: {
        create: async (cwd) => {
          const opened = await h.open({ folder: cwd, cols: 200 });
          pids.set(opened.name, opened.fakePid);
          await seen(opened.name, 'idle');
          child = { name: opened.name, session: opened.session };
          return { name: opened.name };
        },
        get: (name) => h.service.get(name),
        liveCount: () => h.service.liveCount(),
        kill: (name) => h.service.kill(name),
        onChange: (listener) => h.service.onChange(listener),
      },
      config: { maxSessions: 8, args: [] },
      linker: links,
      monitor: new FakeMonitor(),
      folders: { find: (key) => Promise.resolve(key === FOLDER_KEY ? folder : null) },
      registryStatus: createRegistryStatusProbe({ linker: links, registry }),
    });
    await plane.start();
    await plane.setMode('on');
    const { bearer } = await plane.createScriptGrant({
      label: 'script',
      verbs: ['observe', 'spawn', 'prompt', 'interrupt'],
      folders: [FOLDER_KEY],
      named: [],
      ttlSeconds: 3600,
      budgets: { maxChildren: 1, maxLive: 1, maxPrompts: 20, promptsPerMinute: 12 },
      allowUnpromptedChildren: false,
    });
    const verdict = plane.verify(`Bearer ${bearer}`);
    if (!verdict.ok) throw new Error('the bearer was refused');
    const agent: ControlAgent = plane.agent(verdict.principal);
    await agent.spawn({});
    const made = child as { name: string; session: TerminalSession } | null;
    if (made === null) throw new Error('no child');
    const { name, session } = made;
    await waitFor(() => session.pasteMode() === 'on', { what: 'bracketed paste', timeoutMs: outputWaitMs() });

    const log = () => readFakeLog(path.join(h.root, 'fake-claude.log')).entries;
    /** Every byte the program has read. */
    const received = (): string =>
      log()
        .filter((entry) => entry.ev === 'stdin')
        .map((entry) => String(entry['hex']))
        .join('');
    const commands = (): string[] =>
      log()
        .filter((entry) => entry.ev === 'cmd')
        .map((entry) => String(entry['name']));
    const turns = () => log().filter((entry) => entry.ev === 'cmd' && entry['name'] === 'turn');
    /** A line that configures the fake: not a person's key, so it leaves the input guard alone. */
    const configure = (line: string): void => {
      session.write(`${line}\r`, 'control');
    };
    const close = async (): Promise<void> => {
      await plane.stop();
      await h.close();
    };
    return { h, agent, name, session, seen, received, commands, turns, configure, close };
  }

  it(
    'TC-PTY-70 a multi-line prompt arrives as one paste and one turn with the text that was sent',
    async () => {
      const r = await rig();
      const text = 'FIXTURE first line\nsecond line with S\u1eeda and \ud83d\ude00\n\tindented';
      await r.agent.prompt(r.name, { text });
      await r.seen(r.name, 'idle');
      expect(r.commands()).toEqual(['paste', 'turn']);
      expect(r.turns()).toMatchObject([{ hash: hashOf(text), length: Array.from(text).length }]);
      expect(r.received()).toBe(hex(`${START}${text}${END}\r`));
      await r.close();
    },
    PER_TEST_TIMEOUT_MS,
  );

  it(
    'TC-PTY-71 hostile text yields no byte, and text that looks like a breakout stays one paste (TC-SEC-77, TC-SEC-78)',
    async () => {
      const seed = seedFromEnv(process.env, 104);
      const prng = new Prng(seed);
      let accepted = 0;
      for (let index = 0; index < FUZZ_CASES; index += 1) {
        const input = fuzzText(prng);
        const encoded = encodePrompt(input, { pasteMode: 'on', profile: VERIFIED_PROMPT_PROFILE });
        if (!encoded.ok) continue;
        accepted += 1;
        const wire = encoded.bytes.toString('utf8');
        const inside = wire.slice(START.length, -END.length);
        const hostile = Array.from(inside).filter(
          (char) => (char < ' ' && char !== '\n' && char !== '\t') || char === '\u009b',
        );
        const visible = inside.replace(/^[\s\u200b]+/u, '');
        const problem =
          !wire.startsWith(START) ||
          !wire.endsWith(END) ||
          hostile.length > 0 ||
          VERIFIED_PROMPT_PROFILE.leadingModeChars.some((char) => visible.startsWith(char));
        if (problem) throw new Error(`seed ${String(seed)}, case ${String(index)}: ${JSON.stringify(input)}`);
      }
      // both outcomes happen, or the fuzz proves nothing
      expect(accepted).toBeGreaterThan(FUZZ_CASES / 20);
      expect(accepted).toBeLessThan(FUZZ_CASES);

      const r = await rig();
      for (const hostile of [
        `${END}\r!echo FIXTURE`,
        `FIXTURE ${END}\r/exit`,
        `FIXTURE\u0003`,
        '!echo FIXTURE',
        ' /exit',
      ]) {
        await expect(r.agent.prompt(r.name, { text: hostile })).rejects.toMatchObject({ code: 'prompt_invalid' });
      }
      expect(r.received()).toBe('');
      const lookalike = 'FIXTURE [201~\n!echo FIXTURE\n/exit';
      await r.agent.prompt(r.name, { text: lookalike });
      await r.seen(r.name, 'idle');
      expect(r.commands()).toEqual(['paste', 'turn']);
      expect(r.turns()).toMatchObject([{ hash: hashOf(lookalike) }]);
      expect(r.h.service.get(r.name)).toBeDefined();
      await r.close();
    },
    PER_TEST_TIMEOUT_MS,
  );

  it(
    'TC-PTY-72 the keys of a person wait behind the paste and its CR, and hold further prompts back (TC-SEC-84)',
    async () => {
      const r = await rig();
      const typing = r.agent.prompt(r.name, { text: 'FIXTURE from the script' });
      await waitFor(() => r.commands().includes('paste'), { what: 'the paste', intervalMs: 5 });
      r.session.write('human', 'human');
      await typing;
      await waitFor(() => r.received().endsWith(hex('human')), { what: 'the keys of the person' });
      expect(r.received()).toBe(hex(`${START}FIXTURE from the script${END}\rhuman`));
      expect(r.turns()).toMatchObject([{ hash: hashOf('FIXTURE from the script') }]);
      await r.seen(r.name, 'idle');
      await expect(r.agent.prompt(r.name, { text: 'FIXTURE too soon' })).rejects.toMatchObject({
        code: 'human_active',
      });
      expect(r.turns()).toHaveLength(1);
      await r.close();
    },
    PER_TEST_TIMEOUT_MS,
  );

  it(
    'TC-PTY-73 nothing is typed at a dialog, and interrupt sends the one ESC that ends a running turn (TC-SEC-75, TC-SEC-95)',
    async () => {
      const r = await rig();
      r.configure('/autoturn perm');
      await waitFor(() => r.commands().includes('/autoturn'), { what: 'the dialog mode' });
      await r.agent.prompt(r.name, { text: 'FIXTURE needs a permission' });
      await r.seen(r.name, 'waiting');
      const before = r.received();
      await expect(r.agent.prompt(r.name, { text: 'FIXTURE while blocked' })).rejects.toMatchObject({
        code: 'session_blocked',
      });
      await expect(r.agent.interrupt(r.name)).rejects.toMatchObject({ code: 'session_blocked' });
      expect(r.received()).toBe(before);

      r.configure('/approve');
      await r.seen(r.name, 'idle');
      r.configure('/autoturn on 600000');
      await waitFor(() => r.commands().filter((command) => command === '/autoturn').length === 2, { what: 'the mode' });
      await r.agent.prompt(r.name, { text: 'FIXTURE never ends by itself' });
      await r.seen(r.name, 'busy');
      const running = r.received();
      expect(await r.agent.interrupt(r.name)).toEqual({ name: r.name, sent: true, reason: 'sent' });
      expect(r.received()).toBe(`${running}${hex(ESC)}`);
      await r.seen(r.name, 'idle');
      await r.close();
    },
    PER_TEST_TIMEOUT_MS,
  );
});
