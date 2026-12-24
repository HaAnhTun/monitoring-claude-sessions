// The clean-clone smoke (ADR 0076 decision 4): proves "a machine needs only Node" on a tree that nothing was installed into. The
// skill is used in three layouts (the checkout, the output of install.mjs, a simulated plugin cache with a versioned path and a
// space in a folder name) and its launcher is driven through the lifecycle, with a PATH on which every package manager,
// interpreter and compiler is a tripwire. Plain ESM, `node:*` imports only: it runs before any `npm ci`.
//
//   node scripts/clean-clone-smoke.mjs [--ref <git ref> | --source <dir>] [--layouts clone,install,cache]
//                                      [--port-base <18850-18899>] [--summary-json <file>] [--keep]
//
// `--ref` (default HEAD) clones the ref of this repository into a temp folder, so uncommitted changes do not count; `--source`
// takes a tree that is already exported (the Docker harness, `docker-posix.mjs --smoke`). Exit codes: 0 pass, 1 fail, 2 usage.
// Every child that runs the skill gets its home, its Claude config folder, its monitor home and its temp folder inside one
// temp root.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, parse, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { LAUNCHER_FILE, SKILL_NAME } from '../../install.mjs';
import { RUNTIME_ROOT } from './lib.mjs';
import { assertNoNpm, lifecycle, runCommand, scrubbedEnv, tailOf, tripwireLogOf } from './smoke-flow.mjs';

export const LAYOUTS = Object.freeze(['clone', 'install', 'cache']);
/** The gates of one layout, in order; the summary lists each of them for each layout, `not-run` when it was not reached. */
export const LAYOUT_STEPS = Object.freeze([
  'setup',
  'version',
  'init',
  'start',
  'verify',
  'status',
  'doctor',
  'hook-stub',
  'hooks-dry-run',
  'web-index',
  'stop',
  'port-closed',
  'process-gone',
  'no-npm',
]);
const PORTS = [18850, 18899];
const SLUG = 'smoke';
const STEP_TIMEOUT_MS = 90_000;
const GIT_TIMEOUT_MS = 300_000;
const GONE_TIMEOUT_MS = 10_000;
const WINDOWS = process.platform === 'win32';

const USAGE =
  'usage: node scripts/clean-clone-smoke.mjs [--ref <git ref> | --source <dir>] [--layouts clone,install,cache] ' +
  '[--port-base <18850-18899>] [--summary-json <file>] [--keep]';

function parseArgs(argv) {
  const options = {
    ref: undefined,
    source: undefined,
    layouts: [...LAYOUTS],
    portBase: PORTS[0],
    summaryJson: undefined,
    keep: false,
  };
  const valued = {
    '--ref': 'ref',
    '--source': 'source',
    '--layouts': 'layouts',
    '--port-base': 'portBase',
    '--summary-json': 'summaryJson',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--keep') options.keep = true;
    else if (Object.hasOwn(valued, arg)) {
      const value = argv[(i += 1)];
      if (value === undefined || value === '' || value.startsWith('--')) return { usage: `${arg} needs a value` };
      options[valued[arg]] = value;
    } else return { usage: `unknown argument: ${arg}` };
  }
  if (typeof options.layouts === 'string') {
    const asked = options.layouts.split(',').map((name) => name.trim());
    const unknown = asked.filter((name) => !LAYOUTS.includes(name));
    if (unknown.length > 0) return { usage: `unknown layout: ${unknown.join(', ')}` };
    options.layouts = LAYOUTS.filter((name) => asked.includes(name));
  }
  options.portBase = Number(options.portBase);
  if (!Number.isInteger(options.portBase) || options.portBase < PORTS[0] || options.portBase > PORTS[1]) {
    return { usage: `--port-base must be in ${String(PORTS[0])}-${String(PORTS[1])}` };
  }
  if (options.ref !== undefined && options.source !== undefined)
    return { usage: '--ref and --source exclude each other' };
  if (options.source === undefined) options.ref ??= 'HEAD';
  return { options };
}

function isFree(port) {
  return new Promise((done) => {
    const probe = createServer();
    probe.once('error', () => done(false));
    probe.listen({ port, host: '127.0.0.1', exclusive: true }, () => probe.close(() => done(true)));
  });
}

async function freePort(base) {
  for (let port = base; port <= PORTS[1]; port += 1) if (await isFree(port)) return port;
  throw new Error(`no free port in ${String(base)}-${String(PORTS[1])}`);
}

/** Clones `ref` of the repository into `into`. Git runs with the caller's environment, minus what points it elsewhere. */
async function cloneRef(repo, ref, into, parentEnv) {
  const env = Object.fromEntries(
    Object.entries(parentEnv).filter(([key]) => !/^GIT_(?:DIR|WORK_TREE|INDEX_FILE)$/i.test(key)),
  );
  const git = async (cwd, args) => {
    const result = await runCommand('git', args, { env, cwd, timeoutMs: GIT_TIMEOUT_MS });
    if (result.code !== 0) throw new Error(`git ${args[0]} exited ${String(result.code)}:\n${tailOf(result.output)}`);
    return result.stdout.trim();
  };
  let sha;
  try {
    sha = await git(repo, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]);
  } catch (error) {
    throw new Error(`unknown git ref: ${ref}\n${error.message}`, { cause: error });
  }
  await git(dirname(into), ['clone', '--quiet', '--no-checkout', repo, into]);
  await git(into, ['checkout', '--quiet', '--detach', sha]);
  return sha;
}

/** The folders and the environment of one layout: every folder a child may write to lies inside `dir`. */
function makeSandbox(dir, parentEnv) {
  const at = (...parts) => {
    const path = join(dir, ...parts);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const home = at('home');
  // a short name: on macOS the control socket lives below the temp folder and its path has a small limit
  const temp = at('t');
  const env = {
    ...scrubbedEnv({ tripwireDir: at('shims'), env: parentEnv }),
    HOME: home,
    USERPROFILE: home,
    APPDATA: at('home', 'AppData', 'Roaming'),
    LOCALAPPDATA: at('home', 'AppData', 'Local'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    CLAUDE_CONFIG_DIR: at('claude-config'),
    MCS_HOME: at('mcs-home'),
    MCS_HOOK_DISABLE: '1',
  };
  if (WINDOWS) {
    const drive = parse(home).root.slice(0, 2);
    Object.assign(env, { HOMEDRIVE: drive, HOMEPATH: home.slice(drive.length) });
  }
  return { env, temp, repo: at('repo'), shims: join(dir, 'shims') };
}

/** The version folder of the simulated plugin cache: the plugin manifest's, else the bundle's. */
function versionOf(tree) {
  const candidates = [
    [join(tree, '.claude-plugin', 'plugin.json'), 'version'],
    [join(tree, 'skills', SKILL_NAME, 'bundle', '.mcs-build.json'), 'runtimeVersion'],
  ];
  for (const [file, key] of candidates) {
    try {
      const version = JSON.parse(readFileSync(file, 'utf8'))[key];
      if (typeof version === 'string' && /^\d[\w.+-]*$/.test(version)) return version;
    } catch {
      // the next file
    }
  }
  return '0.0.0';
}

/** Puts the skill where the layout has it and returns that folder. */
async function setUp(layout, { tree, dir, box }) {
  const checkedOut = join(tree, 'skills', SKILL_NAME);
  let skillDir = checkedOut;
  if (layout === 'install') {
    const dest = join(dir, 'skills');
    const result = await runCommand(process.execPath, [join(tree, 'install.mjs'), '--dest', dest], {
      env: box.env,
      cwd: dir,
      timeoutMs: STEP_TIMEOUT_MS,
    });
    if (result.code !== 0) throw new Error(`install.mjs exited ${String(result.code)}:\n${tailOf(result.output)}`);
    skillDir = join(dest, SKILL_NAME);
  } else if (layout === 'cache') {
    const plugin = 'session-monitor';
    skillDir = join(dir, 'plugin cache', plugin, plugin, versionOf(tree));
    cpSync(checkedOut, skillDir, { recursive: true });
  }
  const launcher = join(skillDir, 'scripts', LAUNCHER_FILE);
  if (!existsSync(launcher)) throw new Error(`there is no launcher at ${launcher}`);
  return skillDir;
}

function fetchIndex(port) {
  return new Promise((done, failed) => {
    const req = request({ host: '127.0.0.1', port, path: '/', agent: false, timeout: 10_000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('error', failed);
      res.on('end', () => done({ status: res.statusCode, type: String(res.headers['content-type']), body }));
    });
    req.on('error', failed);
    req.on('timeout', () => req.destroy(new Error('the web index did not answer')));
    req.end();
  });
}

/** The steps beyond the shared lifecycle, run while the server is up. */
function extraChecks({ skillDir, box, port }) {
  const task = ['--task', SLUG, '--repo', box.repo];
  const node = async (args) => {
    const result = await runCommand(process.execPath, args, {
      env: box.env,
      cwd: box.repo,
      timeoutMs: STEP_TIMEOUT_MS,
    });
    if (result.code !== 0) throw new Error(`exit ${String(result.code)}:\n${tailOf(result.output)}`);
    return result;
  };
  return async ({ run, check }) => {
    await run('doctor', ['doctor', ...task]);
    await check('hook-stub', async () => {
      // the stub prints nothing when it finds no handler to import
      const { stdout } = await node([join(skillDir, 'scripts', 'mcs-hook.mjs'), '--version']);
      if (!/^\d+\.\d+\.\d+/.test(stdout)) throw new Error(`the hook stub printed no version: "${tailOf(stdout)}"`);
    });
    await check('hooks-dry-run', async () => {
      const folder = join(box.temp, 'hooks-dry-run');
      mkdirSync(folder, { recursive: true });
      // any name serves the dry run; only the hooks installer names the settings files of Claude Code (SEC-24)
      const target = join(folder, 'dry-run-target.json');
      const launcher = join(skillDir, 'scripts', LAUNCHER_FILE);
      await node([launcher, 'hooks', 'install', ...task, '--dry-run', '--settings-file', target]);
      const written = [
        ...readdirSync(folder).map((name) => join(folder, name)),
        ...[join(box.env.MCS_HOME, 'hooks')].filter((path) => existsSync(path)),
      ];
      if (written.length > 0) throw new Error(`the dry run wrote ${written.join(', ')}`);
    });
    await check('web-index', async () => {
      const { status, type, body } = await fetchIndex(port);
      if (status !== 200 || !type.startsWith('text/html') || !/<!doctype html/i.test(body)) {
        throw new Error(`GET / answered ${String(status)} ${type}`);
      }
    });
  };
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** Waits for the server process to end; one that does not is killed, and that is the failure. */
async function assertGone(pid) {
  if (pid === undefined) throw new Error('start printed no process id, so no process could be checked');
  const deadline = Date.now() + GONE_TIMEOUT_MS;
  while (alive(pid)) {
    if (Date.now() >= deadline) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // gone after all, or not ours to end
      }
      throw new Error(`process ${String(pid)} was still running after stop`);
    }
    await new Promise((done) => setTimeout(done, 50));
  }
}

async function runLayout(layout, { tree, work, options, parentEnv, record }) {
  const dir = join(work, layout);
  const box = makeSandbox(dir, parentEnv);
  const gate = async (step, verify) => {
    const since = Date.now();
    try {
      await verify();
      record(layout, step, true, Date.now() - since, '');
      return true;
    } catch (error) {
      record(layout, step, false, Date.now() - since, error instanceof Error ? error.message : String(error));
      return false;
    }
  };

  let skillDir;
  let port;
  const ready = await gate('setup', async () => {
    skillDir = await setUp(layout, { tree, dir, box });
    port = await freePort(options.portBase);
  });
  if (ready) {
    const records = await lifecycle({
      launcher: join(skillDir, 'scripts', LAUNCHER_FILE),
      env: box.env,
      repo: box.repo,
      port,
      slug: SLUG,
      timeoutMs: STEP_TIMEOUT_MS,
      whileRunning: extraChecks({ skillDir, box, port }),
    });
    for (const { step, ok, ms, code, tail } of records) {
      record(layout, step, ok, ms, ok ? '' : `${code === null ? '' : `exit ${String(code)}: `}${tail}`);
    }
    const start = records.find((entry) => entry.step === 'start');
    if (start !== undefined && (start.ok || start.pid !== undefined)) {
      await gate('process-gone', () => assertGone(start.pid));
    }
  }
  // the folder of the layout and the folder the skill ran from (in the clone layout it lies in the tree)
  await gate('no-npm', () =>
    assertNoNpm({
      tripwireLog: tripwireLogOf(box.shims),
      roots: skillDir === undefined ? [dir] : [dir, skillDir],
    }),
  );
}

/** Temp paths and the home folder carry the user's name: the summary is meant to be passed on. */
function sanitized(text, roots) {
  let out = text;
  for (const [path, placeholder] of roots) {
    // as inside a JSON string (what `status` prints: doubled backslashes), as is, and with forward slashes
    const forms = [JSON.stringify(path).slice(1, -1), path, path.replaceAll('\\', '/')];
    for (const form of forms) out = out.replaceAll(form, placeholder);
  }
  return out;
}

/** The `mcs.ci-run/1` document: one gate for the source and one per layout and step. */
function summaryOf(layouts, results, roots) {
  const names = ['source', ...layouts.flatMap((layout) => LAYOUT_STEPS.map((step) => `${layout}/${step}`))];
  const gates = names.map((name) => {
    const found = results.get(name);
    if (found === undefined) return { name, result: 'not-run', ms: 0 };
    return { name, result: found.ok ? 'pass' : 'fail', ms: Math.max(0, Math.round(found.ms)) };
  });
  const failed = gates.find((gate) => gate.result === 'fail');
  return {
    schema: 'mcs.ci-run/1',
    result: gates.every((gate) => gate.result === 'pass') ? 'pass' : 'fail',
    gates,
    failedGate: failed?.name ?? null,
    tail: failed === undefined ? [] : sanitized(results.get(failed.name).detail, roots).split(/\r?\n/),
  };
}

/** Runs the smoke and returns the exit code. `io` carries `env`, `stdout`, `stderr` and, for the tests, `repo`. */
export async function runCleanCloneSmoke(argv, io) {
  const parsed = parseArgs(argv);
  if (parsed.usage !== undefined) {
    io.stderr.write(`ERROR: ${parsed.usage}\n${USAGE}\n`);
    return 2;
  }
  const { options } = parsed;
  const say = (line) => io.stdout.write(`${line}\n`);
  const results = new Map();
  const record = (layout, step, ok, ms, detail) => {
    const name = layout === null ? step : `${layout}/${step}`;
    results.set(name, { ok, ms, detail });
    say(`clean-clone-smoke: ${layout === null ? '' : `${layout}: `}${step}: ${ok ? 'ok' : 'FAIL'}`);
    if (!ok) say(detail);
  };

  // on macOS the usual temp folder is so long that the control socket of a temp folder below it would not fit
  const base = process.platform === 'darwin' ? '/tmp' : tmpdir();
  const made = mkdtempSync(join(base, 'mcs-cc-'));
  const work = realpathSync.native(made);
  const since = Date.now();
  try {
    let tree;
    try {
      if (options.source === undefined) {
        tree = join(work, 'tree');
        const sha = await cloneRef(resolve(io.repo ?? join(RUNTIME_ROOT, '..')), options.ref, tree, io.env);
        say(`clean-clone-smoke: cloned ${options.ref} (${sha})`);
      } else {
        tree = realpathSync.native(resolve(options.source));
      }
      record(null, 'source', true, Date.now() - since, '');
    } catch (error) {
      tree = undefined;
      record(null, 'source', false, Date.now() - since, error instanceof Error ? error.message : String(error));
    }
    if (tree !== undefined) {
      for (const layout of options.layouts) {
        try {
          await runLayout(layout, { tree, work, options, parentEnv: io.env, record });
        } catch (error) {
          record(layout, 'setup', false, 0, error instanceof Error ? error.message : String(error));
        }
      }
    }
  } finally {
    if (options.keep) say(`clean-clone-smoke: kept ${work}`);
    else {
      try {
        rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch (error) {
        say(`clean-clone-smoke: could not remove ${work} (${error.code ?? error.message})`);
      }
    }
  }

  const summary = summaryOf(options.layouts, results, [
    [work, '<work>'],
    [made, '<work>'],
    [homedir(), '<home>'],
  ]);
  if (options.summaryJson !== undefined) {
    const file = resolve(options.summaryJson);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);
  }
  say(`clean-clone-smoke: ${summary.result === 'pass' ? 'PASS' : `FAIL (${summary.failedGate ?? 'incomplete'})`}`);
  return summary.result === 'pass' ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await runCleanCloneSmoke(process.argv.slice(2), {
    env: process.env,
    stdout: process.stdout,
    stderr: process.stderr,
  });
}
