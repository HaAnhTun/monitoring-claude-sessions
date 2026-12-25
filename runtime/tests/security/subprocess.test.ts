// SEC-19, SEC-20 and SEC-21 (05 sections 5.3 S-PROC and 5.6): the rules of a child process, through the one helper that starts
// short-lived children and the builder of the arguments of a `claude` child, plus a scan of every production source for a
// shell. A terminal session of the app is not such a child: it is a session of the person, which the hooks must see
// (`engine/src/terminal/env.ts`), so it is not held to SEC-21.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DISABLE_ALL_HOOKS_SETTINGS,
  claudeArgsWithoutHooks,
  execFileText,
  type ChildKind,
  type ChildSpec,
} from '@mcs/engine';
import { CANARY, useTempDirs } from '@mcs/testkit';
import { describe, expect, it, vi } from 'vitest';

const makeTemp = useTempDirs();

const RUNTIME_DIR = fileURLToPath(new URL('../../', import.meta.url));

function node(script: string, args: readonly string[] = [], extra: Partial<ChildSpec> = {}): ChildSpec {
  return {
    kind: 'node',
    file: process.execPath,
    args: ['-e', script, ...(args.length === 0 ? [] : ['--', ...args])],
    timeoutMs: 30_000,
    maxOutputBytes: 1_048_576,
    encoding: 'utf8',
    ...extra,
  };
}

const PRINT_ARGV = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))';
const PRINT_ENV = 'process.stdout.write(JSON.stringify(process.env))';

async function childEnvOf(kind: ChildKind): Promise<Record<string, string>> {
  const result = await execFileText(node(PRINT_ENV, [], { kind }));
  expect(result.error, result.stderr).toBeNull();
  return JSON.parse(result.stdout) as Record<string, string>;
}

/** The names a child may see: the allow-list, the recursion guard, and what the operating system layer adds by itself. */
const ALLOWED = new Set(
  [
    ...['PATH', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG', 'CAW_HOOK_DISABLE', 'MCS_HOOK_DISABLE'],
    // libuv gives every Windows child these when the caller leaves them out
    ...(process.platform === 'win32'
      ? ['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'SYSTEMDRIVE', 'USERDOMAIN', 'USERNAME', 'WINDIR']
      : // the C locale of the helper; macOS adds the text encoding
        ['LC_ALL', '__CF_USER_TEXT_ENCODING']),
  ].map((name) => name.toUpperCase()),
);

describe('the rules of a child process (SEC-19)', () => {
  it('passes arguments with spaces, quotes and shell metacharacters to the child verbatim', async () => {
    const args = [
      'two words',
      '"double"',
      "'single'",
      'a & echo INJECTED',
      'b | more',
      'c; exit 7',
      '$(echo INJECTED)',
      '`echo INJECTED`',
      '%PATH%',
      '!PATH!',
      '^&',
      '> out.txt',
      'trailing\\',
      '',
      'line\nbreak',
    ];
    const result = await execFileText(node(PRINT_ARGV, args));
    expect(result).toMatchObject({ ok: true, code: 0, stderr: '' });
    expect(JSON.parse(result.stdout)).toEqual(args);
  });

  it.runIf(process.platform === 'win32')('answers a .cmd file with SPAWN_FAILED and never throws', async () => {
    const dir = makeTemp('sec-cmd').path;
    const file = join(dir, 'tool.cmd');
    writeFileSync(file, '@echo off\r\necho RAN> "%~dp0ran.txt"\r\n');
    const result = await execFileText({ ...node(''), file, args: [] });
    expect(result).toMatchObject({ ok: false, code: null, error: 'SPAWN_FAILED', stdout: '' });
    // the script never ran
    expect(existsSync(join(dir, 'ran.txt'))).toBe(false);
  });

  it('kills a child at its timeout and a child that writes past its output cap', async () => {
    const hang = 'setInterval(() => {}, 1000)';
    const slow = await execFileText(node(hang, [], { timeoutMs: 500 }));
    expect(slow).toMatchObject({ ok: false, code: null, error: 'TIMEOUT' });

    const flood = `process.stdout.write('x'.repeat(100000)); ${hang}`;
    const loud = await execFileText(node(flood, [], { maxOutputBytes: 1000 }));
    expect(loud).toMatchObject({ ok: false, code: null, error: 'OUTPUT_LIMIT', truncated: true });
    expect(loud.stdout.length).toBe(1000);
  });
});

describe('the environment of a child (SEC-19, SEC-20)', () => {
  const foreign = {
    GIT_DIR: 'FIXTURE/.git',
    GIT_WORK_TREE: 'FIXTURE',
    GIT_INDEX_FILE: 'FIXTURE/index',
    NODE_OPTIONS: '--no-warnings',
    ANTHROPIC_API_KEY: CANARY.key,
    CLAUDE_CODE_MESSAGING_TOKEN: CANARY.envToken,
    FIXTURE_FOREIGN: 'leaks',
  };

  function stubForeign(): void {
    for (const [name, value] of Object.entries(foreign)) vi.stubEnv(name, value);
  }

  it('is the allow-list and nothing else of the parent', async () => {
    stubForeign();
    const env = await childEnvOf('node');
    expect(Object.keys(env).filter((name) => !ALLOWED.has(name.toUpperCase()))).toEqual([]);
    expect(env['CAW_HOOK_DISABLE']).toBe('1');
    expect(env['MCS_HOOK_DISABLE']).toBe('1');
    expect(JSON.stringify(env)).not.toContain('FIXTURE-CANARY');
  });

  it('gives git no prompt, no optional lock and no GIT_DIR', async () => {
    stubForeign();
    const env = await childEnvOf('git');
    expect(env['GIT_OPTIONAL_LOCKS']).toBe('0');
    expect(env['GIT_TERMINAL_PROMPT']).toBe('0');
    // the two switches and no other GIT_ name: no GIT_DIR, GIT_WORK_TREE or GIT_INDEX_FILE of the parent
    const gitNames = Object.keys(env).filter((name) => name.startsWith('GIT_'));
    expect(gitNames.sort()).toEqual(['GIT_OPTIONAL_LOCKS', 'GIT_TERMINAL_PROMPT']);
  });
});

describe('a claude child of the monitor (SEC-21)', () => {
  it('is started with every hook turned off and with both hook switches set to 1', () => {
    const launch = claudeArgsWithoutHooks(['-p', 'FIXTURE prompt']);
    expect(launch.args).toEqual(['--settings', DISABLE_ALL_HOOKS_SETTINGS, '-p', 'FIXTURE prompt']);
    expect(JSON.parse(DISABLE_ALL_HOOKS_SETTINGS)).toEqual({ disableAllHooks: true });
    expect(launch.env).toEqual({ CAW_HOOK_DISABLE: '1', MCS_HOOK_DISABLE: '1' });
  });
});

/** Every production source of the packages: tests are left out, they spell the forbidden option to prove it is refused. */
function productionSources(): string[] {
  const packages = join(RUNTIME_DIR, 'packages');
  return readdirSync(packages).flatMap((name) => {
    const src = join(packages, name, 'src');
    return readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.[cm]?[jt]sx?$/.test(file) && !/\.test\.[cm]?[jt]sx?$/.test(file))
      .map((file) => join(src, file));
  });
}

/** A `shell:` option that is anything but `false` where a process is started; `shell: true` anywhere. */
const SHELL_TRUE = /\bshell["']?\s*:\s*(?:true\b|["'`])/;
const STARTS_PROCESSES = "from 'node:child_process'";
const SHELL_OTHER = /\bshell\s*:(?!\s*false\b)/;

describe('no shell anywhere (SEC-19)', () => {
  it('finds no shell option in any production source', () => {
    const sources = productionSources();
    expect(sources.length).toBeGreaterThan(300);
    const offenders = sources.filter((file) => {
      // comment lines may name the rule
      const code = readFileSync(file, 'utf8').replace(/^\s*(?:\/\/|\/?\*).*$/gm, '');
      return SHELL_TRUE.test(code) || (code.includes(STARTS_PROCESSES) && SHELL_OTHER.test(code));
    });
    expect(offenders).toEqual([]);
  });
});
