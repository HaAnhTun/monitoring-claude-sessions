// Starts one `claude -p` for the evals: found on the PATH without a shell, the prompt on stdin (no quoting can change it), the
// stream on stdout, a hard time limit. Which program runs is an argument, so the tests put a script in its place.
import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';

import type { Env } from './guard.ts';

export interface ClaudeProgram {
  readonly file: string;
  /** Arguments before the trial flags: empty for `claude`, the script path for a stand-in. */
  readonly prefix: readonly string[];
}

export interface FindOptions {
  readonly env: Env;
  readonly platform: NodeJS.Platform;
  readonly isFile?: (file: string) => boolean;
}

const existingFile = (file: string): boolean => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/**
 * The `claude` of the PATH. Relative PATH entries are ignored. On Windows a `.cmd` shim would need a shell, so the program an npm
 * install puts beside its shim is taken instead.
 */
export function findClaude(options: FindOptions): ClaudeProgram {
  const isFile = options.isFile ?? existingFile;
  const win = options.platform === 'win32';
  const flavour = win ? path.win32 : path.posix;
  const key = Object.keys(options.env).find((name) => (win ? name.toUpperCase() === 'PATH' : name === 'PATH'));
  const entries = (key === undefined ? '' : (options.env[key] ?? '')).split(flavour.delimiter);
  for (const dir of entries) {
    if (!flavour.isAbsolute(dir)) continue;
    const direct = flavour.join(dir, win ? 'claude.exe' : 'claude');
    if (isFile(direct)) return { file: direct, prefix: [] };
    if (win && isFile(flavour.join(dir, 'claude.cmd'))) {
      const packaged = flavour.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
      if (isFile(packaged)) return { file: packaged, prefix: [] };
    }
  }
  throw new Error('no claude program on the PATH that can be started without a shell');
}

export interface TrialFlags {
  readonly model?: string;
  readonly budgetUsd?: number;
}

/** A run without tools, skills or a transcript (design G3 5.5): the model can only answer with text. */
export function trialArgs({ model = 'sonnet', budgetUsd = 0.25 }: TrialFlags = {}): string[] {
  return [
    ...['-p', '--output-format', 'stream-json', '--verbose'],
    ...['--model', model, '--tools', '', '--max-budget-usd', String(budgetUsd)],
    ...['--disable-slash-commands', '--no-session-persistence'],
  ];
}

export interface RunOptions {
  readonly program: ClaudeProgram;
  readonly args: readonly string[];
  readonly prompt: string;
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly timeoutMs: number;
  /** Called with all of stdout so far; true ends the run (the live suite counts tool calls there). */
  readonly stopWhen?: (stdout: string) => boolean;
  /** How a run that is ended early is killed. Default: the program alone, not what it started. */
  readonly kill?: (pid: number) => void;
}

export interface RunResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  /** `stopWhen` ended it. */
  readonly stopped: boolean;
}

/** More than any eval answer needs: a program that floods its output is cut off. */
const OUTPUT_LIMIT = 8 * 1024 * 1024;

export function runClaude(options: RunOptions): Promise<RunResult> {
  return new Promise((done, fail) => {
    const started = Date.now();
    const child = spawn(options.program.file, [...options.program.prefix, ...options.args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: options.timeoutMs,
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let stopped = false;
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
      if (stdout.length > OUTPUT_LIMIT) child.kill('SIGKILL');
      else if (!stopped && options.stopWhen?.(stdout) === true) {
        stopped = true;
        if (options.kill !== undefined && child.pid !== undefined) options.kill(child.pid);
        else child.kill('SIGKILL');
      }
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-OUTPUT_LIMIT);
    });
    // A program that ends before it read its input closes the pipe: its exit code tells the story, not the broken pipe.
    child.stdin.on('error', () => undefined);
    child.on('error', fail);
    child.on('close', (exitCode, signal) => {
      const timedOut = !stopped && signal !== null && Date.now() - started >= options.timeoutMs;
      done({ exitCode, stdout, stderr, timedOut, stopped });
    });
    child.stdin.end(options.prompt);
  });
}
