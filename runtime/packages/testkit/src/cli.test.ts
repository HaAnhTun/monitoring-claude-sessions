// The testkit command line (06 6.4): what it writes, and above all where it refuses to write. The real Claude home of this
// machine is never touched: every home, the home folder and the Claude home of the tests are temp folders.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { InstanceFileSchema } from '@mcs/shared';
import { afterAll, describe, expect, it } from 'vitest';

import { runTestkitCli } from './cli.ts';
import { killAllTracked, skillRoot, spawnTracked } from './processes.ts';
import { SCENARIO_IDS } from './scenarios/index.ts';
import { useTempDirs } from './temp.ts';

const makeTemp = useTempDirs();

afterAll(async () => {
  await killAllTracked();
});

/** A process that runs until the file is done, for `--live-pids`. */
const runningPid = (): number => spawnTracked(process.execPath, ['-e', 'setInterval(() => {}, 60000)']).pid;

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly json: Record<string, unknown>;
}

interface Sandbox {
  readonly root: string;
  readonly home: string;
  readonly claudeHome: string;
  readonly run: (args: readonly string[], env?: Record<string, string | undefined>) => Promise<Run>;
}

function sandbox(): Sandbox {
  const root = makeTemp('cli').path;
  const home = join(root, 'home');
  const claudeHome = join(root, 'real-claude-home');
  mkdirSync(home);
  mkdirSync(claudeHome);
  return {
    root,
    home,
    claudeHome,
    run: async (args, env = {}) => {
      let stdout = '';
      let stderr = '';
      const code = await runTestkitCli(args, {
        env: { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: claudeHome, ...env },
        stdout: (text) => (stdout += text),
        stderr: (text) => (stderr += text),
      });
      const json = code === 0 && stdout.startsWith('{') ? (JSON.parse(stdout) as Record<string, unknown>) : {};
      return { code, stdout, stderr, json };
    },
  };
}

/**
 * The words a POSIX shell (Git Bash on Windows) passes on for `line`: single quotes and backslash escapes are applied, and
 * any other character the shell would interpret fails the test.
 */
function shellWords(line: string): string[] {
  const words = [''];
  for (const [plain, single, escaped, space, unsafe] of line.matchAll(/'([^']*)'|\\(.)|( )|[\w./:=@-]+|(.)/g)) {
    if (unsafe !== undefined) throw new Error(`the shell would interpret ${unsafe} in: ${line}`);
    if (space !== undefined) words.push('');
    else words.push(`${words.pop() ?? ''}${single ?? escaped ?? plain}`);
  }
  return words;
}

describe('list', () => {
  it('prints the scenario ids', async () => {
    const { run } = sandbox();
    const result = await run(['list']);
    expect(result.code).toBe(0);
    expect((result.json['scenarios'] as { id: string }[]).map((s) => s.id)).toEqual(SCENARIO_IDS);
  });
});

describe('usage errors exit 2', () => {
  it.each([
    [[]],
    [['nope']],
    [['demo']],
    [['scenario', '--out', 'x']],
    [['demo', '--out', 'x', '--unknown']],
    [['big']],
  ])('%j', async (args) => {
    const { run } = sandbox();
    const result = await run(args);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('usage');
  });
});

describe('guards: exit 1 and nothing written', () => {
  const demo = (out: string, ...rest: string[]): string[] => ['demo', '--out', out, ...rest];

  it('refuses a folder under CLAUDE_CONFIG_DIR, and that folder itself', async () => {
    const s = sandbox();
    for (const out of [s.claudeHome, join(s.claudeHome, 'demo'), join(s.claudeHome, 'a', '..', 'demo')]) {
      const result = await s.run(demo(out));
      expect(result.code, result.stderr).toBe(1);
      expect(result.stderr).toContain('Claude home');
    }
    expect(readdirSync(s.claudeHome)).toEqual([]);
  });

  it('refuses a folder under ~/.claude, resolved from HOME', async () => {
    const s = sandbox();
    const result = await s.run(demo(join(s.home, '.claude', 'demo')), { CLAUDE_CONFIG_DIR: undefined });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Claude home');
    expect(existsSync(join(s.home, '.claude'))).toBe(false);
  });

  it('refuses ~/.claude also when CLAUDE_CONFIG_DIR points elsewhere', async () => {
    const s = sandbox();
    const result = await s.run(demo(join(s.home, '.claude', 'demo')));
    expect(result.code).toBe(1);
    expect(existsSync(join(s.home, '.claude'))).toBe(false);
  });

  it('refuses to write at all when the environment names no home folder', async () => {
    const s = sandbox();
    const out = join(s.root, 'out');
    const result = await s.run(demo(out), { HOME: undefined, USERPROFILE: undefined });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('HOME');
    expect(existsSync(out)).toBe(false);
  });

  it('refuses the home folder', async () => {
    const s = sandbox();
    const result = await s.run(demo(s.home, '--force'));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('home folder');
    expect(readdirSync(s.home)).toEqual([]);
  });

  it('refuses a folder of the checkout outside the temp folder', async () => {
    const s = sandbox();
    const out = join(skillRoot(), 'skills', 'FIXTURE-never-written');
    // a checkout inside the temp folder is scratch space, the guard does not apply there
    if (skillRoot().startsWith(tmpdir())) return;
    const result = await s.run(demo(out));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('checkout');
    expect(existsSync(out)).toBe(false);
  });

  it('refuses a folder that is not empty unless --force is given', async () => {
    const s = sandbox();
    const out = join(s.root, 'taken');
    mkdirSync(out);
    writeFileSync(join(out, 'keep.txt'), 'FIXTURE keep');
    const refused = await s.run(demo(out));
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('not empty');
    expect(readdirSync(out)).toEqual(['keep.txt']);
    const forced = await s.run(demo(out, '--force', '--letters', 'A'));
    expect(forced.code, forced.stderr).toBe(0);
    expect(readFileSync(join(out, 'keep.txt'), 'utf8')).toBe('FIXTURE keep');
  });

  it('refuses an --out that is a file', async () => {
    const s = sandbox();
    const out = join(s.root, 'a-file');
    writeFileSync(out, 'FIXTURE');
    expect((await s.run(demo(out, '--force'))).code).toBe(1);
  });

  it.each(['18899', '19000', '7690', 'abc', '18900.5'])('refuses --port %s', async (port) => {
    const s = sandbox();
    const out = join(s.root, 'out');
    const result = await s.run(demo(out, '--port', port));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('18900-18999');
    expect(existsSync(out)).toBe(false);
  });

  it('refuses a bad --now, an unknown scenario and an unknown letter', async () => {
    const s = sandbox();
    const out = join(s.root, 'out');
    for (const args of [
      demo(out, '--now', 'yesterday'),
      demo(out, '--letters', 'A,Z'),
      ['scenario', '--id', 'S99', '--out', out],
    ]) {
      expect((await s.run(args)).code).toBe(1);
    }
    expect(existsSync(out)).toBe(false);
  });

  it('refuses a big file under the Claude home or over an existing file', async () => {
    const s = sandbox();
    const inside = await s.run(['big', '--out', join(s.claudeHome, 'x.jsonl'), '--mb', '1']);
    expect(inside.code).toBe(1);
    expect(readdirSync(s.claudeHome)).toEqual([]);
    const existing = join(s.root, 'there.jsonl');
    writeFileSync(existing, 'FIXTURE\n');
    expect((await s.run(['big', '--out', existing, '--mb', '1'])).code).toBe(1);
    expect(readFileSync(existing, 'utf8')).toBe('FIXTURE\n');
  });
});

describe('demo', () => {
  it('writes the demo with the FIXTURE marker and prints where everything is', async () => {
    const s = sandbox();
    const out = join(s.root, 'out');
    const result = await s.run(['demo', '--out', out, '--letters', 'A,C', '--now', '2026-10-11T14:00:00Z']);
    expect(result.code, result.stderr).toBe(0);
    expect(existsSync(join(out, 'FIXTURE.md'))).toBe(true);
    expect(result.json).toMatchObject({
      out,
      claudeHome: join(out, 'claude-home'),
      repo: join(out, 'repo'),
      workspace: null,
      env: { CLAUDE_CONFIG_DIR: join(out, 'claude-home') },
    });
    expect((result.json['sessions'] as { letter: string }[]).map((x) => x.letter)).toEqual(['A', 'C']);
    const next = (result.json['next'] as string[]).join('\n');
    expect(next).toContain(join('skills', 'monitoring-claude-sessions', 'scripts', 'mcs.mjs'));
    expect(next).toContain('--port 18920');
    expect(existsSync(join(out, 'hooks'))).toBe(false);
  });

  it.each(['out', "it's a $HOME (x) folder"])('prints next lines a shell reads back exactly: %s', async (name) => {
    const s = sandbox();
    const out = join(s.root, name);
    const result = await s.run(['demo', '--out', out, '--letters', 'A']);
    expect(result.code, result.stderr).toBe(0);
    const lines = (result.json['next'] as string[]).map(shellWords);
    expect(lines.map((words) => words[3])).toEqual(['init', 'start', 'stop']);
    for (const words of lines) {
      expect(words.slice(0, 3)).toEqual([
        `CLAUDE_CONFIG_DIR=${join(out, 'claude-home')}`,
        'node',
        join(skillRoot(), 'skills', 'monitoring-claude-sessions', 'scripts', 'mcs.mjs'),
      ]);
      expect(words[words.indexOf('--repo') + 1]).toBe(join(out, 'repo'));
    }
    expect(lines[0]?.at(-1)).toBe(join(out, 'demo.config.json'));
  });

  it('--with-workspace writes a Node task workspace with instance.json, --with-hooks only writes payload files', async () => {
    const s = sandbox();
    const out = join(s.root, 'out');
    const result = await s.run([
      'demo',
      '--out',
      out,
      '--letters',
      'A,B',
      '--with-workspace',
      '--with-hooks',
      '--port',
      '18931',
    ]);
    expect(result.code, result.stderr).toBe(0);
    const workspace = join(out, 'repo', '.claude', 'monitor', 'tasks', 'demo');
    expect(result.json['workspace']).toBe(workspace);
    const instance = InstanceFileSchema.parse(JSON.parse(readFileSync(join(workspace, 'instance.json'), 'utf8')));
    expect(instance).toMatchObject({ slug: 'demo', hooks: { enabled: false } });
    // `start` opens the database in `data`
    expect(statSync(join(workspace, 'data')).isDirectory()).toBe(true);
    const config = JSON.parse(readFileSync(join(workspace, 'config.json'), 'utf8')) as Record<string, unknown>;
    expect(config['transcripts_dir']).toContain(join(out, 'claude-home', 'projects'));
    for (const letter of ['A', 'B']) {
      const payloads = JSON.parse(readFileSync(join(out, 'hooks', `${letter}.json`), 'utf8')) as unknown[];
      expect(payloads.length).toBeGreaterThan(0);
    }
    expect((result.json['next'] as string[]).join('\n')).toContain('--port 18931');
    // nothing is installed anywhere
    expect(readdirSync(s.claudeHome)).toEqual([]);
    expect(readdirSync(s.home)).toEqual([]);
    expect(existsSync(join(out, 'repo', '.claude', 'settings.json'))).toBe(false);
    expect(existsSync(join(out, 'repo', '.claude', 'settings.local.json'))).toBe(false);
  });
});

describe('scenario', () => {
  it('writes one scenario and its config, with a workspace and payload files when asked', async () => {
    const s = sandbox();
    const out = join(s.root, 'out');
    const result = await s.run(['scenario', '--id', 'S06', '--out', out, '--with-workspace', '--with-hooks']);
    expect(result.code, result.stderr).toBe(0);
    expect(existsSync(join(out, 'FIXTURE.md'))).toBe(true);
    expect(result.json['claudeHome']).toBe(join(out, 'claude-home'));
    expect(existsSync(join(out, 'repo', '.claude', 'monitor', 'tasks', 'demo', 'instance.json'))).toBe(true);
    expect(existsSync(join(out, 'scenario.config.json'))).toBe(true);
    const [session] = result.json['sessions'] as { key: string; sessionId: string }[];
    expect(session?.key).toBe('main');
    const payloads = JSON.parse(readFileSync(join(out, 'hooks', 'main.json'), 'utf8')) as { event: string }[];
    expect(payloads.map((p) => p.event)).toEqual(['Stop', 'SessionEnd']);
  });
});

/** The registry entries the command wrote below `out`. */
function entriesOf(out: string): { pid: number; status: string }[] {
  const dir = join(out, 'claude-home', 'sessions');
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as { pid: number; status: string });
}

/** True when the process runs, by the probe a reader of the registry uses: one of another user counts. */
function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}

describe('scenario S02: the live row outlives the command', () => {
  const s02 = (out: string, ...rest: string[]): string[] => ['scenario', '--id', 'S02', '--out', out, ...rest];

  // The caller of the command may end with it (Git Bash, `npm run`, `cmd /c`), so neither it nor the command is named.
  it('names the system process without --live-pids', async () => {
    const s = sandbox();
    const out = join(s.root, 'out');
    const result = await s.run(s02(out));
    expect(result.code, result.stderr).toBe(0);
    const system = process.platform === 'win32' ? 4 : 1;
    expect(entriesOf(out).map((entry) => entry.pid)).toEqual([system]);
    expect(runs(system)).toBe(true);
  });

  it('names the process of --live-pids instead', async () => {
    const s = sandbox();
    const out = join(s.root, 'out');
    const pid = runningPid();
    const result = await s.run(s02(out, '--live-pids', String(pid)));
    expect(result.code, result.stderr).toBe(0);
    expect(entriesOf(out).map((entry) => entry.pid)).toEqual([pid]);
  });
});

describe('scenario S25: the live rows need processes that outlive the command', () => {
  const s25 = (out: string, ...rest: string[]): string[] => ['scenario', '--id', 'S25', '--out', out, ...rest];

  it('names the two processes of --live-pids, neither itself nor its parent', async () => {
    const s = sandbox();
    const out = join(s.root, 'out');
    const pids = [runningPid(), runningPid()];
    const result = await s.run(s25(out, '--live-pids', pids.join(',')));
    expect(result.code, result.stderr).toBe(0);
    const named = entriesOf(out).map((entry) => entry.pid);
    expect(named).toHaveLength(4);
    expect(named).toEqual(expect.arrayContaining(pids));
    expect(named).not.toContain(process.pid);
    expect(named).not.toContain(process.ppid);
  });

  it('refuses without two processes of its own, and writes nothing', async () => {
    const s = sandbox();
    const out = join(s.root, 'out');
    const one = String(runningPid());
    for (const rest of [[], ['--live-pids', one], ['--live-pids', `${one},${one}`]]) {
      const result = await s.run(s25(out, ...rest));
      expect(result.code, rest.join(' ')).toBe(1);
      expect(result.stderr).toContain('--live-pids');
    }
    expect(existsSync(out)).toBe(false);
  });

  it.each([
    ['text', 'abc'],
    ['zero', '0'],
    ['an empty item', '1,'],
    ['a process that does not run', '2000000000'],
    ['the command itself', String(process.pid)],
  ])('refuses --live-pids with %s', async (_what, value) => {
    const s = sandbox();
    const out = join(s.root, 'out');
    const result = await s.run(s25(out, '--live-pids', value));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('--live-pids');
    expect(existsSync(out)).toBe(false);
  });
});

describe('big', () => {
  it('writes a transcript of the requested size with one huge line', async () => {
    const s = sandbox();
    const out = join(s.root, 'big', 'huge.jsonl');
    const result = await s.run(['big', '--out', out, '--mb', '2', '--huge-line-kb', '300']);
    expect(result.code, result.stderr).toBe(0);
    const size = statSync(out).size;
    expect(size).toBeGreaterThanOrEqual(2 * 1024 * 1024);
    expect(size).toBeLessThan(2 * 1024 * 1024 + 8 * 1024);
    const longest = readFileSync(out, 'utf8')
      .split('\n')
      .map((line) => Buffer.byteLength(line))
      .sort((a, b) => b - a);
    expect(longest[0]).toBe(300 * 1024);
    expect(longest[1]).toBeLessThan(4 * 1024);
    expect(result.json['out']).toBe(out);
  });
});
