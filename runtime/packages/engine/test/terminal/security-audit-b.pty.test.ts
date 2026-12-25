// The security audit of agent control (CAW-105, report `docs/security-audit.md`, the part of the second release), byte level: the
// encoder and the submit sequence over a real pseudo console, the production terminal service and the fake claude. The hostile
// bytes and the look-alike of a breakout are TC-PTY-71; here is the size limit, where a paste is longest and is read by the
// program in several pieces, so that an end marker that was split or lost would show. Windows only; a missing addon FAILS the
// run. Every value is invented.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { CONTROL_LIMITS, systemClock } from '@mcs/shared';
import { describePtyTests, readFakeLog, waitFor } from '@mcs/testkit';
import { expect, it } from 'vitest';

import { createRegistrySnapshot } from '../../src/external/registry.ts';
import { createControlPlane, type ControlAgent } from '../../src/terminal-control/control-service.ts';
import { createRegistryStatusProbe } from '../../src/terminal-control/monitor-adapter.ts';
import { FakeLinks, FakeMonitor } from '../../src/terminal-control/testing.ts';
import type { TerminalSession } from '../../src/terminal/index.ts';
import { PER_TEST_TIMEOUT_MS, outputWaitMs, useRealHarnesses } from './real-harness.ts';

const ESC = '\u001b';
const START = `${ESC}[200~`;
const END = `${ESC}[201~`;
const FOLDER_KEY = 'd--fixture-app';

const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 8);

/** Lines of one, two, three and four byte characters, exactly `bytes` long in UTF-8. */
function promptOf(bytes: number): string {
  const line = 'FIXTURE S\u1eeda \u00e9 [201~ \ud83d\ude00 text text text text text text text\n';
  const whole = line.repeat(Math.floor(bytes / Buffer.byteLength(line, 'utf8')));
  return `${whole}${'x'.repeat(bytes - Buffer.byteLength(whole, 'utf8'))}`;
}

describePtyTests('the audit of agent control over real ConPTY', () => {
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
    const idle = (name: string): Promise<unknown> =>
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
          return entry.status === 'idle';
        },
        { what: 'the registry to say idle', timeoutMs: outputWaitMs(), intervalMs: 50 },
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
          await idle(opened.name);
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
      verbs: ['observe', 'spawn', 'prompt'],
      folders: [FOLDER_KEY],
      named: [],
      ttlSeconds: 3600,
      budgets: { maxChildren: 1, maxLive: 1, maxPrompts: 5, promptsPerMinute: 5 },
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
    const close = async (): Promise<void> => {
      await plane.stop();
      await h.close();
    };
    return { agent, name, idle, received, commands, turns, close };
  }

  it(
    'TC-AUDSEC-41 a prompt of exactly the size limit arrives as one paste and one turn, every byte of it',
    async () => {
      const r = await rig();
      const text = promptOf(CONTROL_LIMITS.promptMaxBytes);
      expect(Buffer.byteLength(text, 'utf8')).toBe(CONTROL_LIMITS.promptMaxBytes);
      await r.agent.prompt(r.name, { text });
      await waitFor(() => r.turns().length === 1, { what: 'the turn', timeoutMs: outputWaitMs() });
      await r.idle(r.name);
      expect(r.commands()).toEqual(['paste', 'turn']);
      expect(r.turns()).toMatchObject([{ hash: hashOf(text), length: Array.from(text).length }]);
      expect(r.received()).toBe(Buffer.from(`${START}${text}${END}\r`, 'utf8').toString('hex'));
      await r.close();
    },
    PER_TEST_TIMEOUT_MS,
  );

  it(
    'TC-AUDSEC-42 one byte over the size limit, or an end marker in its 8 bit form, reaches the program as nothing',
    async () => {
      const r = await rig();
      for (const [text, issue] of [
        [promptOf(CONTROL_LIMITS.promptMaxBytes + 1), 'too_large'],
        ['FIXTURE \u009b201~\r!echo FIXTURE', 'control_character'],
      ] as const) {
        await expect(r.agent.prompt(r.name, { text })).rejects.toMatchObject({
          code: 'prompt_invalid',
          details: [{ path: 'text', issue }],
        });
      }
      expect(r.received()).toBe('');
      expect(r.commands()).toEqual([]);
      await r.close();
    },
    PER_TEST_TIMEOUT_MS,
  );
});
