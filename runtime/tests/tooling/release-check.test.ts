// `scripts/release-check.mjs` (ADR 0076 decision 1): the release steps and the honest report. Driven in a throw-away
// repository with a stub npm and stub scripts; only `git` is real. No real release step is ever started.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const RUNTIME = join(import.meta.dirname, '..', '..');
const REPO = join(RUNTIME, '..');

/** The step ids, in the order of the release (ADR 0076 decision 1). */
const STEPS = [
  'git-clean',
  'ci-strict',
  'schemas-strict',
  'coverage',
  'stress',
  'slow',
  'e2e',
  'docs-check',
  'check-text',
  'check-docs',
  'bundle-check',
  'scan-tree',
  'scan-history',
  'clean-clone-smoke',
  'plugin-install',
  'docker-matrix',
  'audit-prod',
  'install-reproducible',
];
const OPT_IN = ['docker-matrix', 'install-reproducible'];
const NPM_SCRIPTS = [
  'ci',
  'schemas:check',
  'test:coverage',
  'test:stress',
  'test:slow',
  'test:e2e',
  'docs:check',
  'check:text',
  'check:docs',
  'bundle:check',
  'scan:private',
  'docker:posix',
  'audit:prod',
];
const BUILD_OUTPUTS = [
  '.mcs-build.json',
  'packages/cli/dist/main.js',
  'packages/cli/dist/hook.js',
  'packages/server/dist/boot.js',
];

let base = '';
let root = '';
let runtime = '';
let logFile = '';
let fakeBin = '';

function put(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function git(...args: string[]): void {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
}

/** Logs `<name> <args>`; exits with the code of `STUB_CODES[<name> <first two args>]`, then `[<name> <first arg>]`. */
function stubSource(name: string): string {
  return [
    "import { appendFileSync } from 'node:fs';",
    'const args = process.argv.slice(2);',
    `appendFileSync(process.env.STUB_LOG, ['${name}', ...args].join(' ') + '\\n');`,
    "const codes = JSON.parse(process.env.STUB_CODES ?? '{}');",
    `const keys = [['${name}', ...args.slice(0, 2)].join(' '), ['${name}', ...args.slice(0, 1)].join(' '), '${name}'];`,
    'process.exit(codes[keys.find((key) => key in codes)] ?? 0);',
    '',
  ].join('\n');
}

function writePackage(scripts: readonly string[]): void {
  put(join(runtime, 'package.json'), JSON.stringify({ scripts: Object.fromEntries(scripts.map((s) => [s, 'x'])) }));
}

let template = '';

/** One committed repository, copied for every test. */
beforeAll(() => {
  template = mkdtempSync(join(tmpdir(), 'mcs-release-template-'));
  root = template;
  runtime = join(root, 'runtime');
  for (const name of ['release-check.mjs', 'lib.mjs', 'git-scan.mjs']) {
    mkdirSync(join(runtime, 'scripts'), { recursive: true });
    cpSync(join(RUNTIME, 'scripts', name), join(runtime, 'scripts', name));
  }
  for (const name of ['clean-clone-smoke', 'plugin-flow']) {
    put(join(runtime, 'scripts', `${name}.mjs`), stubSource(name));
  }
  put(join(root, '.gitignore'), ['dist/', '.mcs-build.json', ''].join('\n'));
  writePackage(NPM_SCRIPTS);
  git('init', '--quiet');
  git('add', '-A');
  git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture');
});

afterAll(() => {
  rmSync(template, { recursive: true, force: true });
});

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'mcs-release-'));
  root = join(base, 'repo');
  runtime = join(root, 'runtime');
  cpSync(template, root, { recursive: true });
  logFile = join(base, 'stub.log');
  writeFileSync(logFile, '');
  put(join(base, 'npm-cli.mjs'), stubSource('npm'));
  // Presence only: the runner looks these up on PATH and never starts them.
  fakeBin = join(base, 'bin');
  for (const name of ['claude', 'docker']) {
    put(join(fakeBin, process.platform === 'win32' ? `${name}.exe` : name), '');
  }
  for (const rel of BUILD_OUTPUTS) put(join(runtime, rel), '{}');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

interface Row {
  id: string;
  command: string;
  result: string;
  ms: number | null;
}
interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  report: string;
  rows: Map<string, Row>;
  calls: string[];
}

function gitFolder(): string {
  const found = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['git'], { encoding: 'utf8' });
  return dirname((found.stdout.split(/\r?\n/)[0] ?? '').trim());
}

function release(args: readonly string[] = [], codes: Record<string, number> = {}, path?: string): Run {
  const out = join(base, 'report.md');
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !['path', 'npm_execpath'].includes(name.toLowerCase())),
  );
  const result = spawnSync(
    process.execPath,
    [join(runtime, 'scripts', 'release-check.mjs'), ...(args.includes('--out') ? [] : ['--out', out]), ...args],
    {
      cwd: runtime,
      encoding: 'utf8',
      env: {
        ...inherited,
        PATH: path ?? [fakeBin, gitFolder()].join(delimiter),
        npm_execpath: join(base, 'npm-cli.mjs'),
        STUB_LOG: logFile,
        STUB_CODES: JSON.stringify(codes),
      },
    },
  );
  const report = existsSync(out) ? readFileSync(out, 'utf8') : '';
  const rows = new Map<string, Row>();
  for (const line of report.split('\n')) {
    const match = /^\| ([a-z0-9-]+) \| `(.*)` \| (.+?) \| (\d+|-) \|$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined && match[3] !== undefined) {
      rows.set(match[1], {
        id: match[1],
        command: match[2],
        result: match[3],
        ms: match[4] === '-' ? null : Number(match[4]),
      });
    }
  }
  const calls = readFileSync(logFile, 'utf8')
    .split('\n')
    .filter((line) => line !== '');
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, report, rows, calls };
}

const result = (run: Run, id: string): string => run.rows.get(id)?.result ?? '';

describe('release-check: the step list', () => {
  it('is the list of ADR 0076, in order', () => {
    const adr = readFileSync(
      join(REPO, 'docs', 'decisions', '0076-release-verification-private-data-and-publication.md'),
      'utf8',
    );
    const decision = adr.slice(adr.indexOf('runs the steps'), adr.indexOf('and writes a Markdown report'));
    const inAdr = [...decision.matchAll(/`([a-z][a-z0-9-]*)(?: --[a-z-]+)?`/g)].map((m) => m[1]);
    const listed = spawnSync(process.execPath, [join(RUNTIME, 'scripts', 'release-check.mjs'), '--list', '--json'], {
      encoding: 'utf8',
    });
    expect(listed.status).toBe(0);
    const ids = (JSON.parse(listed.stdout) as { steps: { id: string }[] }).steps.map((s) => s.id);
    expect(ids).toEqual(STEPS);
    expect(inAdr).toEqual(STEPS);
  });

  it('--list shows the command of every step and writes and starts nothing', () => {
    const run = spawnSync(process.execPath, [join(runtime, 'scripts', 'release-check.mjs'), '--list'], {
      encoding: 'utf8',
    });
    expect(run.status).toBe(0);
    for (const id of STEPS) expect(run.stdout).toContain(id);
    expect(run.stdout).toContain('npm run ci -- --offline --strict --bundle');
    expect(run.stdout).toContain('npm run schemas:check -- --no-pending');
    expect(run.stdout).toContain('npm run check:docs -- --final');
    expect(readFileSync(logFile, 'utf8')).toBe('');
  });
});

describe('release-check: arguments', () => {
  it('refuses --out inside the repository and writes nothing', () => {
    for (const out of [join(root, 'report.md'), join(runtime, 'deep', 'er', 'report.md')]) {
      const run = release(['--out', out]);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('outside the repository');
      expect(existsSync(out)).toBe(false);
      expect(run.calls).toEqual([]);
    }
  });

  it('wants --out and knows its step ids', () => {
    const script = join(runtime, 'scripts', 'release-check.mjs');
    expect(spawnSync(process.execPath, [script]).status).toBe(2);
    expect(release(['--only', 'nothing']).status).toBe(2);
    expect(release(['--skip', 'e2e,nothing']).status).toBe(2);
    expect(release(['--frobnicate']).status).toBe(2);
  });
});

describe('release-check: results', () => {
  it('runs each step with its exact command and exits 0 when every required step passes', () => {
    const run = release();
    expect([...run.rows.keys()]).toEqual(STEPS);
    expect(STEPS.filter((id) => result(run, id) !== 'PASS')).toEqual(OPT_IN);
    for (const id of OPT_IN) expect(result(run, id)).toMatch(/^SKIPPED \(opt-in: --with-/);
    expect(run.calls).toEqual([
      'npm run ci -- --offline --strict --bundle',
      'npm run schemas:check -- --no-pending',
      'npm run test:coverage',
      'npm run test:stress',
      'npm run test:slow',
      'npm run test:e2e',
      'npm run docs:check',
      'npm run check:text',
      'npm run check:docs -- --final',
      'npm run bundle:check',
      'npm run scan:private -- --tree',
      'npm run scan:private -- --history',
      'clean-clone-smoke',
      'plugin-flow --release',
      'npm run audit:prod',
    ]);
    expect(run.rows.get('ci-strict')?.command).toBe('npm run ci -- --offline --strict --bundle');
    expect(run.rows.get('plugin-install')?.command).toBe('node scripts/plugin-flow.mjs --release');
    expect(run.report).toContain('Verdict: PASS');
    expect(run.status).toBe(0);
  });

  it('writes a failing step as FAIL with its exit code, goes on, and exits 1', () => {
    const run = release([], { 'npm run test:coverage': 3 });
    expect(result(run, 'coverage')).toBe('FAIL (exit 3)');
    expect(result(run, 'audit-prod')).toBe('PASS');
    expect(run.report).toContain('Verdict: FAIL');
    expect(run.status).toBe(1);
  });

  it('writes a missing script or prerequisite as SKIPPED with the reason and never as a result', () => {
    writePackage(NPM_SCRIPTS.filter((name) => name !== 'docs:check'));
    git('add', '-A');
    git('rm', '--quiet', 'runtime/scripts/clean-clone-smoke.mjs');
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'less');
    rmSync(join(runtime, 'packages'), { recursive: true });
    const run = release([], {}, gitFolder());
    expect(result(run, 'docs-check')).toBe('SKIPPED (npm script docs:check does not exist)');
    expect(result(run, 'clean-clone-smoke')).toBe('SKIPPED (scripts/clean-clone-smoke.mjs does not exist)');
    expect(result(run, 'plugin-install')).toBe('SKIPPED (claude was not found on PATH)');
    for (const id of ['coverage', 'stress', 'e2e']) {
      expect(result(run, id)).toBe('SKIPPED (not built: npm run build first)');
    }
    for (const id of ['docs-check', 'clean-clone-smoke', 'plugin-install', 'coverage']) {
      expect(run.rows.get(id)?.ms).toBeNull();
    }
    expect(run.calls.join('\n')).not.toMatch(/docs:check|test:coverage|plugin-flow|clean-clone/);
    expect(run.report).toContain('Verdict: INCOMPLETE');
    expect(run.status).toBe(3);
  });

  it('shows exit 77 of a step as SKIPPED', () => {
    const run = release([], { 'plugin-flow': 77 });
    expect(result(run, 'plugin-install')).toBe('SKIPPED (exit 77)');
    expect(run.status).toBe(3);
  });

  it('--only and --skip leave the other rows in the report, marked as not run', () => {
    const only = release(['--only', 'check-text,scan-tree']);
    expect(only.calls).toEqual(['npm run check:text', 'npm run scan:private -- --tree']);
    expect([...only.rows.keys()]).toEqual(STEPS);
    expect(result(only, 'ci-strict')).toBe('SKIPPED (not selected)');
    expect(only.status).toBe(3);

    writeFileSync(logFile, '');
    const skip = release(['--skip', 'e2e,slow']);
    expect(result(skip, 'e2e')).toBe('SKIPPED (--skip)');
    expect(skip.calls.join('\n')).not.toMatch(/test:e2e|test:slow/);
    expect(skip.status).toBe(3);
  });

  it('runs the opt-in steps only when asked', () => {
    const run = release(['--with-docker', '--with-install', '--only', 'docker-matrix,install-reproducible']);
    expect(run.calls).toEqual(['npm run docker:posix', 'npm ci']);
    expect(result(run, 'docker-matrix')).toBe('PASS');
    expect(result(run, 'install-reproducible')).toBe('PASS');
  });

  it('judges a dirty tree as a failure of git-clean', () => {
    writeFileSync(join(root, 'untracked.txt'), 'x');
    const run = release(['--only', 'git-clean']);
    expect(result(run, 'git-clean')).toBe('FAIL (exit 1)');
    expect(run.status).toBe(1);
  });

  it('records the environment without a user name or a home path', () => {
    const run = release(['--only', 'check-text']);
    expect(run.report).toContain(`Node: ${process.version}`);
    for (const line of ['OS:', 'npm:', 'Docker: present', 'git: present', 'claude: present', 'Commit:']) {
      expect(run.report).toContain(line);
    }
    expect(run.report).not.toContain(homedir());
    expect(run.report).not.toContain(base);
    expect(run.report.toLowerCase()).not.toMatch(new RegExp(`(?<![a-z])${userInfo().username.toLowerCase()}(?![a-z])`));
  });

  it('--json prints the report data', () => {
    const run = release(['--json', '--only', 'check-text']);
    const data = JSON.parse(run.stdout) as { verdict: string; steps: { id: string; result: string }[] };
    expect(data.verdict).toBe('INCOMPLETE');
    expect(data.steps.find((s) => s.id === 'check-text')?.result).toBe('PASS');
    expect(data.steps).toHaveLength(STEPS.length);
  });
});
