// The guards of the real-claude spike helper (CAW-77). No claude is started here: these are the refusals, the throw-away folder,
// the one report line, the local stub API and the rule that no vitest project runs a `*.live.test.ts` file.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import type * as NodeFs from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import type * as NodeOs from 'node:os';
import path from 'node:path';
import type * as NodePath from 'node:path';

import { allocatePort, useTempDirs } from '@mcs/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';

import config from '../../../../vitest.config.ts';
import { hostPlatform } from '../../src/platform/host.ts';
import type * as Host from '../../src/platform/host.ts';
import {
  RealClaudeRefused,
  openRealClaude,
  realClaudeGate,
  reportSpike,
  reportWord,
  withRealClaude,
} from './real-claude.ts';

const temps = useTempDirs();
const REAL_HOME = path.join(os.homedir(), '.claude');
const ENGINE_TEST = path.join(import.meta.dirname, '..');
const RUNTIME = path.join(ENGINE_TEST, '..', '..', '..');
const LIVE_FILES = [
  'spikes/spike-b-prompt.live.test.ts',
  'spikes/spike-c-shift-enter.live.test.ts',
  'spikes/spike-d-registry.live.test.ts',
] as const;

function refusal(env: Record<string, string>): string | null {
  try {
    realClaudeGate(env);
    return null;
  } catch (error) {
    if (error instanceof RealClaudeRefused) return error.reason;
    throw error;
  }
}

describe('the guard of the real claude', () => {
  it('refuses to run without CAW_REAL_CLAUDE=1', async () => {
    const dir = temps('config').path;
    for (const flag of [{}, { CAW_REAL_CLAUDE: '0' }, { CAW_REAL_CLAUDE: 'true' }]) {
      expect(refusal({ ...flag, CLAUDE_CONFIG_DIR: dir })).toBe('not-enabled');
    }
    await expect(openRealClaude({ CLAUDE_CONFIG_DIR: dir })).rejects.toBeInstanceOf(RealClaudeRefused);
  });

  it('refuses a CLAUDE_CONFIG_DIR that is unset by accident', () => {
    expect(refusal({ CAW_REAL_CLAUDE: '1' })).toBe('config-dir-unset');
    expect(refusal({ CAW_REAL_CLAUDE: '1', CLAUDE_CONFIG_DIR: '' })).toBe('config-dir-unset');
  });

  it('refuses the real Claude home in any spelling, a folder inside it and a folder that holds it', () => {
    const spellings = [REAL_HOME, `${REAL_HOME}${path.sep}`, path.join(REAL_HOME, 'projects'), os.homedir()];
    if (hostPlatform === 'win32') spellings.push(REAL_HOME.toUpperCase(), REAL_HOME.replaceAll('\\', '/'));
    for (const dir of spellings) {
      expect(refusal({ CAW_REAL_CLAUDE: '1', CLAUDE_CONFIG_DIR: dir })).toBe('config-dir-is-real-home');
    }
  });

  it('takes a loopback ANTHROPIC_BASE_URL as the local stub, only in the test ports and with a temp config folder', () => {
    const dir = temps('config').path;
    const env = { CAW_REAL_CLAUDE: '1', CLAUDE_CONFIG_DIR: dir };
    expect(realClaudeGate(env).stubPort).toBeNull();
    expect(realClaudeGate({ ...env, ANTHROPIC_BASE_URL: 'http://127.0.0.1:18321' }).stubPort).toBe(18_321);
    expect(refusal({ ...env, ANTHROPIC_BASE_URL: 'http://127.0.0.1:7690' })).toBe('stub-port');
    const outside = path.join(path.parse(os.tmpdir()).root, 'caw-not-temp');
    expect(refusal({ ...env, CLAUDE_CONFIG_DIR: outside, ANTHROPIC_BASE_URL: 'http://127.0.0.1:18321' })).toBe(
      'config-dir-not-temporary',
    );
  });

  it('removes its throw-away folder, also when the body throws', async () => {
    const env = { CAW_REAL_CLAUDE: '1', CLAUDE_CONFIG_DIR: temps('config').path };
    const seen: string[] = [];
    await withRealClaude(env, (claude) => {
      seen.push(claude.folder);
      expect(existsSync(claude.folder)).toBe(true);
      return Promise.resolve();
    });
    await expect(
      withRealClaude(env, (claude) => {
        seen.push(claude.folder);
        return Promise.reject(new Error('the probe failed'));
      }),
    ).rejects.toThrow('the probe failed');
    expect(seen).toHaveLength(2);
    for (const folder of seen) expect(existsSync(path.dirname(folder))).toBe(false);
  });

  it('leaves no folder behind when the port of the stand-in is taken', async () => {
    const port = await allocatePort();
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(port, '127.0.0.1', resolve));
    const rigs = (): string[] => readdirSync(os.tmpdir()).filter((name) => name.startsWith('mcs-real-claude-'));
    const before = rigs();
    try {
      await expect(
        openRealClaude({
          CAW_REAL_CLAUDE: '1',
          CLAUDE_CONFIG_DIR: temps('config').path,
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(port)}`,
        }),
      ).rejects.toThrow('EADDRINUSE');
    } finally {
      await new Promise((resolve) => holder.close(resolve));
    }
    expect(rigs().filter((name) => !before.includes(name))).toEqual([]);
  });

  it('serves the stub API with a scripted answer and keeps what the model would have received', async () => {
    const port = await allocatePort();
    const env = {
      CAW_REAL_CLAUDE: '1',
      CLAUDE_CONFIG_DIR: temps('config').path,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(port)}`,
    };
    await withRealClaude(env, async (claude) => {
      const stub = claude.stub;
      expect(stub).not.toBeNull();
      if (stub === null) return;
      stub.answer(() => ({ tool: { name: 'Bash', input: { command: 'node mark.mjs' } } }));
      const response = await fetch(`http://127.0.0.1:${String(port)}/v1/messages?beta=true`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'stub',
          stream: true,
          tools: [{ name: 'Bash' }, { name: 'Agent' }],
          messages: [{ role: 'user', content: [{ type: 'text', text: 'hello 7' }] }],
        }),
      });
      const body = await response.text();
      expect(body).toContain('"type":"tool_use"');
      expect(body).toContain('"stop_reason":"tool_use"');
      expect(stub.turns()).toEqual([{ texts: ['hello 7'], afterTool: false, agent: false }]);
    });
  });
});

// The same gate as a Linux host runs it, so that the POSIX comparison is checked on every host.
describe('the guard of the real claude on a POSIX host', () => {
  const HOME = '/home/someone';

  async function posixGate(): Promise<typeof realClaudeGate> {
    vi.resetModules();
    vi.doMock('node:path', async () => {
      const { posix } = await vi.importActual<typeof NodePath>('node:path');
      return { ...posix, default: posix };
    });
    vi.doMock('node:os', async () => {
      const actual = await vi.importActual<typeof NodeOs>('node:os');
      const posixOs = { ...actual, homedir: () => HOME, tmpdir: () => '/tmp' };
      return { ...posixOs, default: posixOs };
    });
    vi.doMock('node:fs', async () => {
      const actual = await vi.importActual<typeof NodeFs>('node:fs');
      // No link to resolve: none of these folders is on this machine.
      const realpathSync = Object.assign((folder: string) => folder, { native: (folder: string) => folder });
      return { ...actual, realpathSync, default: { ...actual, realpathSync } };
    });
    vi.doMock('../../src/platform/host.ts', async () => ({
      ...(await vi.importActual<typeof Host>('../../src/platform/host.ts')),
      hostPlatform: 'linux',
      pathsCaseInsensitive: false,
    }));
    return (await import('./real-claude.ts')).realClaudeGate;
  }

  afterEach(() => {
    for (const id of ['node:path', 'node:os', 'node:fs', '../../src/platform/host.ts']) vi.doUnmock(id);
    vi.resetModules();
  });

  it('refuses the real Claude home, what lies in it and what holds it, and takes a folder of the temp folder', async () => {
    const gate = await posixGate();
    const env = { CAW_REAL_CLAUDE: '1' };
    const stubbed = { ...env, ANTHROPIC_BASE_URL: 'http://127.0.0.1:18321' };
    for (const dir of [`${HOME}/.claude`, `${HOME}/.claude/projects`, `${HOME}/.claude/..config`, HOME, '/']) {
      expect(() => gate({ ...env, CLAUDE_CONFIG_DIR: dir }), dir).toThrow('config-dir-is-real-home');
    }
    expect(gate({ ...env, CLAUDE_CONFIG_DIR: `${HOME}/.claude-spike` }).stubPort).toBeNull();
    expect(gate({ ...stubbed, CLAUDE_CONFIG_DIR: '/tmp/mcs-config-abc' }).stubPort).toBe(18_321);
    expect(() => gate({ ...stubbed, CLAUDE_CONFIG_DIR: '/srv/config' })).toThrow('config-dir-not-temporary');
  });
});

describe('the one report line', () => {
  it('prints one CAW_SPIKE line of key names, enums and millisecond counts', () => {
    const lines: string[] = [];
    reportSpike(
      'B',
      { submitted: true, readyMs: 1200, status: 'idle', keys: ['pid', 'sessionId'], claudeVersion: '2.1.0', x: null },
      (text) => lines.push(text),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]?.startsWith('CAW_SPIKE {')).toBe(true);
    expect(lines[0]?.indexOf('\n')).toBe((lines[0]?.length ?? 0) - 1);
    expect(JSON.parse(lines[0]?.slice('CAW_SPIKE '.length) ?? '')).toMatchObject({ spike: 'B', readyMs: 1200 });
  });

  it('takes the listed phrases of the client, and maps every other text with a space to unlisted', () => {
    const lines: string[] = [];
    reportSpike('D', { waitingFor: 'permission prompt', dialog: ['dialog open'] }, (text) => lines.push(text));
    expect(lines).toHaveLength(1);

    for (const word of ['permission prompt', 'dialog open', 'permission_prompt', 'shell', '2.1.0']) {
      expect(reportWord(word)).toBe(word);
    }
    for (const text of ['reply with the word ok', 'permission prompt now', ' dialog open', 'id 7', '']) {
      expect(reportWord(text)).toBe('unlisted');
    }
    for (const value of [null, undefined, 4242, ['shell']]) expect(reportWord(value)).toBeNull();
  });

  it('refuses a prompt, an id, a folder, a terminal byte or a bare number, and prints nothing', () => {
    const canaries: Record<string, unknown>[] = [
      { prompt: 'reply with the word ok 7' },
      // Letters and spaces only: nothing but the space tells these from a word of the client.
      { prompt: 'reply with the word ok' },
      { note: 'delete the old branch' },
      { owner: 'Some Person' },
      { waitingFor: 'permission prompt for the old branch' },
      { nested: { list: ['shell', 'delete the old branch'] } },
      { id: '0f8fad5b-d9cb-469f-a165-70867728950e' },
      { folder: os.tmpdir() },
      { bytes: '\u001B[?2004h' },
      { pid: 4242 },
      { nested: { list: ['C:\\x'] } },
      { 'a key with 1/2': true },
    ];
    for (const data of canaries) {
      const lines: string[] = [];
      let message = '';
      try {
        reportSpike('B', data, (text) => lines.push(text));
      } catch (error) {
        message = error instanceof Error ? error.message : '';
      }
      expect(message).toContain('not reportable');
      for (const value of Object.values(data)) expect(message).not.toContain(String(value));
      expect(lines).toEqual([]);
    }
  });
});

describe('the live files', () => {
  it('are skipped unless CAW_REAL_CLAUDE=1 and belong to no vitest project', () => {
    const projects = config.test?.projects ?? [];
    const includes = projects.flatMap((project) =>
      typeof project === 'object' && 'test' in project ? (project.test.include ?? []) : [],
    );
    expect(includes.length).toBeGreaterThan(5);
    for (const file of LIVE_FILES) {
      const absolute = path.join(ENGINE_TEST, file);
      expect(readFileSync(absolute, 'utf8')).toContain("describe.skipIf(process.env['CAW_REAL_CLAUDE'] !== '1')");
      const relative = path.relative(RUNTIME, absolute).replaceAll('\\', '/');
      expect(includes.filter((pattern) => path.posix.matchesGlob(relative, pattern))).toEqual([]);
    }
  });
});
