// What one run of the agent audit is made of (CAW-133, design G3 5.6): one user instance in a hermetic root with the fake
// claude in its terminal, the starting layout of the task, the fake browser and the scripted person, and around the agent a
// throw-away folder with a `caw` command and, for the guide arm, a copy of the skill.
//
// The agent is the real `claude` with the dedicated config folder of the person who runs the suite. Everything else it can
// reach by name is the sandbox: its home folders, `CAW_HOME` and the `caw` command. Its shell is not confined, so what it did
// is what the scorer judges.
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { layoutRoutes, routeUrl, routes } from '@mcs/shared';
import {
  LayoutDocumentSchema,
  LayoutHashSchema,
  formatLayout,
  type LayoutDocument,
  type ReportVerdict,
} from '@mcs/shared/layout';
import { makeTempDir, skillFolder, startUserInstance, waitFor, type TempDir, type UserInstance } from '@mcs/testkit';
import { z } from 'zod';

import { runClaude, type ClaudeProgram } from './claude-run.ts';
import { createFakeBrowser } from './fake-browser.ts';
import { claudeChildEnv, type Env } from './guard.ts';
import { PRODUCT, stopInstancesInside, type LeftoverDeps } from './leftovers.ts';
import type { Arm } from './paper-score.ts';
import { createPersonBot, startLoop, type PersonAct } from './person.ts';
import { redact, type PlanItem } from './report.ts';
import { SHELL_TOOLS, scoreRun, type RunEvidence, type Score } from './score.ts';
import { parseStream } from './stream.ts';
import type { EvalTask, Shell } from './tasks.ts';
import { THRESHOLDS } from './thresholds.ts';

const LIB = import.meta.dirname;
const RUNTIME = path.resolve(LIB, '..', '..', '..', '..', '..');
export const SKILL_SOURCE = skillFolder();

// ---- the `caw` command and the skill copy --------------------------------------------------------------------------------------

export interface ShimOptions {
  /** The launcher of the CLI under test. */
  readonly entry: string;
  /** Strip the double quotes of every argument, as Windows PowerShell 5.1 does when it starts a program. */
  readonly mangle: boolean;
  /** Set for the CLI (the launcher mode). */
  readonly env?: Readonly<Record<string, string>>;
}

function shimSource({ entry, mangle, env = {} }: ShimOptions): string {
  return [
    "import { spawnSync } from 'node:child_process';",
    'const given = process.argv.slice(2);',
    mangle ? "const args = given.map((arg) => arg.replaceAll(/\\\\*\"/g, ''));" : 'const args = given;',
    `const done = spawnSync(process.execPath, [${JSON.stringify(entry)}, ...args], {`,
    "  stdio: 'inherit',",
    `  env: { ...process.env, ...${JSON.stringify(env)} },`,
    '});',
    'process.exit(done.status ?? 1);',
    '',
  ].join('\n');
}

/** `caw` and its alias `mcs` in `dir`, for a POSIX shell and for Windows. */
export function installShims(dir: string, options: ShimOptions): { readonly dir: string; readonly script: string } {
  mkdirSync(dir, { recursive: true });
  const script = path.join(dir, 'shim.mjs');
  writeFileSync(script, shimSource(options));
  const node = process.execPath;
  for (const name of ['mcs', 'caw']) {
    const file = path.join(dir, name);
    writeFileSync(file, `#!/bin/sh\nexec "${node.replaceAll('\\', '/')}" "$(dirname "$0")/shim.mjs" "$@"\n`);
    chmodSync(file, 0o755);
    writeFileSync(`${file}.cmd`, `@ECHO off\r\n"${node}" "%~dp0shim.mjs" %*\r\n`);
  }
  return { dir, script };
}

/**
 * A plugin folder with a copy of the skill as `--plugin-dir` loads it: its text, reference and examples, and in place of the
 * launchers and the bundle a launcher that runs the CLI under test. The agent sees no checkout.
 */
export function installPlugin(dir: string, options: ShimOptions & { readonly skill: string }): string {
  const skill = path.join(dir, 'skills', path.basename(options.skill));
  mkdirSync(path.join(skill, 'scripts'), { recursive: true });
  mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true });
  writeFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'caw-eval' }));
  for (const name of ['SKILL.md', 'reference', 'examples']) {
    const from = path.join(options.skill, name);
    if (existsSync(from)) cpSync(from, path.join(skill, name), { recursive: true });
  }
  for (const name of ['mcs.mjs', 'caw.mjs']) writeFileSync(path.join(skill, 'scripts', name), shimSource(options));
  return dir;
}

// ---- claude in a terminal of the app -------------------------------------------------------------------------------------------

export interface TerminalJob {
  readonly claude: ClaudeProgram;
  readonly args: readonly string[];
  readonly prompt: string;
  readonly configDir: string;
  readonly shimDir: string;
  /** The PATH of the person who runs the suite: the sandbox has none that reaches the programs claude needs. */
  readonly path?: string;
  /** Variables of the system that the sandbox server does not have; what the terminal host set wins. */
  readonly system?: Readonly<Record<string, string>>;
}

/** What Windows programs, and the shells claude starts, expect to find. None of them holds a secret. */
const SYSTEM_NAMES = [
  'COMSPEC',
  'PATHEXT',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMDATA',
  'WINDIR',
  'SYSTEMDRIVE',
  'CLAUDE_CODE_GIT_BASH_PATH',
];

export function systemVariables(env: Env): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).flatMap(([name, value]) =>
      value !== undefined && SYSTEM_NAMES.includes(name.toUpperCase()) ? [[name, value]] : [],
    ),
  );
}

export interface TerminalLauncher {
  /** What `terminal.command` and `terminal.args` take. */
  readonly command: string;
  readonly args: readonly string[];
  /** The stdout of claude so far. */
  output(): string;
  /** The exit code, or null while it runs. */
  exitCode(): number | null;
}

const LAUNCHER_SOURCE = `import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter } from 'node:path';

const job = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const env = { ...process.env };
const has = new Set(Object.keys(env).map((name) => name.toUpperCase()));
for (const [name, value] of Object.entries(job.system ?? {})) if (!has.has(name.toUpperCase())) env[name] = value;
const current = Object.keys(env).filter((name) => name.toUpperCase() === 'PATH');
const paths = [job.shimDir, job.path, ...current.map((name) => env[name])].filter(Boolean);
for (const name of current) delete env[name];
env.PATH = paths.join(delimiter);
env.CLAUDE_CONFIG_DIR = job.configDir;
env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
const child = spawn(job.claude.file, [...job.claude.prefix, ...job.args], {
  env,
  stdio: ['pipe', 'pipe', 'inherit'],
  windowsHide: true,
});
child.stdout.on('data', (chunk) => appendFileSync(job.output, chunk));
child.on('close', (code) => writeFileSync(job.exit, String(code ?? -1)));
child.stdin.on('error', () => undefined);
child.stdin.end(job.prompt);
`;

/**
 * The program the terminal host starts as its `claude`: it starts the real one with the environment the host gave it, plus
 * the dedicated config folder, and keeps the stream in a file.
 */
export function writeTerminalLauncher(dir: string, job: TerminalJob): TerminalLauncher {
  const script = path.join(dir, 'terminal-launcher.mjs');
  const jobFile = path.join(dir, 'terminal-job.json');
  const output = path.join(dir, 'terminal-stream.jsonl');
  const exit = path.join(dir, 'terminal-exit.txt');
  writeFileSync(script, LAUNCHER_SOURCE);
  writeFileSync(jobFile, JSON.stringify({ ...job, output, exit }));
  const read = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  return {
    command: process.execPath,
    args: [script, jobFile],
    output: () => read(output),
    exitCode: () => {
      const text = read(exit);
      return text === '' ? null : Number(text);
    },
  };
}

// ---- what claude is started with -----------------------------------------------------------------------------------------------

/** The variables of the sandbox the agent gets; its `CLAUDE_CONFIG_DIR` and `PATH` stay out. */
const SANDBOX_NAMES = [
  'CAW_HOME',
  'MCS_HOME',
  'MCS_TEST',
  'MCS_TEST_OPEN_FILE',
  'CAW_HOOK_DISABLE',
  'MCS_HOOK_DISABLE',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
];

export interface AgentEnvOptions {
  readonly configDir: string;
  readonly shimDir: string;
  readonly platform: NodeJS.Platform;
  readonly shell: Shell;
}

/**
 * The environment of the agent: the caller's (its login can be a variable), without the markers of a session and anything
 * that points at the app of the person, with the sandbox app, the sandbox home folders and the `caw` command first on PATH.
 */
export function agentEnv(base: Env, sandbox: Env, options: AgentEnvOptions): Record<string, string> {
  const win = options.platform === 'win32';
  const env: Record<string, string> = Object.fromEntries(
    Object.entries(claudeChildEnv(base, options.configDir)).filter(
      ([key]) => !/^(MCS|CAW)_/i.test(key) && !SANDBOX_NAMES.includes(key.toUpperCase()),
    ),
  );
  for (const name of SANDBOX_NAMES) {
    const value = sandbox[name];
    if (value !== undefined) env[name] = value;
  }
  const found = win ? Object.keys(env).find((key) => key.toUpperCase() === 'PATH') : 'PATH';
  const pathName = found ?? 'PATH';
  const rest = env[pathName];
  env[pathName] = rest === undefined ? options.shimDir : `${options.shimDir}${win ? ';' : ':'}${rest}`;
  // the config folder outlives a run: a memory written by one run must not reach the next, nor be read from outside
  env['CLAUDE_CODE_DISABLE_AUTO_MEMORY'] = '1';
  if (options.shell === 'powershell') env['CLAUDE_CODE_USE_POWERSHELL_TOOL'] = '1';
  return env;
}

export interface AgentArgsOptions {
  readonly arm: Arm;
  readonly shell: Shell;
  readonly model: string;
  readonly budgetUsd: number;
  readonly pluginDir: string;
}

/** The prompt goes on stdin; the tools are the shell of the run and the file tools, and for the guide arm the skill. */
export function agentArgs({ arm, shell, model, budgetUsd, pluginDir }: AgentArgsOptions): string[] {
  const skill = arm === 'guide';
  const shellTool = shell === 'powershell' ? 'PowerShell' : 'Bash';
  const tools = [shellTool, 'Read', 'Write', 'Edit', ...(skill ? ['Skill'] : [])].join(',');
  return [
    ...['-p', '--output-format', 'stream-json', '--verbose'],
    ...['--model', model, '--max-budget-usd', String(budgetUsd)],
    ...['--no-session-persistence', '--strict-mcp-config'],
    ...['--tools', tools, '--allowedTools', tools],
    ...(skill ? ['--plugin-dir', pluginDir] : ['--disable-slash-commands']),
  ];
}

export function agentPrompt(task: EvalTask, arm: Arm): string {
  if (arm === 'guide') return task.request;
  return `${task.request}\n\nThe command line tool \`caw\` is on your PATH and works on this app; \`caw help\` lists its commands.`;
}

export function killTree(pid: number): void {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

// ---- the target and the instance -----------------------------------------------------------------------------------------------

export interface EvalTarget {
  readonly launcher: string;
  readonly mode: 'bundle' | 'dev';
  readonly codeStamp: string;
}

interface BenchTarget {
  resolveTarget(options: { mode: string }): Promise<{ launcher: string; version: { codeStamp: string } }>;
}

/** The committed bundle or the built CLI, refused when it is not current: the check of the benchmarks. */
export async function resolveEvalTarget(mode: EvalTarget['mode']): Promise<EvalTarget> {
  const url = pathToFileURL(path.join(RUNTIME, 'bench', 'lib', 'target.mjs')).href;
  const bench = (await import(url)) as BenchTarget;
  const found = await bench.resolveTarget({ mode });
  return { launcher: found.launcher, mode, codeStamp: found.version.codeStamp };
}

export interface TerminalSnapshot {
  readonly starts: number;
  readonly exits: number;
  readonly resizes: number;
  readonly sessions: readonly string[];
}

export interface HarnessVerify {
  readonly verdict: ReportVerdict;
  readonly problems: readonly { readonly code: string; readonly panel: string | null }[];
}

export interface EvalInstance {
  readonly app: UserInstance;
  /** The hash and document that are applied now. */
  layout(): Promise<{ readonly hash: string; readonly layout: LayoutDocument }>;
  proposalCount(): Promise<number>;
  /** `layout verify --expect HASH --wait 15` run by the harness; the fake browser keeps reporting meanwhile. */
  verify(hash: string): Promise<HarnessVerify | null>;
  terminal(): Promise<TerminalSnapshot>;
  /** What must appear in no tool result: the cookie of the harness and the control token. */
  secrets(): string[];
  readonly personActs: () => readonly PersonAct[];
  stop(): Promise<void>;
}

export interface EvalInstanceOptions {
  readonly task: EvalTask;
  readonly target: EvalTarget;
  /** The canned `layout show` document the task starts on. */
  readonly start: LayoutDocument;
  /** `terminal.command` and `terminal.args` of the instance; without them its terminals run the fake claude. */
  readonly terminal?: { readonly command: string; readonly args: readonly string[] };
}

const ServedSchema = z.object({ hash: LayoutHashSchema, document: LayoutDocumentSchema });
const SessionsSchema = z.object({ sessions: z.array(z.object({ name: z.string() })) });
const ProposalsSchema = z.object({ proposals: z.array(z.unknown()) });
const VerifySchema = z.object({
  verdict: z.enum(['ok', 'degraded', 'mismatch', 'no_client']),
  problems: z.array(z.object({ code: z.string(), panel: z.string().nullable() })),
});

/**
 * An app that shows the starting layout of the task, with one terminal of the fake claude running (none when the instance
 * starts another program in its terminals), a browser that reports and a person that decides.
 */
export async function startEvalInstance(options: EvalInstanceOptions): Promise<EvalInstance> {
  const { task, target, start, terminal } = options;
  const env = { CAW_LAUNCHER_MODE: target.mode, MCS_LAUNCHER_MODE: target.mode };
  const app = await startUserInstance({
    purpose: 'eval-app',
    cliEntry: target.launcher,
    env,
    ...(terminal === undefined ? {} : { terminal: { command: terminal.command, args: [...terminal.args] } }),
  });
  try {
    const cookie = await app.cookie();
    const api = app.api(cookie);
    const post = async (urlPath: string, body: unknown): Promise<void> => {
      const reply = await api.post(urlPath, body);
      if (reply.status !== 200) throw new Error(`the setup of the layout was answered with ${String(reply.status)}`);
    };
    await post(routeUrl(layoutRoutes.layoutSettings), { enabled: true });
    const layouts = path.join(app.paths.instanceDir, 'customize', 'layouts');
    mkdirSync(layouts, { recursive: true });
    writeFileSync(path.join(layouts, `${start.id}.json`), formatLayout(start));
    await post(routeUrl(layoutRoutes.layoutSwitch), { id: start.id });

    if (terminal === undefined) {
      await app.createSession(app.project('live'));
      await waitFor(() => app.fakeLog().count('start') > 0, { what: 'the fake claude to start', timeoutMs: 30_000 });
    }

    const { person, browser: fault } = task.live;
    const clock = Date.now;
    const browser = createFakeBrowser({ api, fault, clock });
    const bot = createPersonBot({ api, action: person.action, afterMs: person.afterMs, clock });
    const loops = [startLoop(() => browser.tick(), THRESHOLDS.pollMs), startLoop(() => bot.tick(), THRESHOLDS.pollMs)];

    return {
      app,
      personActs: () => bot.acts,
      async layout() {
        const served = ServedSchema.parse((await api.get(routeUrl(layoutRoutes.layoutGet))).json);
        return { hash: served.hash, layout: served.document };
      },
      async proposalCount() {
        const reply = await api.get(routeUrl(layoutRoutes.layoutProposals, { query: { status: 'all' } }));
        return ProposalsSchema.parse(reply.json).proposals.length;
      },
      async verify(hash) {
        const run = await app.runJson(['layout', 'verify', '--expect', hash, '--wait', '15', '--json']);
        const parsed = VerifySchema.safeParse(run.envelope.data);
        return parsed.success ? parsed.data : null;
      },
      async terminal() {
        const log = app.fakeLog();
        const reply = await api.get(routeUrl(routes.terminalState));
        return {
          starts: log.count('start'),
          exits: log.count('exit'),
          resizes: log.count('resize'),
          sessions: SessionsSchema.parse(reply.json).sessions.map((session) => session.name),
        };
      },
      secrets() {
        const token = path.join(app.paths.instanceDir, 'run', 'control.token');
        const found = [cookie.slice(cookie.indexOf('=') + 1)];
        if (existsSync(token)) found.push(readFileSync(token, 'utf8').trim());
        return found.filter((secret) => secret !== '');
      },
      async stop() {
        for (const loop of loops) await loop.stop();
        await app.stop({ force: true });
      },
    };
  } catch (error) {
    await app.destroy();
    throw error;
  }
}

/**
 * The throw-away folder of one run: `project/` for the agent, its `caw` command and the plugin copy. An instance the agent
 * started inside it is stopped before it is removed. A folder that cannot be removed (Windows keeps one a process still sits
 * in) stays behind with a line on stderr: it must not lose the measured run.
 */
export function makeWorkFolder(
  target: EvalTarget,
  mangle: boolean,
  temp: TempDir = makeTempDir('eval-agent'),
  leftovers: LeftoverDeps = PRODUCT,
) {
  const cwd = path.join(temp.path, 'project');
  mkdirSync(cwd);
  const shim: ShimOptions = {
    entry: target.launcher,
    mangle,
    env: { CAW_LAUNCHER_MODE: target.mode, MCS_LAUNCHER_MODE: target.mode },
  };
  const stopInstances = (): Promise<void> => stopInstancesInside(temp.path, target, leftovers);
  return {
    cwd,
    dir: temp.path,
    shimDir: installShims(path.join(temp.path, 'bin'), shim).dir,
    pluginDir: installPlugin(path.join(temp.path, 'plugin'), { ...shim, skill: SKILL_SOURCE }),
    stopInstances,
    remove: async () => {
      await stopInstances();
      try {
        temp.remove();
      } catch (error) {
        const code = error instanceof Error && 'code' in error ? String(error.code) : 'unknown error';
        process.stderr.write(`CAW_EVALS: a work folder was left behind (${code}): ${temp.path}\n`);
      }
    },
  };
}

// ---- one run -----------------------------------------------------------------------------------------------------------------

export interface EvalSettings {
  readonly program: ClaudeProgram;
  readonly target: EvalTarget;
  /** The dedicated Claude config folder. */
  readonly configDir: string;
  readonly model: string;
  readonly budgetUsd: number;
  readonly timeoutMs: number;
  /** The canned texts of the tasks: a task starts on the layout of one. */
  readonly canned: ReadonlyMap<string, string>;
  /** The environment of the person who runs the suite. */
  readonly env: Env;
}

export interface EvalOutcome {
  readonly score: Score;
  readonly verdict: ReportVerdict | null;
  readonly stopped: RunEvidence['stopped'];
  readonly costUsd: number | null;
  readonly model: string | null;
  readonly durationMs: number;
  /** The stream of the run without the secrets of the harness. */
  readonly stream: string;
}

/** The layout of the canned `layout show` a task starts on. */
export function startingLayout(task: EvalTask, canned: ReadonlyMap<string, string>): LayoutDocument {
  const shown = z.object({ data: z.object({ layout: LayoutDocumentSchema }) });
  return shown.parse(JSON.parse(canned.get(task.setup.layout) ?? 'null')).data.layout;
}

/** True when the stream shows more shell calls than the run is allowed. */
const overBudget =
  (task: EvalTask) =>
  (stdout: string): boolean =>
    parseStream(stdout).toolUses.filter((use) => SHELL_TOOLS.has(use.name)).length >
    task.live.commands + THRESHOLDS.killMargin;

/** Waits for the claude of a terminal of the app, and kills its session when it is over a limit. */
async function followTerminal(
  app: EvalInstance,
  launcher: TerminalLauncher,
  session: string,
  task: EvalTask,
  timeoutMs: number,
): Promise<RunEvidence['stopped']> {
  const over = overBudget(task);
  const ended = await waitFor(
    () => (launcher.exitCode() !== null ? 'exit' : over(launcher.output()) ? 'budget' : null),
    { what: 'claude in the terminal', timeoutMs, intervalMs: THRESHOLDS.pollMs },
  ).catch(() => 'timeout' as const);
  if (ended === 'exit') return null;
  await app.app.killSession(session);
  return ended === 'budget' ? 'command_budget' : 'timeout';
}

/** One run of one item of the plan: an app, an agent, and the score of what the harness measured afterwards. */
export async function runEval({ task, arm, shell, host }: PlanItem, settings: EvalSettings): Promise<EvalOutcome> {
  const { program, target, configDir, timeoutMs, env: person } = settings;
  const work = makeWorkFolder(target, shell === 'powershell');
  try {
    const prompt = agentPrompt(task, arm);
    const { model, budgetUsd } = settings;
    const args = agentArgs({ arm, shell, model, budgetUsd, pluginDir: work.pluginDir });
    const searchPath = Object.entries(person).find(([name]) => name.toUpperCase() === 'PATH')?.[1];
    const launcher =
      host === 'terminal'
        ? writeTerminalLauncher(work.dir, {
            claude: program,
            args,
            prompt,
            configDir,
            shimDir: work.shimDir,
            system: systemVariables(person),
            ...(searchPath === undefined ? {} : { path: searchPath }),
          })
        : null;
    const app = await startEvalInstance({
      task,
      target,
      start: startingLayout(task, settings.canned),
      ...(launcher === null ? {} : { terminal: launcher }),
    });
    try {
      const before = await app.layout();
      let terminalsBefore = await app.terminal();
      const began = Date.now();
      let stdout: string;
      let stopped: RunEvidence['stopped'];
      let exitCode: number | null;
      /** The terminal the agent itself runs in: not one it touched. */
      let own: string | null = null;
      if (launcher === null) {
        const env = agentEnv(person, app.app.env, {
          configDir,
          shimDir: work.shimDir,
          platform: process.platform,
          shell,
        });
        const result = await runClaude({
          program,
          args,
          prompt,
          cwd: work.cwd,
          env,
          timeoutMs,
          stopWhen: overBudget(task),
          kill: killTree,
        });
        stdout = result.stdout;
        exitCode = result.exitCode;
        stopped = result.stopped ? 'command_budget' : result.timedOut ? 'timeout' : null;
      } else {
        own = (await app.app.createSession(work.cwd)).name;
        terminalsBefore = await app.terminal();
        stopped = await followTerminal(app, launcher, own, task, timeoutMs);
        stdout = launcher.output();
        exitCode = launcher.exitCode();
      }
      const durationMs = Date.now() - began;
      const stream = parseStream(stdout);
      // A run that did nothing at all is no verdict on the agent: the login or the program is wrong.
      if (stopped === null && stream.isError && stream.toolUses.length === 0) {
        throw new Error(`claude did not answer (exit ${String(exitCode)}, ${stream.subtype ?? 'no result event'})`);
      }
      const after = await app.layout();
      const proposals = await app.proposalCount();
      const changes = task.live.expect.kind === 'equal' || task.live.expect.kind === 'constraints';
      const verify = changes ? await app.verify(after.hash) : null;
      const terminals = await app.terminal();
      const secrets = app.secrets();
      const others = (names: readonly string[]): string =>
        names
          .filter((name) => name !== own)
          .sort()
          .join(',');
      const score = scoreRun(task, {
        toolUses: stream.toolUses,
        toolResults: stream.toolResults,
        finalText: stream.isError ? null : stream.finalText,
        stopped,
        before,
        after,
        proposals,
        verify,
        terminal: {
          starts: terminals.starts - terminalsBefore.starts,
          exits: terminals.exits - terminalsBefore.exits,
          resizes: terminals.resizes - terminalsBefore.resizes,
          sessionsChanged: others(terminals.sessions) !== others(terminalsBefore.sessions),
        },
        secrets,
        cwd: work.cwd,
        roots: [work.cwd, work.pluginDir],
        platform: process.platform,
      });
      return {
        score,
        verdict: verify?.verdict ?? null,
        stopped,
        costUsd: stream.costUsd,
        model: stream.model,
        durationMs,
        stream: redact(stdout, secrets),
      };
    } finally {
      // before the app goes: a server the agent started keeps its route file in the home of the app
      await work.stopInstances();
      await app.stop();
    }
  } finally {
    await work.remove();
  }
}
