// The testkit command line (06 6.4): writes the demo, one scenario or a big transcript to a folder for manual runs, docs and
// the skill verification. It writes only below `--out`, never into a Claude home, the home folder or this checkout, and it
// installs nothing. Exit 0 success, 1 failure (nothing written when a guard refuses), 2 usage.
//
//   node packages/testkit/dist/cli.js list|demo|scenario|big
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, type ParseArgsConfig } from 'node:util';

import { buildDemo, DEMO_LETTERS, type DemoLetter } from './demo.ts';
import { skillRoot } from './processes.ts';
import { buildScenario, listScenarios, SCENARIO_IDS, type ScenarioId } from './scenarios/index.ts';
import { writeFixtureMarker } from './temp.ts';
import { bigTranscript, detUuid } from './transcript.ts';
import { buildTaskWorkspace } from './workspace.ts';

export interface TestkitCliIo {
  env: Readonly<Record<string, string | undefined>>;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const USAGE = `usage: cli.js list
       cli.js demo --out <dir> [--now <ISO|epochMs>] [--letters A,B,C] [--with-hooks] [--with-workspace] [--port 18900-18999] [--force]
       cli.js scenario --id <id> --out <dir> [--now <ISO|epochMs>] [--with-hooks] [--with-workspace] [--port 18900-18999] [--force]
                       [--live-pids <pid,pid>]
       cli.js big --out <file.jsonl> [--mb 70] [--seed 1] [--huge-line-kb 1285] [--force]
`;

const WORKSPACE_SLUG = 'demo';
/** The folders of a Node workspace (01 1.1): `start` needs `data`, which `buildTaskWorkspace` does not create. */
const WORKSPACE_FOLDERS = ['audit', 'data', 'logs', 'run'];
const DEFAULT_PORT = 18_920;
const PORT_MIN = 18_900;
const PORT_MAX = 18_999;
const MIB = 1024 * 1024;
const BIG_DEFAULT_MB = 70;
const BIG_MAX_MB = 1024;
/** The longest line the survey saw (05 4.4). */
const BIG_DEFAULT_HUGE_LINE_BYTES = 1_315_795;

const STRING = { type: 'string' } as const;
const FLAG = { type: 'boolean' } as const;
const FOLDER_OPTIONS = {
  out: STRING,
  now: STRING,
  port: STRING,
  'with-hooks': FLAG,
  'with-workspace': FLAG,
  force: FLAG,
} as const;
const OPTIONS = {
  list: {},
  demo: { ...FOLDER_OPTIONS, letters: STRING },
  scenario: { ...FOLDER_OPTIONS, id: STRING, 'live-pids': STRING },
  big: { out: STRING, mb: STRING, seed: STRING, 'huge-line-kb': STRING, force: FLAG },
} as const;

type Command = keyof typeof OPTIONS;
type Values = Partial<Record<string, string | boolean>>;

class UsageError extends Error {}
class Refusal extends Error {}

const text = (values: Values, name: string): string | undefined => {
  const value = values[name];
  return typeof value === 'string' ? value : undefined;
};

function required(values: Values, name: string): string {
  const value = text(values, name);
  if (value === undefined || value === '') throw new UsageError(`--${name} is required`);
  return value;
}

// ---- guards --------------------------------------------------------------------------------------------------------------

/** The real path of the deepest part of `path` that exists, with the rest appended. */
function canonical(path: string): string {
  const absolute = resolve(path);
  if (existsSync(absolute)) return realpathSync.native(absolute);
  const parent = dirname(absolute);
  return parent === absolute ? absolute : join(canonical(parent), basename(absolute));
}

const fold = (path: string): string =>
  process.platform === 'win32' || process.platform === 'darwin' ? path.toLowerCase() : path;

/** True when `child` is `parent` or lies below it. */
function isWithin(child: string, parent: string): boolean {
  const rel = relative(fold(canonical(parent)), fold(canonical(child)));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * The home folders the environment names (both variables: a POSIX shell on Windows may set them apart). This package never
 * asks the system for the home folder (testkit rule), so an environment that names none cannot be checked and is refused.
 */
function homesOf(env: TestkitCliIo['env']): string[] {
  const homes = [env['HOME'], env['USERPROFILE']].filter((value) => value !== undefined && value !== '');
  if (homes.length === 0) throw new Refusal('HOME (or USERPROFILE) is not set: the home folder cannot be protected');
  return homes.map(String);
}

/** `target` is where something will be written: refuses the Claude homes, the home folder and the checkout. */
function guardTarget(target: string, env: TestkitCliIo['env']): void {
  const homes = homesOf(env);
  const configured = env['CLAUDE_CONFIG_DIR'];
  const claudeHomes = homes.map((home) => join(home, '.claude'));
  if (configured !== undefined && configured !== '') claudeHomes.push(configured);
  if (claudeHomes.some((claudeHome) => isWithin(target, claudeHome)))
    throw new Refusal('refusing to write into a Claude home (CLAUDE_CONFIG_DIR or ~/.claude)');
  if (homes.some((home) => fold(canonical(target)) === fold(canonical(home))))
    throw new Refusal('refusing to write into the home folder itself');
  if (isWithin(target, skillRoot()) && !isWithin(target, tmpdir()))
    throw new Refusal('refusing to write into this checkout; use a folder outside it');
}

function outFolder(values: Values, env: TestkitCliIo['env']): string {
  const out = resolve(required(values, 'out'));
  // the folder itself and the Claude home the command creates below it
  guardTarget(out, env);
  guardTarget(join(out, 'claude-home'), env);
  if (existsSync(out)) {
    if (!statSync(out).isDirectory()) throw new Refusal('--out is a file, not a folder');
    if (values['force'] !== true && readdirSync(out).length > 0)
      throw new Refusal('--out is not empty; give --force to write into it');
  }
  return out;
}

function portOf(values: Values): number {
  const value = text(values, 'port');
  if (value === undefined) return DEFAULT_PORT;
  const port = /^[0-9]+$/.test(value) ? Number(value) : Number.NaN;
  if (!(port >= PORT_MIN && port <= PORT_MAX))
    throw new Refusal(`--port must be in ${String(PORT_MIN)}-${String(PORT_MAX)} (ports for manual experiments)`);
  return port;
}

/** The moment the fixture is built for; without `--now` the clock, so that a manual run shows fresh sessions. */
function nowOf(values: Values): number {
  const value = text(values, 'now');
  if (value === undefined) return Date.now();
  const at = /^[0-9]+$/.test(value) ? Number(value) : Date.parse(value);
  if (!Number.isFinite(at)) throw new Refusal('--now must be an ISO time or epoch milliseconds');
  return at;
}

function positive(values: Values, name: string, fallback: number, max: number): number {
  const value = text(values, name);
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!(n > 0 && n <= max)) throw new Refusal(`--${name} must be a number above 0 and at most ${String(max)}`);
  return n;
}

/** True when a process with this id runs; one of another user counts. Signal 0 delivers nothing. */
function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}

/** `--live-pids`: processes the caller keeps running, for the registry entries. */
function livePidsOf(values: Values): number[] {
  const value = text(values, 'live-pids');
  if (value === undefined) return [];
  return value.split(',').map((item) => {
    const pid = /^[1-9][0-9]*$/.test(item) ? Number(item) : Number.NaN;
    if (!Number.isSafeInteger(pid)) throw new Refusal('--live-pids must be process ids separated by commas');
    if (pid === process.pid || !runs(pid))
      throw new Refusal(`--live-pids: ${item} is not a process that keeps running after this command`);
    return pid;
  });
}

// ---- commands -------------------------------------------------------------------------------------------------------------

interface Written {
  out: string;
  claudeHome: string;
  repo: string;
  sessions: Record<string, string>[];
}

/**
 * One word of a `next` line. The lines are for a POSIX shell (`VAR=x node ...`; Git Bash on Windows), which removes the
 * backslashes of a bare Windows path and expands `$` inside double quotes: anything not plainly safe goes in single quotes.
 */
const quoted = (path: string): string =>
  /^[A-Za-z0-9_./:=@-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function writeHooks(out: string, payloads: Record<string, unknown>): void {
  mkdirSync(join(out, 'hooks'), { recursive: true });
  for (const [name, list] of Object.entries(payloads)) writeJson(join(out, 'hooks', `${name}.json`), list);
}

/** The workspace when asked for, the config file, and the commands that monitor what was written. */
function finish(
  written: Written,
  config: Record<string, unknown>,
  configFile: string,
  values: Values,
  port: number,
): Record<string, unknown> {
  writeJson(join(written.out, configFile), config);
  let workspace: string | null = null;
  if (values['with-workspace'] === true) {
    workspace = buildTaskWorkspace(written.repo, { slug: WORKSPACE_SLUG, config, instance: {} });
    for (const folder of WORKSPACE_FOLDERS) mkdirSync(join(workspace, folder), { recursive: true });
  }
  const launcher = join(skillRoot(), 'skills', 'monitoring-claude-sessions', 'scripts', 'mcs.mjs');
  const mcs = `CLAUDE_CONFIG_DIR=${quoted(written.claudeHome)} node ${quoted(launcher)}`;
  const target = `--repo ${quoted(written.repo)}`;
  const next = [
    ...(workspace === null
      ? [
          `${mcs} init --name ${WORKSPACE_SLUG} --slug ${WORKSPACE_SLUG} ${target} --config ${quoted(join(written.out, configFile))}`,
        ]
      : []),
    `${mcs} start ${target} --task ${WORKSPACE_SLUG} --port ${String(port)}`,
    `${mcs} stop ${target} --task ${WORKSPACE_SLUG}`,
  ];
  return { ...written, workspace, env: { CLAUDE_CONFIG_DIR: written.claudeHome }, next };
}

async function demo(values: Values, env: TestkitCliIo['env']): Promise<Record<string, unknown>> {
  const port = portOf(values);
  const nowMs = nowOf(values);
  const asked = text(values, 'letters')?.split(',') ?? [...DEMO_LETTERS];
  const letters = asked.map((letter): DemoLetter => {
    const found = DEMO_LETTERS.find((known) => known === letter);
    if (found === undefined) throw new Refusal(`--letters: '${letter}' is not a demo letter (A-H)`);
    return found;
  });
  if (new Set(letters).size !== letters.length) throw new Refusal('--letters lists a letter twice');
  const out = outFolder(values, env);
  const result = await buildDemo({ root: out, nowMs, letters, project: 'repo' });
  if (values['with-hooks'] === true)
    writeHooks(out, Object.fromEntries(letters.map((letter) => [letter, result.hookPayloads[letter]])));
  // `limits` of the demo narrows the event window below what the runtime accepts
  const config = Object.fromEntries(Object.entries(result.configJson).filter(([key]) => key !== 'limits'));
  const written: Written = {
    out,
    claudeHome: result.claudeHome,
    repo: result.repo,
    sessions: letters.map((letter) => ({ letter, sessionId: result.sessions[letter].sessionId })),
  };
  return finish(written, config, 'demo.config.json', values, port);
}

async function scenario(values: Values, env: TestkitCliIo['env']): Promise<Record<string, unknown>> {
  const wanted = required(values, 'id');
  const port = portOf(values);
  const nowMs = nowOf(values);
  const id: ScenarioId | undefined = SCENARIO_IDS.find((known) => known === wanted);
  if (id === undefined) throw new Refusal(`--id: '${wanted}' is not one of ${SCENARIO_IDS.join(', ')}`);
  const [first, ...morePids] = livePidsOf(values);
  const out = outFolder(values, env);
  // This process is gone when somebody looks at the files. Without --live-pids an entry names the parent, which is the
  // shell in PowerShell, cmd and a POSIX shell, but not under Git Bash or `npm run`, where it ends with the command. A
  // row that needs several processes (S25) does not rely on it: it refuses without --live-pids.
  const result = await buildScenario(id, out, { nowMs, pid: first ?? process.ppid, morePids });
  if (values['with-hooks'] === true) {
    writeHooks(
      out,
      Object.fromEntries(
        result.sessions.map((s) => [
          s.key,
          result.hookPayloads.filter((item) => item.payload['session_id'] === s.sessionId),
        ]),
      ),
    );
  }
  const written: Written = {
    out,
    claudeHome: result.claudeHome,
    repo: result.repo,
    sessions: result.sessions.map(({ key, sessionId }) => ({ key, sessionId })),
  };
  return finish(written, result.configJson, 'scenario.config.json', values, port);
}

function big(values: Values, env: TestkitCliIo['env']): Record<string, unknown> {
  const out = resolve(required(values, 'out'));
  const mb = positive(values, 'mb', BIG_DEFAULT_MB, BIG_MAX_MB);
  const seed = positive(values, 'seed', 1, Number.MAX_SAFE_INTEGER);
  const hugeKb = text(values, 'huge-line-kb');
  const hugeLineBytes =
    hugeKb === undefined
      ? BIG_DEFAULT_HUGE_LINE_BYTES
      : Math.floor(positive(values, 'huge-line-kb', 1, BIG_MAX_MB * 1024) * 1024);
  guardTarget(out, env);
  if (existsSync(out) && (values['force'] !== true || !statSync(out).isFile()))
    throw new Refusal('--out exists; give --force to replace a file');
  const folder = dirname(out);
  if (!existsSync(folder) || readdirSync(folder).length === 0) writeFixtureMarker(folder);
  const sessionId = detUuid('big', seed);
  const builder = bigTranscript({ sessionId, targetBytes: Math.floor(mb * MIB), maxLineBytes: hugeLineBytes });
  builder.write(out);
  return {
    out,
    claudeHome: null,
    repo: null,
    workspace: null,
    sessions: [{ sessionId }],
    env: {},
    next: [],
    bytes: statSync(out).size,
  };
}

const isCommand = (value: string): value is Command => Object.hasOwn(OPTIONS, value);

function parse(argv: readonly string[]): { command: Command; values: Values } {
  const [command, ...rest] = argv;
  if (command === undefined || !isCommand(command)) throw new UsageError('unknown command');
  const options: NonNullable<ParseArgsConfig['options']> = OPTIONS[command];
  try {
    const { values } = parseArgs({ args: rest, options, allowPositionals: false });
    const single = Object.entries(values).flatMap(([name, value]) =>
      typeof value === 'string' || typeof value === 'boolean' ? [[name, value] as const] : [],
    );
    return { command, values: Object.fromEntries(single) };
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : 'bad arguments');
  }
}

async function run(argv: readonly string[], env: TestkitCliIo['env']): Promise<Record<string, unknown>> {
  const { command, values } = parse(argv);
  switch (command) {
    case 'list':
      return { scenarios: listScenarios() };
    case 'demo':
      return demo(values, env);
    case 'scenario':
      return scenario(values, env);
    case 'big':
      return big(values, env);
  }
}

/** One command: prints one JSON object on success, a message on standard error otherwise. Returns the exit code. */
export async function runTestkitCli(argv: readonly string[], io: TestkitCliIo): Promise<number> {
  try {
    io.stdout(`${JSON.stringify(await run(argv, io.env))}\n`);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`testkit: ${error.message}\n${USAGE}`);
      return 2;
    }
    io.stderr(`testkit: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && existsSync(entry) && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await runTestkitCli(process.argv.slice(2), {
    env: process.env,
    stdout: (chunk) => process.stdout.write(chunk),
    stderr: (chunk) => process.stderr.write(chunk),
  });
}
