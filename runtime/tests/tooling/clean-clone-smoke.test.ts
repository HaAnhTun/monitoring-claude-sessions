// `scripts/clean-clone-smoke.mjs` (ADR 0076 decision 4) driven with a fake skill folder: a launcher stub that answers the
// lifecycle commands and can be told to misbehave. The fake repository is a temp git repository, so the clone, the three layouts,
// the tripwire, the leftover checks and the summary are proven without the product. Every folder is a temp folder, every port is
// in 18850-18899.
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

import { skillFolder } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as smokeModule from '../../scripts/clean-clone-smoke.mjs';

interface Io {
  env: NodeJS.ProcessEnv;
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
  repo: string;
}
interface Gate {
  name: string;
  result: string;
  ms: number;
}
interface Summary {
  schema: string;
  result: string;
  gates: Gate[];
  failedGate: string | null;
  tail: string[];
}
interface Call {
  launcher: string;
  args: string[];
  pid?: number;
}

const smoke = smokeModule as unknown as {
  LAYOUTS: readonly string[];
  LAYOUT_STEPS: readonly string[];
  runCleanCloneSmoke: (argv: string[], io: Io) => Promise<number>;
};

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const SKILL = basename(skillFolder());
const VERSION = '9.8.7';
const gitInstalled = spawnSync('git', ['--version']).status === 0;

/** The stub launcher. `FAKE_SMOKE_FAULT` names the one thing it does wrong. */
const LAUNCHER = `
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const [command] = argv;
const fault = process.env.FAKE_SMOKE_FAULT;
const self = fileURLToPath(import.meta.url);
const value = (flag) => argv[argv.indexOf(flag) + 1];
const log = (extra) =>
  appendFileSync(process.env.FAKE_SMOKE_LOG, JSON.stringify({ launcher: self, args: argv, ...extra }) + '\\n');
const state = () => join(value('--repo'), 'fake-state.json');
const read = () => JSON.parse(readFileSync(state(), 'utf8'));

if (command === '--version') {
  log();
  console.log('mcs ${VERSION}');
} else if (command === 'init') {
  log();
  writeFileSync(state(), JSON.stringify({ port: Number(value('--port')) }));
} else if (command === 'start') {
  if (fault === 'npm') spawnSync('npm install left-pad', { shell: true });
  const { port } = read();
  const server = spawn(process.execPath, [join(self, '..', 'server.mjs'), String(port), fault ?? ''], {
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  server.stdout.once('data', () => {
    writeFileSync(state(), JSON.stringify({ port, pid: server.pid }));
    log({ pid: server.pid });
    console.log('started: http://127.0.0.1:' + port + ' (pid ' + server.pid + ')');
    server.stdout.destroy();
    server.unref();
  });
} else if (command === 'status' && fault === 'leaky-status') {
  log();
  // like the real status: JSON with an absolute path, then the same paths as a plain message would name them
  const paths = [join(value('--repo'), 'state.json'), process.env.FAKE_SMOKE_HOME];
  console.log(JSON.stringify({ state_file: paths[0], home: paths[1] }, null, 2));
  for (const path of paths) console.log(path + ' ' + path.replaceAll(String.fromCharCode(92), '/'));
  process.exit(1);
} else if (command === 'status') {
  log();
  console.log(JSON.stringify({ running: true }));
} else if (command === 'stop') {
  log();
  const { port, pid } = read();
  if (fault === 'leftover-process') {
    // the port is freed, the process stays
    await new Promise((done) => {
      request({ host: '127.0.0.1', port, path: '/quiet', agent: false }, (res) => res.resume().on('end', done)).end();
    });
  } else if (fault !== 'leftover-port') process.kill(pid);
} else if (command === 'hooks' && fault === 'writes-settings') {
  log();
  mkdirSync(join(value('--settings-file'), '..'), { recursive: true });
  writeFileSync(value('--settings-file'), '{}');
} else if (command === 'doctor' && fault === 'doctor') {
  log();
  console.error('[error] fake.check: the fake doctor failed');
  process.exit(1);
} else log();
`;

const SERVER = `
import { createServer } from 'node:http';

const [port, fault] = process.argv.slice(2);
const server = createServer((req, res) => {
  if (req.url === '/quiet') {
    res.writeHead(200, { connection: 'close' }).end();
    server.close();
    setInterval(() => undefined, 1000);
    return;
  }
  if (fault === 'no-index') return void res.writeHead(404, { connection: 'close' }).end();
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' }).end('<!doctype html><title>x</title>');
});
server.listen(Number(port), '127.0.0.1', () => process.stdout.write('ready\\n'));
`;

const HOOK = `
if (process.argv.includes('--version') && process.env.FAKE_SMOKE_FAULT !== 'silent-hook') console.log('${VERSION}');
`;

let roots: string[] = [];
let logs: string[] = [];

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function calls(log: string): Call[] {
  if (!existsSync(log)) return [];
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Call);
}

afterEach(() => {
  // a failed assertion must not leave a fake server behind
  for (const log of logs) {
    for (const { pid } of calls(log)) if (pid !== undefined && alive(pid)) process.kill(pid);
  }
  logs = [];
  for (const dir of roots) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  roots = [];
});

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function git(cwd: string, args: string[]): string {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
  const result = spawnSync('git', [...identity, ...args], { cwd, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

/** A fake repository: the real installer and a skill folder around the stubs; committed when git is there. */
function fakeRepo(): { root: string; repo: string; log: string } {
  const root = mkdtempSync(join(tmpdir(), 'mcs-cleanclone-test-'));
  roots.push(root);
  const repo = join(root, 'repo');
  const skill = join(repo, 'skills', SKILL);
  write(join(skill, 'SKILL.md'), `---\nname: ${SKILL}\ndescription: FIXTURE\n---\n`);
  write(join(skill, 'scripts', 'caw.mjs'), LAUNCHER);
  write(join(skill, 'scripts', 'server.mjs'), SERVER);
  write(join(skill, 'scripts', 'mcs-hook.mjs'), HOOK);
  write(join(repo, '.claude-plugin', 'plugin.json'), `${JSON.stringify({ name: 'x', version: VERSION })}\n`);
  copyFileSync(join(REPO, 'install.mjs'), join(repo, 'install.mjs'));
  if (gitInstalled) {
    git(repo, ['init', '-q']);
    git(repo, ['add', '.']);
    git(repo, ['commit', '-q', '-m', 'init']);
  }
  const log = join(root, 'calls.log');
  logs.push(log);
  return { root, repo, log };
}

async function run(
  fake: { root: string; repo: string; log: string },
  args: string[],
  fault?: string,
): Promise<{ code: number; stdout: string; stderr: string; summary: () => Summary }> {
  let stdout = '';
  let stderr = '';
  const summaryFile = join(fake.root, 'summary.json');
  const env: NodeJS.ProcessEnv = { ...process.env, FAKE_SMOKE_LOG: fake.log };
  if (fault !== undefined) env['FAKE_SMOKE_FAULT'] = fault;
  const code = await smoke.runCleanCloneSmoke([...args, '--summary-json', summaryFile], {
    env,
    stdout: { write: (t: string) => (stdout += t) },
    stderr: { write: (t: string) => (stderr += t) },
    repo: fake.repo,
  });
  return { code, stdout, stderr, summary: () => JSON.parse(readFileSync(summaryFile, 'utf8')) as Summary };
}

/** One run of the checkout layout on the tree as it is: the quickest way to one misbehaving stub. */
function faulty(fault: string) {
  const fake = fakeRepo();
  return run(fake, ['--source', fake.repo, '--layouts', 'clone'], fault).then((result) => ({ ...result, fake }));
}

const failedOf = (summary: Summary) => summary.gates.filter((g) => g.result === 'fail').map((g) => g.name);

describe.runIf(gitInstalled)('clean-clone smoke from a git ref', () => {
  it('drives the clone, the install and the cache layout and writes an mcs.ci-run/1 summary', async () => {
    const fake = fakeRepo();
    const result = await run(fake, ['--ref', 'HEAD']);
    expect(result.code, `${result.stdout}${result.stderr}`).toBe(0);

    const all = calls(fake.log);
    const launchers = [...new Set(all.map((c) => c.launcher.replaceAll('\\', '/')))];
    expect(launchers).toHaveLength(3);
    const [clone, install, cache] = launchers as [string, string, string];
    expect(clone).toContain(`/tree/skills/${SKILL}/scripts/caw.mjs`);
    expect(clone.startsWith(fake.repo.replaceAll('\\', '/'))).toBe(false);
    expect(install).toContain(`/install/skills/${SKILL}/scripts/caw.mjs`);
    expect(cache).toContain(`/plugin cache/session-monitor/session-monitor/${VERSION}/scripts/caw.mjs`);

    const commands = all.filter((c) => c.launcher.replaceAll('\\', '/') === cache).map((c) => c.args[0]);
    expect(commands).toEqual(['--version', 'init', 'start', 'verify', 'status', 'doctor', 'hooks', 'stop']);
    const hooks = all.find((c) => c.args[0] === 'hooks')!.args;
    expect(hooks.slice(0, 2)).toEqual(['hooks', 'install']);
    expect(hooks).toContain('--dry-run');
    expect(hooks).toContain('--settings-file');

    for (const call of all.filter((c) => c.args[0] === 'init')) {
      const port = Number(call.args[call.args.indexOf('--port') + 1]);
      expect(port).toBeGreaterThanOrEqual(18850);
      expect(port).toBeLessThanOrEqual(18899);
    }
    for (const { pid } of all) if (pid !== undefined) expect(alive(pid), `pid ${String(pid)}`).toBe(false);

    const summary = result.summary();
    expect(summary.schema).toBe('mcs.ci-run/1');
    expect(summary.result).toBe('pass');
    expect(summary.failedGate).toBeNull();
    expect(summary.tail).toEqual([]);
    expect(summary.gates.map((g) => g.name)).toEqual([
      'source',
      ...smoke.LAYOUTS.flatMap((layout) => smoke.LAYOUT_STEPS.map((step) => `${layout}/${step}`)),
    ]);
    for (const gate of summary.gates) {
      expect(gate.result, gate.name).toBe('pass');
      expect(Number.isInteger(gate.ms)).toBe(true);
    }
  }, 120_000);

  it('clones the ref, so uncommitted changes of the source do not count; --source takes the tree as it is', async () => {
    const fake = fakeRepo();
    write(join(fake.repo, 'skills', SKILL, 'scripts', 'caw.mjs'), 'process.exit(7);\n');
    const fromRef = await run(fake, ['--layouts', 'clone']);
    expect(fromRef.code, fromRef.stdout).toBe(0);

    const asIs = await run(fake, ['--source', fake.repo, '--layouts', 'clone']);
    expect(asIs.code).toBe(1);
    expect(asIs.summary().failedGate).toBe('clone/version');
  }, 60_000);

  it('an unknown ref fails the source gate and runs no layout', async () => {
    const fake = fakeRepo();
    const result = await run(fake, ['--ref', 'no-such-ref']);
    expect(result.code).toBe(1);
    const summary = result.summary();
    expect(summary.failedGate).toBe('source');
    expect(summary.gates.slice(1).every((g) => g.result === 'not-run')).toBe(true);
    expect(calls(fake.log)).toEqual([]);
  });
});

describe('clean-clone smoke, what fails a run', () => {
  it('an npm call inside the launcher hits the tripwire', async () => {
    const result = await faulty('npm');
    expect(result.code).toBe(1);
    const summary = result.summary();
    expect(failedOf(summary)).toEqual(['clone/no-npm']);
    expect(summary.tail.join('\n')).toContain('npm install left-pad');
  }, 60_000);

  it('a server that survives stop with its port open', async () => {
    const result = await faulty('leftover-port');
    expect(result.code).toBe(1);
    expect(failedOf(result.summary())).toContain('clone/port-closed');
    for (const { pid } of calls(result.fake.log)) if (pid !== undefined) expect(alive(pid)).toBe(false);
  }, 60_000);

  it('a process that stays after stop although its port is closed, and ends it', async () => {
    const result = await faulty('leftover-process');
    expect(result.code).toBe(1);
    expect(failedOf(result.summary())).toEqual(['clone/process-gone']);
    const pids = calls(result.fake.log).flatMap((c) => (c.pid === undefined ? [] : [c.pid]));
    expect(pids).toHaveLength(1);
    await expect.poll(() => alive(pids[0]!)).toBe(false);
  }, 60_000);

  it.each([
    ['writes-settings', 'clone/hooks-dry-run'],
    ['no-index', 'clone/web-index'],
    ['silent-hook', 'clone/hook-stub'],
    ['doctor', 'clone/doctor'],
  ])(
    '%s fails %s and nothing else',
    async (fault, gate) => {
      const result = await faulty(fault);
      expect(result.code).toBe(1);
      expect(failedOf(result.summary())).toEqual([gate]);
      expect(result.summary().failedGate).toBe(gate);
      expect(result.stdout).toContain(`${gate.split('/')[1]!}: FAIL`);
    },
    60_000,
  );

  it('the summary names neither the temp root nor the home folder, also in output that is JSON', async () => {
    const fake = fakeRepo();
    process.env['FAKE_SMOKE_HOME'] = homedir();
    let result;
    try {
      result = await run(fake, ['--source', fake.repo, '--layouts', 'clone'], 'leaky-status');
    } finally {
      delete process.env['FAKE_SMOKE_HOME'];
    }
    expect(result.code).toBe(1);
    const summary = result.summary();
    expect(failedOf(summary)).toEqual(['clone/status']);
    const tail = summary.tail.join('\n');
    expect(tail).toContain('"state_file": "<work>');
    expect(tail).toContain('"home": "<home>"');
    for (const root of [tmpdir(), realpathSync.native(tmpdir()), homedir()]) {
      for (const form of [root, root.replaceAll('\\', '/'), JSON.stringify(root).slice(1, -1)]) {
        expect(tail).not.toContain(form);
      }
    }
  }, 60_000);

  it('a layout whose setup fails marks its later steps as not run and the other layouts still run', async () => {
    const fake = fakeRepo();
    write(join(fake.repo, 'install.mjs'), "console.error('boom: no install'); process.exit(1);\n");
    const result = await run(fake, ['--source', fake.repo, '--layouts', 'install,cache']);
    expect(result.code).toBe(1);
    const summary = result.summary();
    expect(failedOf(summary)).toEqual(['install/setup']);
    expect(summary.tail.join('\n')).toContain('boom: no install');
    expect(summary.gates.find((g) => g.name === 'install/version')!.result).toBe('not-run');
    expect(summary.gates.find((g) => g.name === 'cache/process-gone')!.result).toBe('pass');
  }, 60_000);

  it.each([
    [['--port-base', '18849']],
    [['--port-base', '18900']],
    [['--layouts', 'clone,elsewhere']],
    [['--ref', 'HEAD', '--source', '.']],
    [['--ref']],
    [['--nonsense']],
  ])('refuses %j with exit 2 and starts nothing', async (args) => {
    const fake = fakeRepo();
    let stderr = '';
    const code = await smoke.runCleanCloneSmoke(args, {
      env: { ...process.env, FAKE_SMOKE_LOG: fake.log },
      stdout: { write: () => true },
      stderr: { write: (t: string) => (stderr += t) },
      repo: fake.repo,
    });
    expect(code).toBe(2);
    expect(stderr).toContain('usage:');
    expect(calls(fake.log)).toEqual([]);
  });

  it('--port-base moves the first port that is tried', async () => {
    const fake = fakeRepo();
    const result = await run(fake, ['--source', fake.repo, '--layouts', 'clone', '--port-base', '18880']);
    expect(result.code, result.stdout).toBe(0);
    const init = calls(fake.log).find((c) => c.args[0] === 'init')!.args;
    expect(Number(init[init.indexOf('--port') + 1])).toBeGreaterThanOrEqual(18880);
  }, 60_000);
});
