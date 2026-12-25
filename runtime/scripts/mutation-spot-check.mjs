// Mutation spot checks of the requirements audit (docs/requirements-audit.md): does the named test notice when the invariant
// it guards is broken? For each row of mutation-spot-check.json the script runs the test file in a temporary worktree of the
// commit, applies a one-line patch and runs it again. The row passes when the file was green without the patch and a test
// whose name holds the expected id fails with it. A file that no longer loads is not a detection.
//
//   node scripts/mutation-spot-check.mjs [--only <id>] [--ref <commit>]
//
// Exit codes: 0 every mutation was detected, 1 one survived, 2 the check could not run. It is run by hand after a change of
// one of the invariants, not by CI. It reads the committed state of `--ref` (default HEAD), never the uncommitted files.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const RUNTIME = resolve(import.meta.dirname, '..');
const REPO = resolve(RUNTIME, '..');

/** Links every entry of a `node_modules` folder into another one; `@mcs/*` points at the packages of the worktree. */
function linkModules(from, to, workspace) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    // the caches of the tools (`.vite`, `.cache`) stay out: the run must not write into the checkout
    if (entry.name.startsWith('.')) continue;
    if (entry.name === '@mcs') {
      mkdirSync(join(to, '@mcs'));
      for (const name of readdirSync(join(from, '@mcs'))) {
        symlinkSync(join(workspace, 'packages', name), join(to, '@mcs', name), 'junction');
      }
    } else if (entry.isDirectory() || entry.isSymbolicLink()) {
      symlinkSync(join(from, entry.name), join(to, entry.name), 'junction');
    }
  }
}

/** A detached worktree of `ref` with the installed modules of this checkout linked in; `remove` undoes both. */
function temporaryWorktree(ref) {
  const root = mkdtempSync(join(tmpdir(), 'caw-mutation-'));
  const tree = join(root, 'tree');
  const git = (...args) => execFileSync('git', ['-C', REPO, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  const linked = [];
  const remove = () => {
    // The links go first: a recursive delete of Node removes a junction itself, never what it points at. git does not get
    // the chance to walk into them.
    for (const folder of linked) rmSync(folder, { recursive: true, force: true });
    try {
      git('worktree', 'remove', '--force', tree);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  try {
    git('worktree', 'add', '--detach', tree, ref);
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  try {
    const workspace = join(tree, 'runtime');
    const packages = ['.', ...readdirSync(join(RUNTIME, 'packages')).map((name) => join('packages', name))];
    for (const folder of packages) {
      if (!existsSync(join(RUNTIME, folder, 'node_modules'))) continue;
      const target = join(workspace, folder, 'node_modules');
      linked.push(target);
      linkModules(join(RUNTIME, folder, 'node_modules'), target, workspace);
    }
    return { root, tree, remove };
  } catch (error) {
    remove();
    throw error;
  }
}

/** Runs one test file of the worktree (unit, or in-process integration); each outcome, or what stopped the file. */
function runTests(tree, root, file) {
  const workspace = join(tree, 'runtime');
  const report = join(root, 'report.json');
  rmSync(report, { force: true });
  const run = spawnSync(
    process.execPath,
    [
      join(workspace, 'node_modules', 'vitest', 'vitest.mjs'),
      'run',
      '--project',
      file.endsWith('.int.test.ts') ? 'integration' : 'unit',
      file,
      '--reporter=json',
      `--outputFile=${report}`,
    ],
    { cwd: workspace, encoding: 'utf8', env: { ...process.env, VITEST_MAX_WORKERS: '2' } },
  );
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(report, 'utf8'));
  } catch {
    throw new Error(`vitest wrote no report for ${file} (exit ${String(run.status)}):\n${run.stderr ?? ''}`);
  }
  const tests = parsed.testResults.flatMap((result) => result.assertionResults);
  return {
    passed: tests.filter((test) => test.status === 'passed').map((test) => test.fullName),
    failed: tests.filter((test) => test.status === 'failed').map((test) => test.fullName),
    broken: parsed.testResults.some((result) => result.status === 'failed' && result.assertionResults.length === 0),
  };
}

function checkSpot(spot, tree, root) {
  const target = join(tree, spot.file);
  const original = readFileSync(target, 'utf8');
  const occurrences = original.split(spot.find).length - 1;
  if (occurrences !== 1) throw new Error(`${spot.id}: the text to patch occurs ${String(occurrences)} times`);

  const before = runTests(tree, root, spot.test);
  const named = before.passed.filter((name) => name.includes(spot.expect));
  if (before.broken || before.failed.length > 0 || named.length === 0) {
    throw new Error(`${spot.id}: ${spot.test} is not green with a ${spot.expect} test before the patch`);
  }

  writeFileSync(
    target,
    original.replace(spot.find, () => spot.replace),
  );
  try {
    const after = runTests(tree, root, spot.test);
    if (after.broken) throw new Error(`${spot.id}: the patched file does not load, which proves nothing`);
    const caught = after.failed.filter((name) => name.includes(spot.expect));
    return { id: spot.id, expect: spot.expect, detected: caught.length > 0, failed: after.failed.length };
  } finally {
    writeFileSync(target, original);
  }
}

function main() {
  const { values } = parseArgs({ options: { only: { type: 'string' }, ref: { type: 'string', default: 'HEAD' } } });
  const table = JSON.parse(readFileSync(join(import.meta.dirname, 'mutation-spot-check.json'), 'utf8'));
  const spots = table.spots.filter((spot) => values.only === undefined || spot.id === values.only);
  if (spots.length === 0) throw new Error(`no spot check named ${String(values.only)}`);

  const commit = execFileSync('git', ['-C', REPO, 'rev-parse', '--short', values.ref], { encoding: 'utf8' }).trim();
  const worktree = temporaryWorktree(commit);
  const results = [];
  try {
    for (const spot of spots) results.push(checkSpot(spot, worktree.tree, worktree.root));
  } finally {
    worktree.remove();
  }

  console.log(`mutation spot checks of ${commit}`);
  for (const result of results) {
    const verdict = result.detected ? 'red' : 'SURVIVED';
    console.log(`${result.id}: ${verdict} (${result.expect}; ${String(result.failed)} failing tests)`);
  }
  return results.every((result) => result.detected) ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
