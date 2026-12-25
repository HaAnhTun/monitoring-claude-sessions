// `scripts/plugin-flow.mjs` (ADR 0061, ADR 0076 decision 5) driven with a fake `claude` (fixtures/fake-claude-plugin.mjs) on a
// temp PATH and a small synthetic repository with a fake launcher: the argument list and the environment of every `claude` call,
// the skip exit code, and each way the flow must fail (content, size, licence, uninstall, files outside the install, a call of a
// package manager). These tests never start Claude Code and never look at the real home.
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { CLI_NAME } from '@mcs/shared';
import { skillFolder } from '@mcs/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as flowModule from '../../scripts/plugin-flow.mjs';

interface Io {
  env: Record<string, string | undefined>;
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
}

const { runPluginFlow } = flowModule as unknown as { runPluginFlow: (argv: string[], io: Io) => Promise<number> };

interface Call {
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
}

interface Summary {
  schema: string;
  exit: number;
  skipped: string | null;
  root: string;
  steps: { step: string; ok: boolean; detail: string }[];
}

interface Result {
  code: number;
  stdout: string;
  stderr: string;
  calls: Call[];
  summary: Summary;
  failed: string[];
  detail: string;
}

const FAKE = join(import.meta.dirname, 'fixtures', 'fake-claude-plugin.mjs');
const RUNTIME = resolve(import.meta.dirname, '..', '..');
const SKILL = basename(skillFolder());
const ID = 'agent-workspace@agent-workspace';
const windows = process.platform === 'win32';
const TIMEOUT = 90_000;

let root = '';
let source = '';
let bin = '';
let realHome = '';
let logFile = '';

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** The launcher of the synthetic skill: the output of each command as the real one prints it, no server. */
function launcherSource(version: string, extra: string): string {
  return [
    "import { execSync } from 'node:child_process';",
    'const [command] = process.argv.slice(2);',
    extra,
    `if (command === '--version') console.log('${CLI_NAME} ${version}');`,
    "if (command === 'status') console.log(JSON.stringify({ running: true }));",
    '',
  ].join('\n');
}

function makeSource(): void {
  source = join(root, 'source');
  const skill = join(source, 'skills', SKILL);
  write(
    join(source, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'agent-workspace', version: '9.9.9', description: 'Synthetic.' }),
  );
  write(
    join(source, '.claude-plugin', 'marketplace.json'),
    JSON.stringify({
      name: 'agent-workspace',
      owner: { name: 'synthetic' },
      plugins: [{ name: 'agent-workspace', source: `./skills/${SKILL}`, version: '9.9.9' }],
    }),
  );
  write(join(source, 'CLAUDE.md'), 'A development file that is no part of the plugin.\n');
  write(join(skill, 'SKILL.md'), `---\nname: ${SKILL}\ndescription: Synthetic.\n---\n\n# Test\n`);
  write(join(skill, 'scripts', 'caw.mjs'), launcherSource('9.9.9', ''));
  write(join(skill, 'scripts', 'mcs.mjs'), "import './caw.mjs';\n");
  write(join(skill, 'bundle', 'mcs-cli.mjs'), 'export const main = () => 0;\n');
  write(join(skill, 'config', 'defaults.json'), '{}\n');
  write(join(skill, 'runtime', 'defaults.json'), '{}\n');
}

/** The `.cmd` shim that npm writes for a script with a node shebang: it names `node.exe` before the script itself. */
const NPM_CMD_SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  '',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%',
  ')',
  '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\claude-fake.mjs" %*',
  '',
].join('\r\n');

/** A `claude` on a PATH of its own: an npm-style `.cmd` shim on Windows, a link to the script elsewhere. */
function makeClaude(): void {
  bin = join(root, 'bin');
  mkdirSync(bin);
  const script = join(bin, 'claude-fake.mjs');
  copyFileSync(FAKE, script);
  if (windows) write(join(bin, 'claude.cmd'), NPM_CMD_SHIM);
  else {
    write(script, `#!/usr/bin/env node\n${readFileSync(FAKE, 'utf8')}`);
    chmodSync(script, 0o755);
    symlinkSync(script, join(bin, 'claude'));
  }
}

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'mcs-pluginflow-test-')));
  realHome = join(root, 'real-home');
  logFile = join(root, 'claude.log');
  mkdirSync(realHome);
  writeFileSync(logFile, '');
  makeSource();
  makeClaude();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function flow(args: string[] = [], plan: object = {}, path: string = bin): Promise<Result> {
  let stdout = '';
  let stderr = '';
  const summaryFile = join(root, 'summary.json');
  const code = await runPluginFlow(['--source', source, '--summary-json', summaryFile, ...args], {
    env: {
      PATH: path,
      SystemRoot: process.env['SystemRoot'],
      HOME: realHome,
      USERPROFILE: realHome,
      CLAUDE_CONFIG_DIR: join(realHome, '.claude'),
      MCS_HOME: join(realHome, '.mcs'),
      FAKE_CLAUDE_LOG: logFile,
      FAKE_CLAUDE_PLAN: JSON.stringify(plan),
    },
    stdout: { write: (text) => (stdout += text) },
    stderr: { write: (text) => (stderr += text) },
  });
  const calls = readFileSync(logFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Call);
  const summary = JSON.parse(readFileSync(summaryFile, 'utf8')) as Summary;
  const bad = summary.steps.filter((step) => !step.ok);
  return {
    code,
    stdout,
    stderr,
    calls,
    summary,
    failed: bad.map((step) => step.step),
    detail: bad.map((step) => step.detail).join('\n'),
  };
}

function below(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

describe('plugin-flow', () => {
  it(
    'runs every step in order with the exact claude argument lists and exits 0',
    async () => {
      const run = await flow();
      expect(run.failed, run.detail + run.stderr).toEqual([]);
      expect(run.code).toBe(0);
      expect(run.summary).toMatchObject({ schema: 'mcs.plugin-flow/1', exit: 0, skipped: null });
      const work = run.summary.root;
      expect(run.calls.map((call) => call.args)).toEqual([
        ['--version'],
        ['plugin', '--help'],
        ['plugin', 'validate', '--strict', join(source, '.claude-plugin', 'marketplace.json')],
        ['plugin', 'validate', '--strict', join(work, 'stage')],
        ['plugin', 'validate', '--strict', join(work, 'stage', '.claude-plugin', 'plugin.json')],
        ['plugin', 'validate', '--strict', join(work, 'skill-stage', '.claude')],
        ['plugin', 'marketplace', 'add', source, '--scope', 'user', '--json'],
        ['plugin', 'install', ID, '--scope', 'user', '-y', '--json'],
        ['plugin', 'list', '--json'],
        ['plugin', 'details', 'agent-workspace'],
        ['plugin', 'uninstall', ID, '--scope', 'user', '--json'],
        ['plugin', 'list', '--json'],
      ]);
      expect(run.summary.steps.map((step) => step.step)).toEqual([
        'claude-version',
        'validate',
        'marketplace-add',
        'install',
        'installed-folder',
        'launcher',
        'details',
        'uninstall',
        'temp-roots',
        'no-npm',
      ]);
      // without --keep nothing is left behind
      expect(existsSync(work)).toBe(false);
    },
    TIMEOUT,
  );

  it(
    'gives every claude call temp roots and the two disabling variables, never a path under the real home',
    async () => {
      const run = await flow(['--keep']);
      expect(run.code, run.detail).toBe(0);
      const work = run.summary.root;
      try {
        expect(existsSync(join(work, 'claude-config'))).toBe(true);
        for (const call of run.calls) {
          for (const name of ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'MCS_HOME', 'APPDATA', 'LOCALAPPDATA']) {
            const value = call.env[name];
            expect(value !== undefined && below(value, work), `${name} of ${call.args.join(' ')}`).toBe(true);
          }
          expect(call.env['DISABLE_AUTOUPDATER']).toBe('1');
          expect(call.env['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC']).toBe('1');
          expect(call.env['MCS_HOOK_DISABLE']).toBe('1');
          expect(below(call.cwd, work)).toBe(true);
          for (const value of [...call.args, ...Object.values(call.env)]) {
            expect(value?.includes(realHome), `${call.args.join(' ')}: ${String(value)}`).toBe(false);
          }
        }
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
    TIMEOUT,
  );

  it(
    'exits 77 with the reason when claude is missing',
    async () => {
      const empty = join(root, 'empty');
      mkdirSync(empty);
      const run = await flow([], {}, empty);
      expect(run.code).toBe(77);
      expect(run.summary.skipped).toMatch(/claude was not found/);
      expect(run.stdout).toMatch(/SKIPPED.*claude was not found/);
      expect(run.calls).toEqual([]);
      const named = await flow(['--claude', join(root, 'nowhere', 'claude')]);
      expect(named.code).toBe(77);
    },
    TIMEOUT,
  );

  it(
    'exits 77 when claude has no plugin command',
    async () => {
      const run = await flow([], { noPlugin: true });
      expect(run.code).toBe(77);
      expect(run.summary.skipped).toMatch(/no plugin command/);
      expect(run.calls.map((call) => call.args)).toEqual([['--version'], ['plugin', '--help']]);
    },
    TIMEOUT,
  );

  it(
    'stops at a failing validation and installs nothing',
    async () => {
      const run = await flow([], { exit: { validate: 1 } });
      expect(run.code).toBe(1);
      expect(run.failed).toEqual(['validate']);
      expect(run.calls.some((call) => call.args.includes('install'))).toBe(false);
    },
    TIMEOUT,
  );

  it(
    'fails on a failing install',
    async () => {
      const run = await flow([], { exit: { install: 1 } });
      expect(run.code).toBe(1);
      expect(run.failed).toEqual(['install']);
      expect(run.detail).toContain('install refused by the plan');
    },
    TIMEOUT,
  );

  it.each([
    ['node_modules', 'node_modules/left-pad/index.js'],
    ['.git', '.git/HEAD'],
    ['docs', 'docs/guide.md'],
    ['runtime/package.json', 'runtime/package.json'],
  ])(
    'fails when the installed folder holds %s',
    async (name, path) => {
      const run = await flow([], { plant: [{ in: 'cache', path }] });
      expect(run.code).toBe(1);
      expect(run.failed).toEqual(['installed-folder']);
      expect(run.detail).toContain(name);
    },
    TIMEOUT,
  );

  it(
    'fails when a file the skill needs is missing',
    async () => {
      rmSync(join(source, 'skills', SKILL, 'runtime', 'defaults.json'));
      const run = await flow();
      expect(run.code).toBe(1);
      expect(run.failed).toEqual(['installed-folder']);
      expect(run.detail).toContain('runtime/defaults.json');
    },
    TIMEOUT,
  );

  it(
    'fails when the installed folder is over the size budget',
    async () => {
      const plant = [{ in: 'cache', path: 'bundle/big.bin', bytes: 2 * 1024 * 1024 }];
      const over = await flow(['--max-mb', '1'], { plant });
      expect(over.code).toBe(1);
      expect(over.failed).toEqual(['installed-folder']);
      expect(over.detail).toMatch(/over the budget of 1 MB/);
      writeFileSync(logFile, '');
      const within = await flow(['--max-mb', '3'], { plant });
      expect(within.failed, within.detail).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    // 15 MB by the owner on 2026-12-26 (ADR 0076): CLI, server, web and two native terminal builds weigh 12.8 MB
    'has a default budget of 15 MB',
    async () => {
      const plant = [{ in: 'cache', path: 'bundle/big.bin', bytes: 15 * 1024 * 1024 + 1 }];
      const run = await flow([], { plant });
      expect(run.failed).toEqual(['installed-folder']);
      expect(run.detail).toMatch(/over the budget of 15 MB/);
    },
    TIMEOUT,
  );

  it(
    'needs LICENSE.txt only with --release',
    async () => {
      const release = await flow(['--release']);
      expect(release.code).toBe(1);
      expect(release.failed).toEqual(['installed-folder']);
      expect(release.detail).toContain('LICENSE.txt');
      writeFileSync(logFile, '');
      write(join(source, 'skills', SKILL, 'LICENSE.txt'), 'Synthetic licence.\n');
      const licensed = await flow(['--release']);
      expect(licensed.code, licensed.detail).toBe(0);
    },
    TIMEOUT,
  );

  it(
    'fails when the launcher of the installed copy reports another version',
    async () => {
      write(join(source, 'skills', SKILL, 'scripts', 'caw.mjs'), launcherSource('1.0.0', ''));
      const run = await flow();
      expect(run.code).toBe(1);
      expect(run.failed).toEqual(['launcher']);
      expect(run.detail).toContain(`${CLI_NAME} 1.0.0`);
    },
    TIMEOUT,
  );

  it(
    'fails when the uninstall leaves the plugin listed',
    async () => {
      const run = await flow([], { keepListed: true });
      expect(run.code).toBe(1);
      expect(run.failed).toEqual(['uninstall']);
      expect(run.detail).toContain(ID);
    },
    TIMEOUT,
  );

  it(
    'fails when the plugin details list no skill',
    async () => {
      const run = await flow([], { details: 'Component inventory\n  Skills (0)' });
      expect(run.code).toBe(1);
      expect(run.failed).toEqual(['details']);
    },
    TIMEOUT,
  );

  it.each([
    ['home', 'planted.txt', 'home/planted.txt'],
    ['config', 'projects/planted.jsonl', 'claude-config/projects/planted.jsonl'],
    ['root', 'elsewhere/planted.txt', 'elsewhere/planted.txt'],
  ])(
    'detects a file planted outside the expected install (%s)',
    async (area, path, reported) => {
      const run = await flow([], { plant: [{ in: area, path }] });
      expect(run.code).toBe(1);
      expect(run.failed).toEqual(['temp-roots']);
      expect(run.detail).toContain(reported);
    },
    TIMEOUT,
  );

  it(
    'fails through the tripwire when the installed launcher calls npm',
    async () => {
      const call = "if (command === 'verify') { try { execSync('npm --version', { stdio: 'ignore' }); } catch {} }";
      write(join(source, 'skills', SKILL, 'scripts', 'caw.mjs'), launcherSource('9.9.9', call));
      const run = await flow();
      expect(run.code).toBe(1);
      expect(run.failed).toEqual(['no-npm']);
      expect(run.detail).toContain('npm --version');
    },
    TIMEOUT,
  );

  it('refuses an unknown argument and a budget that is no number with exit 2', async () => {
    for (const argv of [['--nope'], ['--max-mb', 'many'], ['--source']]) {
      let stderr = '';
      const code = await runPluginFlow(argv, {
        env: {},
        stdout: { write: () => true },
        stderr: { write: (text) => (stderr += text) },
      });
      expect(code, argv.join(' ')).toBe(2);
      expect(stderr).toContain('usage:');
    }
  });

  it('is the plugin:test script of the runtime package', () => {
    const manifest = JSON.parse(readFileSync(join(RUNTIME, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(manifest.scripts['plugin:test']).toBe('node scripts/plugin-flow.mjs');
  });
});
