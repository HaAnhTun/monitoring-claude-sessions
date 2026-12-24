// The release runner (ADR 0076 decision 1): runs the release steps in order and writes a Markdown report outside the
// repository. A row is PASS, FAIL (exit n) or SKIPPED (<reason>): a step that did not run has no result and no duration. It
// installs nothing unless --with-install asks for `npm ci`, and it writes no file of its own inside the repository.
//
// Usage: node scripts/release-check.mjs --out <file> [--only <ids>] [--skip <ids>] [--with-docker] [--with-install] [--json]
//        node scripts/release-check.mjs --list [--json]
// Ids are comma separated. Exit codes: 0 every required step passed, 1 a step failed, 2 usage, 3 nothing failed and a
// required step was skipped (a release then needs the owner to accept each reason). The opt-in steps are never required.
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { release as osRelease } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { createGit, findGit } from './git-scan.mjs';
import { RUNTIME_ROOT, missingBuildOutputs, readJson, runNode } from './lib.mjs';

const SKIP_EXIT = 77;
const REPO_ROOT = resolve(RUNTIME_ROOT, '..');
const USAGE =
  'usage: node scripts/release-check.mjs --out <file> [--only <ids>] [--skip <ids>] [--with-docker] [--with-install] ' +
  '[--json]\n       node scripts/release-check.mjs --list [--json]';

/** One of `script` (npm script), `node` (a script file) or neither for the steps with their own code. */
const STEPS = [
  { id: 'git-clean', command: 'git status --porcelain', tools: ['git'] },
  { id: 'ci-strict', script: 'ci', args: ['--offline', '--strict', '--bundle'] },
  { id: 'schemas-strict', script: 'schemas:check', args: ['--no-pending'] },
  { id: 'coverage', script: 'test:coverage', built: true },
  { id: 'stress', script: 'test:stress', built: true },
  { id: 'slow', script: 'test:slow' },
  { id: 'e2e', script: 'test:e2e', built: true },
  { id: 'docs-check', script: 'docs:check' },
  { id: 'check-text', script: 'check:text' },
  { id: 'check-docs', script: 'check:docs', args: ['--final'] },
  { id: 'bundle-check', script: 'bundle:check' },
  { id: 'scan-tree', script: 'scan:private', args: ['--tree'] },
  { id: 'scan-history', script: 'scan:private', args: ['--history'], tools: ['git'] },
  { id: 'clean-clone-smoke', node: 'scripts/clean-clone-smoke.mjs' },
  { id: 'plugin-install', node: 'scripts/plugin-flow.mjs', args: ['--release'], tools: ['claude'] },
  { id: 'docker-matrix', script: 'docker:posix', tools: ['docker'], optIn: '--with-docker' },
  { id: 'audit-prod', script: 'audit:prod' },
  {
    id: 'install-reproducible',
    command: 'npm ci && git diff --exit-code -- package-lock.json',
    tools: ['git'],
    optIn: '--with-install',
  },
];

/** A message written here, safe to print. */
class UsageError extends Error {}

function commandOf(step) {
  if (step.command !== undefined) return step.command;
  const args = step.args ?? [];
  if (step.node !== undefined) return ['node', step.node, ...args].join(' ');
  return ['npm', 'run', step.script, ...(args.length > 0 ? ['--', ...args] : [])].join(' ');
}

// ---- arguments ------------------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const options = { only: null, skip: new Set(), optIn: new Set(), list: false, json: false, out: undefined };
  const ids = (text) => {
    const wanted = text.split(',').filter(Boolean);
    const unknown = wanted.find((id) => !STEPS.some((step) => step.id === id));
    if (unknown !== undefined) throw new UsageError(`unknown step ${unknown}; --list shows the steps`);
    return new Set(wanted);
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) throw new UsageError(`${arg} needs a value`);
      i += 1;
      return next;
    };
    if (arg === '--list') options.list = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--with-docker' || arg === '--with-install') options.optIn.add(arg);
    else if (arg === '--out') options.out = value();
    else if (arg === '--only') options.only = ids(value());
    else if (arg === '--skip') options.skip = ids(value());
    else throw new UsageError(USAGE);
  }
  if (!options.list && options.out === undefined) throw new UsageError(USAGE);
  return options;
}

/** The absolute report path; refused inside the repository, also through a link. */
function reportPath(out) {
  let existing = resolve(out);
  const rest = [];
  while (!existsSync(existing) && dirname(existing) !== existing) {
    rest.unshift(basename(existing));
    existing = dirname(existing);
  }
  const target = join(realpathSync.native(existing), ...rest);
  const inside = relative(realpathSync.native(REPO_ROOT), target);
  if (inside === '' || (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))) {
    throw new UsageError('--out must be a file outside the repository');
  }
  return target;
}

// ---- prerequisites and environment ----------------------------------------------------------------------------------

/** True when a program of this name is in an absolute folder of PATH. It is not started. */
function onPath(name) {
  const names = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'].map((ext) => `${name}${ext}`) : [name];
  const key = Object.keys(process.env).find((entry) => entry.toUpperCase() === 'PATH');
  return (process.env[key] ?? '').split(delimiter).some((entry) => {
    const folder = entry.replace(/^"|"$/g, '');
    return (
      isAbsolute(folder) && names.some((file) => statSync(join(folder, file), { throwIfNoEntry: false })?.isFile())
    );
  });
}

function findNpmCli() {
  if (process.env.npm_execpath) return process.env.npm_execpath;
  const root = dirname(process.execPath);
  return [
    join(root, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(root, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].find((candidate) => existsSync(candidate));
}

function npmVersion(npmCli) {
  try {
    return readJson(join(dirname(npmCli), '..', 'package.json')).version;
  } catch {
    return 'unknown';
  }
}

/** What the report says about the machine: versions and presence, never a user name or a folder. */
function environment(npmCli, git) {
  const commit = git?.run(['rev-parse', '--short=12', 'HEAD']);
  const presence = (found) => (found ? 'present' : 'missing');
  return {
    Date: new Date().toISOString(),
    Commit: commit?.status === 0 ? commit.stdout.trim() : 'unknown',
    OS: `${process.platform}-${process.arch} (${osRelease()})`,
    Node: process.version,
    npm: npmCli === undefined ? 'missing' : npmVersion(npmCli),
    git: presence(git !== null),
    Docker: presence(onPath('docker')),
    claude: presence(onPath('claude')),
  };
}

/** Why a step cannot run, or null. */
function obstacle(step, options, context) {
  if (options.only !== null && !options.only.has(step.id)) return 'not selected';
  if (options.skip.has(step.id)) return '--skip';
  if (step.optIn !== undefined && !options.optIn.has(step.optIn)) return `opt-in: ${step.optIn}`;
  if (step.script !== undefined && !Object.hasOwn(context.scripts, step.script)) {
    return `npm script ${step.script} does not exist`;
  }
  if (step.node !== undefined && !existsSync(join(RUNTIME_ROOT, step.node))) return `${step.node} does not exist`;
  for (const tool of step.tools ?? []) {
    if (tool === 'git' ? context.git === null : !onPath(tool)) return `${tool} was not found on PATH`;
  }
  if (step.node === undefined && step.id !== 'git-clean' && context.npmCli === undefined) return 'npm was not found';
  // Looked at when the step is reached: ci-strict builds before the steps that need it.
  if (step.built && missingBuildOutputs(RUNTIME_ROOT).length > 0) return 'not built: npm run build first';
  return null;
}

// ---- running --------------------------------------------------------------------------------------------------------

/** The exit code of a step. */
async function execute(step, context) {
  const tool = (script, args) => runNode(script, args, { stdio: context.stdio });
  if (step.id === 'git-clean') {
    const status = context.git.run(['status', '--porcelain']);
    if (status.status !== 0) return status.status ?? 1;
    return status.stdout.trim() === '' ? 0 : 1;
  }
  if (step.id === 'install-reproducible') {
    const installed = await tool(context.npmCli, ['ci']);
    if (installed !== 0) return installed;
    return context.git.run(['diff', '--exit-code', '--', 'runtime/package-lock.json']).status ?? 1;
  }
  const args = step.args ?? [];
  if (step.node !== undefined) return tool(join(RUNTIME_ROOT, step.node), args);
  return tool(context.npmCli, ['run', step.script, ...(args.length > 0 ? ['--', ...args] : [])]);
}

function verdictOf(rows) {
  if (rows.some((row) => row.result.startsWith('FAIL'))) return 'FAIL';
  return rows.every((row) => row.optIn || row.result === 'PASS') ? 'PASS' : 'INCOMPLETE';
}

function markdown(report) {
  return [
    '# Release check',
    '',
    ...Object.entries(report.environment).map(([name, value]) => `- ${name}: ${value}`),
    '',
    `Verdict: ${report.verdict}`,
    '',
    '| step | command | result | ms |',
    '|---|---|---|---|',
    ...report.steps.map((s) => `| ${s.id} | \`${s.command}\` | ${s.result} | ${s.ms ?? '-'} |`),
    '',
  ].join('\n');
}

async function main(argv) {
  const options = parseArgs(argv);
  if (options.list) {
    const steps = STEPS.map((step) => ({ id: step.id, command: commandOf(step), optIn: step.optIn ?? null }));
    const lines = steps.map((s) => `${s.id}: ${s.command}${s.optIn === null ? '' : ` (opt-in: ${s.optIn})`}`);
    console.log(options.json ? JSON.stringify({ steps }, null, 2) : lines.join('\n'));
    return 0;
  }
  const out = reportPath(options.out);
  mkdirSync(dirname(out), { recursive: true });

  const program = findGit(REPO_ROOT);
  const context = {
    git: program === null ? null : createGit(program, REPO_ROOT),
    npmCli: findNpmCli(),
    scripts: JSON.parse(readFileSync(join(RUNTIME_ROOT, 'package.json'), 'utf8')).scripts ?? {},
    // With --json, standard output holds the report data only: the steps write to standard error.
    stdio: options.json ? ['ignore', 2, 2] : ['ignore', 'inherit', 'inherit'],
  };
  const report = {
    environment: environment(context.npmCli, context.git),
    verdict: 'INCOMPLETE',
    steps: STEPS.map((step) => ({
      id: step.id,
      command: commandOf(step),
      optIn: step.optIn !== undefined,
      result: 'SKIPPED (not reached)',
      ms: null,
    })),
  };
  const save = () => {
    report.verdict = verdictOf(report.steps);
    writeFileSync(out, markdown(report));
  };

  for (const [index, step] of STEPS.entries()) {
    const row = report.steps[index];
    const why = obstacle(step, options, context);
    if (why !== null) {
      row.result = `SKIPPED (${why})`;
    } else {
      if (!options.json) console.log(`\n=== ${step.id}: ${row.command}`);
      save(); // a run that is killed leaves this row as not reached
      const started = Date.now();
      const code = await execute(step, context);
      row.ms = Date.now() - started;
      if (code === 0) row.result = 'PASS';
      else row.result = code === SKIP_EXIT ? `SKIPPED (exit ${SKIP_EXIT})` : `FAIL (exit ${code})`;
    }
    save();
  }

  if (options.json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log('');
    for (const row of report.steps) console.log(`${row.id}: ${row.result}`);
    console.log(`release-check: ${report.verdict}`);
  }
  if (report.verdict === 'PASS') return 0;
  return report.verdict === 'FAIL' ? 1 : 3;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  // Other messages may quote a path: only their kind is printed.
  const message = error instanceof UsageError ? error.message : `internal error (${error.code ?? error.name})`;
  console.error(`release-check: ${message}`);
  process.exitCode = 2;
}
