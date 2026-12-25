// The benchmark target: the committed launcher (ADR 0061, 0062), in `bundle` mode (what ships, the default) or `dev` mode (the
// build of the checkout, `--mode dev`). `resolveTarget` runs `version --json` through it and refuses a launcher that is missing,
// that does not answer, or whose build is not current. It never builds anything.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { skillDir } from '../../scripts/lib.mjs';

export const BENCH_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const RUNTIME_ROOT = resolve(BENCH_DIR, '..');
export const SKILL_ROOT = resolve(RUNTIME_ROOT, '..');
export const RESULTS_DIR = join(BENCH_DIR, 'results');
export const DEFAULT_LAUNCHER = join(skillDir(SKILL_ROOT), 'scripts', 'caw.mjs');

export class TargetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TargetError';
  }
}

/** Loads the built testkit through its package name (the gate builds `dist` first). */
export async function loadTestkit() {
  try {
    return await import('@mcs/testkit');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new TargetError(`cannot load @mcs/testkit (run npm run build in runtime/ first): ${reason}`);
  }
}

/** The launcher modes a benchmark can measure (`MCS_LAUNCHER_MODE`); the first is the default. */
export const LAUNCHER_MODES = Object.freeze(['bundle', 'dev']);

let selectedMode = LAUNCHER_MODES[0];

/** The value of `--mode` (undefined: the default); throws `TargetError` for any other value. */
export function parseMode(value) {
  if (value === undefined) return LAUNCHER_MODES[0];
  if (!LAUNCHER_MODES.includes(value)) {
    throw new TargetError(`--mode must be ${LAUNCHER_MODES.join(' or ')} (found ${String(value)})`);
  }
  return value;
}

/** The mode of the last resolved target: what a fixture environment forces on its launcher children. */
export function launcherMode() {
  return selectedMode;
}

/** `(root) => environment` of a launcher child: the hermetic environment of the testkit with the launcher mode forced. */
export async function makeEnvFor(mode = selectedMode) {
  const { hermeticEnv } = await loadTestkit();
  return (root) => ({ ...hermeticEnv(root), MCS_LAUNCHER_MODE: mode });
}

/** Runs `node <script> ...args` without a shell and collects the output. Resolves `{ code, stdout, stderr }`; never rejects. */
export function runNode(script, args, { env, cwd, timeoutMs = 60_000 } = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(result);
    };
    const timer = setTimeout(() => {
      child.kill();
      done({ code: -1, stdout, stderr: `${stderr}timed out after ${String(timeoutMs)} ms` });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.once('error', (error) => done({ code: -1, stdout, stderr: String(error) }));
    child.once('close', (code) => done({ code: code ?? -1, stdout, stderr }));
  });
}

/**
 * True when the build stamp of the checkout at `root` matches its sources. The `version` command of a checkout also calls the
 * build stale when `node_modules/.mcs-install.json` is missing, which nothing writes any more, so `--mode dev` asks this too.
 */
export async function checkoutBuildIsCurrent(root = RUNTIME_ROOT) {
  const { computeStamps } = await import(pathToFileURL(join(root, 'scripts', 'build-stamp.mjs')).href);
  try {
    const built = JSON.parse(readFileSync(join(root, '.mcs-build.json'), 'utf8'));
    return built.buildStamp === computeStamps(root).buildStamp;
  } catch {
    return false;
  }
}

/**
 * Parses the stdout of `version --json` (`mcs.cli/1`) and checks the build. Returns the `data` object; throws `TargetError` for
 * output that is not that document and for `buildCurrent: false` (a stale bundle or build). `buildCurrent: null` (unknown) is
 * allowed and recorded as null. `checkoutCurrent` (`checkoutBuildIsCurrent`) overrules a `false` in `dev` mode only.
 */
export function parseVersionAnswer(stdout, { mode = LAUNCHER_MODES[0], checkoutCurrent = false } = {}) {
  let doc;
  try {
    doc = JSON.parse(stdout);
  } catch {
    throw new TargetError('the launcher did not answer "version --json" with a JSON document');
  }
  const data = doc?.data;
  if (doc?.ok !== true || data === null || typeof data !== 'object') {
    throw new TargetError('the launcher answered "version --json" with an error or an unknown shape');
  }
  if (mode === 'dev' && data.buildCurrent === false && checkoutCurrent) data.buildCurrent = true;
  if (data.buildCurrent === false) {
    throw new TargetError(
      mode === 'dev'
        ? 'the checkout build is not current (buildCurrent is false): run npm run build first'
        : 'the bundle is not current (buildCurrent is false): rebuild and regenerate the bundle first',
    );
  }
  for (const key of ['runtimeVersion', 'codeStamp', 'node', 'platform', 'arch']) {
    if (typeof data[key] !== 'string') throw new TargetError(`"version --json" has no ${key}`);
  }
  return data;
}

/**
 * Discovers and checks the launcher. `launcher` defaults to the committed one. The mode is forced (`MCS_LAUNCHER_MODE`,
 * `bundle` unless the caller asks for `dev`), so a run can never fall back from the bundle to the checkout's `dist`.
 */
export async function resolveTarget({ launcher, mode: requested } = {}) {
  const mode = parseMode(requested);
  const path = resolve(launcher ?? DEFAULT_LAUNCHER);
  if (!existsSync(path)) throw new TargetError(`launcher not found: ${path}`);
  const { hermeticEnv } = await loadTestkit();
  const root = mkdtempSync(join(tmpdir(), 'mcs-bench-target-'));
  try {
    const env = { ...hermeticEnv(root), MCS_LAUNCHER_MODE: mode };
    const run = await runNode(path, ['version', '--json'], { env, cwd: root, timeoutMs: 30_000 });
    if (run.code !== 0) {
      const first = (run.stderr || run.stdout).trim().split('\n')[0] ?? '';
      throw new TargetError(`the launcher failed "version --json" (exit ${String(run.code)}): ${first}`);
    }
    // only the launcher of this checkout runs the checkout build
    const checkoutCurrent = mode === 'dev' && path === DEFAULT_LAUNCHER && (await checkoutBuildIsCurrent());
    const data = parseVersionAnswer(run.stdout, { mode, checkoutCurrent });
    selectedMode = mode;
    return { launcher: path, mode, version: data };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/** The record every result carries: node, platform, arch, bundle stamp and CPU count. No absolute path of the machine. */
export function describeHost(target) {
  const inRepo = relative(SKILL_ROOT, target.launcher);
  return {
    runtimeVersion: target.version.runtimeVersion,
    codeStamp: target.version.codeStamp,
    buildCurrent: target.version.buildCurrent,
    mode: target.mode,
    node: target.version.node,
    platform: target.version.platform,
    arch: target.version.arch,
    cpus: cpus().length,
    launcher: inRepo.startsWith('..') || resolve(inRepo) === inRepo ? '<custom launcher>' : inRepo.split(sep).join('/'),
  };
}

/** `20261020T101530Z`, the UTC stamp of a result file name. */
export function utcStamp(date = new Date()) {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
}

/** Writes `<dir>/<name>-<stamp>.json` (default `bench/results/`) and returns its path. */
export function writeResult(name, doc, { dir = RESULTS_DIR, stamp = utcStamp() } = {}) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}-${stamp}.json`);
  writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}
