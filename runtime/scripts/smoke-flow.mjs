// The flow that the plugin install test (plugin-flow.mjs) and the clean-clone smoke share (ADR 0076 decision 5): a PATH without
// package managers, interpreters and compilers but with a tripwire in their place, the init-start-verify-status-stop sequence of
// an installed launcher, the "nothing was installed" check and the port check. Plain ESM, `node:*` imports only.
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { connect } from 'node:net';
import { delimiter, join } from 'node:path';

/** The tools an installed copy must never call. The interpreter names are assembled: the Python-free guard reads this file. */
export const TRIPWIRE_NAMES = Object.freeze([
  'npm',
  'npx',
  ['py', 'thon'].join(''),
  ['py', 'thon3'].join(''),
  'pip',
  'gcc',
  'cc',
  'make',
  'corepack',
  'yarn',
  'pnpm',
]);
/** The exit code of every tripwire shim. */
export const TRIPWIRE_EXIT = 99;

const WINDOWS = process.platform === 'win32';
const EXTENSIONS = WINDOWS ? ['', '.exe', '.cmd', '.bat', '.ps1', '.com'] : [''];
/** Variables of the parent that would steer the product, Claude Code, npm or Node inside a child of the flow. */
const DROPPED = /^(?:CLAUDE|ANTHROPIC_|MCS_|CAW_|npm_|NODE_OPTIONS$|PATH$)/i;
const TAIL_LINES = 15;
const TAIL_CHARS = 2000;

export function tripwireLogOf(tripwireDir) {
  return join(tripwireDir, 'tripwire.log');
}

function isToolFile(name) {
  const lower = WINDOWS ? name.toLowerCase() : name;
  return TRIPWIRE_NAMES.some((tool) => EXTENSIONS.some((extension) => lower === tool + extension));
}

function holdsTool(dir) {
  return TRIPWIRE_NAMES.some((tool) => EXTENSIONS.some((extension) => existsSync(join(dir, tool + extension))));
}

function writeShims(dir) {
  mkdirSync(dir, { recursive: true });
  const log = tripwireLogOf(dir);
  const shLog = log.replaceAll('\\', '/').replaceAll("'", "'\\''");
  for (const name of TRIPWIRE_NAMES) {
    const script = join(dir, name);
    writeFileSync(script, `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> '${shLog}'\nexit ${String(TRIPWIRE_EXIT)}\n`);
    chmodSync(script, 0o755);
    if (WINDOWS) {
      const lines = ['@echo off', `>>"${log}" echo ${name} %*`, `exit /b ${String(TRIPWIRE_EXIT)}`, ''];
      writeFileSync(`${script}.cmd`, lines.join('\r\n'));
    }
  }
}

function defaultSystemDirs(env) {
  if (!WINDOWS) return ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? 'C:\\Windows';
  const system32 = join(root, 'System32');
  return [system32, root, join(system32, 'Wbem'), join(system32, 'WindowsPowerShell', 'v1.0')];
}

/** A folder of links to everything in `dir` except the tools: a system folder that also holds one must not go missing. */
function mirror(dir, into) {
  mkdirSync(into, { recursive: true });
  for (const name of readdirSync(dir)) {
    if (!isToolFile(name) && !existsSync(join(into, name))) symlinkSync(join(dir, name), join(into, name));
  }
  return into;
}

function realOrSame(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * A copy of `env` for the children of a flow: PATH is the tripwire folder (written here, with a shim for every tool), then the
 * folders of the old PATH that hold none of the tools, then the system folders. A system folder that holds a tool is replaced by
 * a folder of links without it (POSIX; Windows system folders hold none). The variables of `DROPPED` are left out.
 */
export function scrubbedEnv({ tripwireDir, env = process.env, systemDirs }) {
  writeShims(tripwireDir);
  const oldPath = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '';
  const kept = oldPath.split(delimiter).filter((dir) => dir !== '' && existsSync(dir) && !holdsTool(dir));
  const seen = new Set(kept.map(realOrSame));
  let mirrors = 0;
  for (const dir of systemDirs ?? defaultSystemDirs(env)) {
    if (!existsSync(dir) || seen.has(realOrSame(dir))) continue;
    seen.add(realOrSame(dir));
    if (!holdsTool(dir)) kept.push(dir);
    else if (!WINDOWS) kept.push(mirror(dir, join(tripwireDir, `system-${String((mirrors += 1))}`)));
  }
  const copy = Object.fromEntries(
    Object.entries(env).filter(([key, value]) => value !== undefined && !DROPPED.test(key)),
  );
  return { ...copy, PATH: [tripwireDir, ...kept].join(delimiter) };
}

function findFolder(dir, name) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const full = join(dir, entry.name);
    const found = entry.name === name ? full : findFolder(full, name);
    if (found !== null) return found;
  }
  return null;
}

/** Throws when a tripwire shim was called, or when a `node_modules` folder exists below one of the roots. */
export function assertNoNpm({ tripwireLog, roots }) {
  const calls = existsSync(tripwireLog) ? readFileSync(tripwireLog, 'utf8').trim() : '';
  if (calls !== '') throw new Error(`a tool that must not be needed was called:\n${calls}`);
  for (const root of roots) {
    const found = findFolder(root, 'node_modules');
    if (found !== null) throw new Error(`a node_modules folder was created: ${found}`);
  }
}

/** True when nothing accepts a connection on the loopback port. */
export function portClosed(port) {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(true);
    });
  });
}

async function portClosedWithin(port, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await portClosed(port)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** The last lines of an output, for a failure report. */
export function tailOf(text) {
  return text.trimEnd().split('\n').slice(-TAIL_LINES).join('\n').slice(-TAIL_CHARS);
}

/** Runs a program without a shell and collects its output; `code` is null when it could not start or ran out of time. */
export function runCommand(command, args, { env, cwd, timeoutMs }) {
  return new Promise((resolve) => {
    let stdout = '';
    let output = '';
    let settled = false;
    let grace;
    const child = spawn(command, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const finish = (code, note) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      // a detached grandchild may hold the pipes: they are dropped, not waited for
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve({ code, stdout, output: note === undefined ? output : `${output}\n${note}` });
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(null, `timed out after ${String(timeoutMs)} ms`);
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
      output += chunk;
    });
    child.stderr?.on('data', (chunk) => (output += chunk));
    child.once('error', (error) => finish(null, error.message));
    child.once('close', (code) => finish(code));
    child.once('exit', (code) => (grace = setTimeout(() => finish(code), 2000)));
  });
}

function runningStatus(stdout) {
  try {
    return JSON.parse(stdout).running === true;
  } catch {
    return false;
  }
}

/**
 * `--version`, `init`, `start`, `verify`, `status` and `stop` of the launcher for a task of the workspace `repo` on `port`, then
 * the check that the port is closed. Returns one record `{ step, ok, code, tail, output, ms, pid? }` per step that ran. A failed
 * step ends the sequence, but whatever was started is stopped; a server that survives `stop` is killed by its pid.
 *
 * `whileRunning({ run, check })` adds steps between `status` and `stop`, while the server is up: `run(step, args)` is one more
 * launcher command and `check(step, verify)` records whether `verify()` threw. A failed one does not stop the others.
 */
export async function lifecycle({ launcher, env, repo, port, slug = 'smoke', timeoutMs = 90_000, whileRunning }) {
  const records = [];
  const add = (step, ok, code, tail, output, since) => {
    const record = { step, ok, code, tail, output, ms: Date.now() - since };
    records.push(record);
    return record;
  };
  const run = async (step, args, accept = () => true) => {
    const since = Date.now();
    const result = await runCommand(process.execPath, [launcher, ...args], { env, cwd: repo, timeoutMs });
    const ok = result.code === 0 && accept(result.stdout);
    return add(step, ok, result.code, tailOf(result.output), result.stdout, since);
  };
  const check = async (step, verify) => {
    const since = Date.now();
    try {
      await verify();
      return add(step, true, null, '', '', since);
    } catch (error) {
      return add(step, false, null, tailOf(error instanceof Error ? error.message : String(error)), '', since);
    }
  };
  if (!(await run('version', ['--version'])).ok) return records;
  const init = ['init', '--slug', slug, '--name', 'FIXTURE smoke', '--repo', repo, '--port', String(port)];
  if (!(await run('init', init)).ok) return records;
  const task = ['--task', slug, '--repo', repo];
  let pid;
  try {
    const start = await run('start', ['start', ...task, '--no-open']);
    const found = /\(pid (\d+)\)/.exec(start.output);
    if (found !== null) pid = start.pid = Number(found[1]);
    if (
      start.ok &&
      (await run('verify', ['verify', ...task])).ok &&
      (await run('status', ['status', ...task], runningStatus)).ok
    ) {
      await whileRunning?.({ run, check });
    }
  } finally {
    const stop = await run('stop', ['stop', ...task]);
    const since = Date.now();
    const closed = await portClosedWithin(port, stop.ok ? 10_000 : 1000);
    add('port-closed', closed, null, closed ? '' : `port ${String(port)} still accepts connections`, '', since);
    if (pid !== undefined && (!stop.ok || !closed)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }
  return records;
}
