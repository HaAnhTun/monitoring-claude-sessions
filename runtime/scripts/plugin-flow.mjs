// The plugin install test (ADR 0061, ADR 0076 decision 5): installs the plugin of a checkout the way a user does, with the
// `claude plugin` commands under temp folders, and proves that the installed copy works with no package manager. Plain ESM,
// `node:*` imports only.
//
//   node scripts/plugin-flow.mjs [--source <repo>] [--claude <path>] [--max-mb <n>] [--keep] [--release] [--summary-json <file>]
//
// Exit codes: 0 pass, 1 fail, 2 usage, 77 skipped (no `claude`, or a `claude` without the `plugin` command).
//
// Every child gets its home, its Claude config folder, its monitor home and its temp folder inside one temp root; this script
// never looks at the real ones. `validate --strict` runs on the marketplace file of the checkout and on copies: the plugin
// folders of the repository without the development files (a root CLAUDE.md is a warning), and the skill folder as a skill of a
// project (a folder without a manifest is not accepted on its own).
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, parse, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { isInside, realOf, SKILL_NAME } from '../../install.mjs';
// The source file itself (Node strips its types): this script needs no build and no installed package.
import { CLI_NAME } from '../packages/shared/src/product.ts';
import { RUNTIME_ROOT } from './lib.mjs';
import { assertNoNpm, lifecycle, runCommand, scrubbedEnv, tailOf, tripwireLogOf } from './smoke-flow.mjs';

const SKIP_EXIT = 77;
const DEFAULT_MAX_MB = 15;
const PORTS = [18850, 18899];
const CLAUDE_TIMEOUT_MS = 180_000;
const WINDOWS = process.platform === 'win32';

/** The parts of a repository that make up a plugin; everything else is development material. */
const PLUGIN_PARTS = [
  '.claude-plugin',
  'skills',
  'agents',
  'commands',
  'hooks',
  'output-styles',
  '.mcp.json',
  '.lsp.json',
  'assets',
];
const REQUIRED_FILES = [
  'SKILL.md',
  'scripts/caw.mjs',
  'scripts/mcs.mjs',
  'config/defaults.json',
  'runtime/defaults.json',
];
/** What may appear or change in the temp root while the flow runs; everything else is a write outside the expected install. */
const EXPECTED_CHANGES = [
  /^claude-config\/(?:plugins|backups)(?:\/|$)/,
  /^claude-config\/(?:settings\.json|\.claude\.json[^/]*)$/,
  /^mcs-home\//,
  /^repo\/\.claude(?:\/|$)/,
  /^tmp\//,
  /^shims\/tripwire\.log$/,
];

const USAGE =
  'usage: node scripts/plugin-flow.mjs [--source <repo>] [--claude <path>] [--max-mb <n>] [--keep] [--release] ' +
  '[--summary-json <file>]';

class Skip extends Error {}

function parseArgs(argv) {
  const options = {
    source: resolve(RUNTIME_ROOT, '..'),
    claude: undefined,
    maxMb: DEFAULT_MAX_MB,
    keep: false,
    release: false,
    summaryJson: undefined,
  };
  const valued = { '--source': 'source', '--claude': 'claude', '--max-mb': 'maxMb', '--summary-json': 'summaryJson' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--keep') options.keep = true;
    else if (arg === '--release') options.release = true;
    else if (Object.hasOwn(valued, arg)) {
      const value = argv[(i += 1)];
      if (value === undefined || value === '' || value.startsWith('--')) return { usage: `${arg} needs a value` };
      options[valued[arg]] = value;
    } else return { usage: `unknown argument: ${arg}` };
  }
  options.maxMb = Number(options.maxMb);
  if (!(options.maxMb > 0)) return { usage: '--max-mb needs a positive number' };
  return { options };
}

/** How to start the program behind `file` without a shell: a script runs with this Node, an npm `.cmd` shim is followed. */
function commandOf(file) {
  const real = realpathSync(file);
  if (/\.[cm]?js$/i.test(real)) return [process.execPath, real];
  if (/\.(?:cmd|bat)$/i.test(real)) {
    // A shim for a script also names the Node beside itself (`IF EXIST "%dp0%\node.exe"`), which is never the program. The
    // lookahead takes in the separator: placed after the optional `\\?`, the match would backtrack into it.
    const target = /"%(?:dp0%|~dp0)(?!\\?node\.exe")\\?([^"]+\.(?:exe|[cm]?js))"/i.exec(readFileSync(real, 'utf8'));
    if (target === null) throw new Error(`${real} is a shim of an unknown form: name the program with --claude`);
    return commandOf(join(dirname(real), target[1]));
  }
  if (!WINDOWS && /^#!.*\bnode\b/.test(readFileSync(real, 'utf8').slice(0, 200))) return [process.execPath, real];
  return [real];
}

export function findClaude(explicit, env) {
  const path = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '';
  const names = WINDOWS ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const candidates =
    explicit === undefined
      ? path
          .split(delimiter)
          .filter((dir) => dir !== '')
          .flatMap((dir) => names.map((name) => join(dir, name)))
      : [resolve(explicit)];
  const found = candidates.find((file) => existsSync(file) && statSync(file).isFile());
  if (found === undefined) throw new Skip(`claude was not found${explicit === undefined ? ' on PATH' : ''}`);
  return commandOf(found);
}

/** Every entry below `root` as `relative path -> size` (a folder is -1); links are listed, never followed. */
function listing(root, prefix = '', entries = new Map()) {
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      entries.set(path, -1);
      listing(root, path, entries);
    } else entries.set(path, entry.isFile() ? statSync(join(root, path)).size : -2);
  }
  return entries;
}

function unexpectedChanges(before, after) {
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
    (path) => before.get(path) !== after.get(path),
  );
  return changed.filter((path) => !EXPECTED_CHANGES.some((pattern) => pattern.test(path))).sort();
}

/** The problems of the installed plugin folder: what is missing, what must not be there, and its size. */
function checkInstalledFolder(dir, { release, maxMb }) {
  const entries = listing(dir);
  const problems = [];
  const required = release ? [...REQUIRED_FILES, 'LICENSE.txt'] : REQUIRED_FILES;
  for (const file of required) if (!(entries.get(file) >= 0)) problems.push(`missing file: ${file}`);
  if (entries.get('bundle') !== -1) problems.push('missing folder: bundle/');
  let bytes = 0;
  for (const [path, size] of entries) {
    if (size > 0) bytes += size;
    if (size === -2) problems.push(`not a file or folder: ${path}`);
    const forbidden =
      ['node_modules', '.git'].includes(basename(path)) ||
      path === 'docs' ||
      (path.startsWith('runtime/') && path !== 'runtime/defaults.json');
    if (forbidden) problems.push(`must not be installed: ${path}`);
  }
  const mb = bytes / (1024 * 1024);
  if (mb > maxMb) problems.push(`the folder is ${mb.toFixed(2)} MB, over the budget of ${String(maxMb)} MB`);
  return { problems, mb, files: [...entries.values()].filter((size) => size >= 0).length };
}

function isFree(port) {
  return new Promise((done) => {
    const probe = createServer();
    probe.once('error', () => done(false));
    probe.listen({ port, host: '127.0.0.1', exclusive: true }, () => probe.close(() => done(true)));
  });
}

async function freePort() {
  for (let port = PORTS[0]; port <= PORTS[1]; port += 1) if (await isFree(port)) return port;
  throw new Error(`no free port in ${String(PORTS[0])}-${String(PORTS[1])}`);
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** The temp root of one run and the environment of its children: every folder a child may write to lies inside the root. */
function makeSandbox(parentEnv) {
  const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'mcs-plugin-')));
  const at = (...parts) => {
    const dir = join(work, ...parts);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  const home = at('home');
  const temp = at('tmp');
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
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  if (WINDOWS) {
    const drive = parse(home).root.slice(0, 2);
    Object.assign(env, { HOMEDRIVE: drive, HOMEPATH: home.slice(drive.length) });
  }
  return { work, env, cwd: at('cwd'), repo: at('repo'), stage: at('stage'), skillStage: at('skill-stage') };
}

/** Copies what `validate --strict` looks at (see the header) before the first listing of the temp root. */
function stageCopies(source, skillDir, box) {
  for (const part of PLUGIN_PARTS) {
    if (existsSync(join(source, part))) cpSync(join(source, part), join(box.stage, part), { recursive: true });
  }
  cpSync(skillDir, join(box.skillStage, '.claude', 'skills', SKILL_NAME), { recursive: true });
}

/** The steps in order; each returns a short detail line or throws. The first failure ends the list. */
function stepsOf({ options, source, manifest, id, box, port, claude }) {
  const plugin = async (args) => {
    const result = await claude(['plugin', ...args]);
    if (result.code !== 0) {
      throw new Error(`claude plugin ${args.join(' ')} exited ${String(result.code)}:\n${tailOf(result.output)}`);
    }
    return result;
  };
  const listed = async () => {
    const result = await plugin(['list', '--json']);
    return JSON.parse(result.stdout);
  };
  let installed;

  return [
    [
      'validate',
      async () => {
        const targets = [
          join(source, '.claude-plugin', 'marketplace.json'),
          box.stage,
          join(box.stage, '.claude-plugin', 'plugin.json'),
          join(box.skillStage, '.claude'),
        ];
        for (const target of targets) await plugin(['validate', '--strict', target]);
        return `${String(targets.length)} targets passed --strict`;
      },
    ],
    [
      'marketplace-add',
      async () => {
        await plugin(['marketplace', 'add', source, '--scope', 'user', '--json']);
        return source;
      },
    ],
    [
      'install',
      async () => {
        await plugin(['install', id, '--scope', 'user', '-y', '--json']);
        return id;
      },
    ],
    [
      'installed-folder',
      async () => {
        const entry = (await listed()).find((candidate) => candidate.id === id);
        if (entry === undefined) throw new Error(`plugin list does not show ${id}`);
        installed = entry.installPath;
        const cache = join(box.env.CLAUDE_CONFIG_DIR, 'plugins', 'cache');
        if (typeof installed !== 'string' || !isInside(realOf(installed), realOf(cache))) {
          throw new Error(`the install path ${String(installed)} is not in the plugin cache of the temp config folder`);
        }
        const { problems, mb, files } = checkInstalledFolder(installed, options);
        if (problems.length > 0) throw new Error(problems.join('\n'));
        return `${String(files)} files, ${mb.toFixed(2)} MB`;
      },
    ],
    [
      'launcher',
      async () => {
        const launcher = join(installed, 'scripts', 'caw.mjs');
        const records = await lifecycle({ launcher, env: box.env, repo: box.repo, port });
        const failed = records.filter((record) => !record.ok);
        if (failed.length > 0) {
          throw new Error(
            failed.map((record) => `${record.step} (exit ${String(record.code)}): ${record.tail}`).join('\n'),
          );
        }
        const version = records[0].output.trim();
        if (version !== `${CLI_NAME} ${manifest.version}`) {
          throw new Error(`--version printed "${version}", the plugin version is ${manifest.version}`);
        }
        return `${records.map((record) => record.step).join(', ')} on port ${String(port)}`;
      },
    ],
    [
      'details',
      async () => {
        const { stdout } = await plugin(['details', manifest.name]);
        if (!/Skills \(1\)/.test(stdout) || !stdout.includes(SKILL_NAME)) {
          throw new Error(`plugin details does not list the one skill ${SKILL_NAME}:\n${tailOf(stdout)}`);
        }
        return 'one skill';
      },
    ],
    [
      'uninstall',
      async () => {
        await plugin(['uninstall', id, '--scope', 'user', '--json']);
        // Claude Code lists its built-in plugins too
        const left = (await listed()).filter((entry) => !String(entry.id).endsWith('@builtin'));
        if (left.length > 0) throw new Error(`still listed after uninstall: ${left.map((e) => e.id).join(', ')}`);
        return 'nothing but built-in plugins is listed';
      },
    ],
  ];
}

async function flow(options, env, box, record, say) {
  const source = realOf(options.source);
  const manifest = readJson(join(source, '.claude-plugin', 'plugin.json'));
  const marketplace = readJson(join(source, '.claude-plugin', 'marketplace.json'));
  const entry = marketplace.plugins.find((candidate) => candidate.name === manifest.name);
  if (entry === undefined) throw new Error(`marketplace.json has no plugin ${manifest.name}`);
  const skillDir = join(source, entry.source);
  const command = findClaude(options.claude, env);
  const claude = (args) =>
    runCommand(command[0], [...command.slice(1), ...args], {
      env: box.env,
      cwd: box.cwd,
      timeoutMs: CLAUDE_TIMEOUT_MS,
    });

  stageCopies(source, skillDir, box);
  const before = listing(box.work);

  const version = await claude(['--version']);
  const help = version.code === 0 ? await claude(['plugin', '--help']) : version;
  // a claude that does not answer in time is a failure, not a missing command
  if (version.code === 0 && help.code !== null && (help.code !== 0 || !/\bmarketplace\b/.test(help.output))) {
    throw new Skip('this claude has no plugin command');
  }
  const answered = version.code === 0 && help.code === 0;
  if (!record('claude-version', answered, tailOf((answered ? version : help).output))) return;

  const port = await freePort();
  say(`plugin-flow: port ${String(port)}`);
  const id = `${manifest.name}@${marketplace.name}`;
  let passed = true;
  for (const [name, step] of stepsOf({ options, source, manifest, id, box, port, claude })) {
    try {
      record(name, true, await step());
    } catch (error) {
      passed = record(name, false, error instanceof Error ? error.message : String(error));
      break;
    }
  }
  if (passed) {
    const outside = unexpectedChanges(before, listing(box.work));
    passed = record(
      'temp-roots',
      outside.length === 0,
      outside.length === 0 ? 'only the expected files changed' : `unexpected: ${outside.slice(0, 20).join(', ')}`,
    );
  }
  // after a failure only the tripwire is read: it may name the cause
  try {
    assertNoNpm({ tripwireLog: tripwireLogOf(join(box.work, 'shims')), roots: passed ? [box.work] : [] });
    if (passed) record('no-npm', true, 'no tripwire call, no node_modules');
  } catch (error) {
    record('no-npm', false, error.message);
  }
}

/** Runs the flow and returns the exit code. `io` carries `env`, `stdout` and `stderr`. */
export async function runPluginFlow(argv, io) {
  const parsed = parseArgs(argv);
  if (parsed.usage !== undefined) {
    io.stderr.write(`ERROR: ${parsed.usage}\n${USAGE}\n`);
    return 2;
  }
  const { options } = parsed;
  const say = (line) => io.stdout.write(`${line}\n`);
  const steps = [];
  const record = (step, ok, detail) => {
    steps.push({ step, ok, detail });
    say(`plugin-flow: ${step}: ${ok ? 'ok' : 'FAIL'}${detail === '' ? '' : ` (${detail})`}`);
    return ok;
  };
  let skipped = null;
  let box;
  try {
    box = makeSandbox(io.env);
    await flow(options, io.env, box, record, say);
  } catch (error) {
    if (error instanceof Skip) skipped = error.message;
    else record('setup', false, error instanceof Error ? error.message : String(error));
  }
  const exit = skipped !== null ? SKIP_EXIT : steps.length > 0 && steps.every((step) => step.ok) ? 0 : 1;
  if (options.summaryJson !== undefined) {
    const summary = { schema: 'mcs.plugin-flow/1', exit, skipped, root: box?.work ?? null, steps };
    writeFileSync(resolve(options.summaryJson), `${JSON.stringify(summary, null, 2)}\n`);
  }
  if (box !== undefined) {
    if (options.keep) say(`plugin-flow: kept ${box.work}`);
    else rmSync(box.work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  say(`plugin-flow: ${exit === 0 ? 'PASS' : exit === SKIP_EXIT ? `SKIPPED: ${skipped}` : 'FAIL'}`);
  return exit;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await runPluginFlow(process.argv.slice(2), {
    env: process.env,
    stdout: process.stdout,
    stderr: process.stderr,
  });
}
