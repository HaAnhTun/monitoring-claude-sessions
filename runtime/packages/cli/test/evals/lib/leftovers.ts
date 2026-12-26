// What the agent under test leaves running (CAW-134). Its `caw` command can start a detached server inside the throw-away folder
// of its run (`caw init` and then `caw start --task x`): nothing of the harness ends that process, and the folder cannot be
// removed while it runs. So before the folder goes, every instance whose instance folder lies inside it is stopped with the
// product's own `stop`, which verifies the process before it signals it. An instance anywhere else is never touched.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { listRuntimeProcesses, pathKey } from '@mcs/engine';
import { z } from 'zod';

/** A server process of the product, with what its command line says it serves. */
export interface InstanceProcess {
  readonly pid: number;
  readonly instanceId: string | null;
  readonly instanceDir: string | null;
}

/** One `stop` of the CLI under test. */
export interface StopCall {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

export interface LeftoverDeps {
  /** Every server process of the product on this machine. */
  list(): Promise<readonly InstanceProcess[]>;
  /** Runs the launcher with the call; rejects when the command does not succeed. */
  stop(launcher: string, call: StopCall): Promise<void>;
  warn(line: string): void;
}

export interface StopTarget {
  readonly launcher: string;
  readonly mode: 'bundle' | 'dev';
}

const STOP_TIMEOUT_MS = 60_000;
const execute = promisify(execFile);

export const PRODUCT: LeftoverDeps = {
  list: () => listRuntimeProcesses(null),
  async stop(launcher, call) {
    await execute(process.execPath, [launcher, ...call.args], {
      cwd: tmpdir(),
      env: { ...call.env },
      timeout: STOP_TIMEOUT_MS,
      windowsHide: true,
    });
  },
  warn: (line) => {
    process.stderr.write(`${line}\n`);
  },
};

const IdentitySchema = z.object({ instanceId: z.string(), kind: z.string().optional() });

/** The environment of a `stop`: nothing of the caller that points at a home of the product, and `home` in its place. */
function stopEnv(home: string, mode: StopTarget['mode']): Record<string, string> {
  const own = Object.entries(process.env).flatMap(([name, value]) =>
    value === undefined || /^(MCS|CAW|CLAUDE)_/i.test(name) ? [] : [[name, value] as const],
  );
  return {
    ...Object.fromEntries(own),
    CAW_HOME: home,
    MCS_HOME: home,
    CAW_HOOK_DISABLE: '1',
    MCS_HOOK_DISABLE: '1',
    CAW_LAUNCHER_MODE: mode,
    MCS_LAUNCHER_MODE: mode,
  };
}

/**
 * The `stop` of one instance inside `folder`, or a throw that says why none is safe. The product addresses an instance by the
 * id in its `instance.json`, which whoever can write the folder can change: the id must be the one the process was started
 * with, and no instance outside the folder may carry it (a copied workspace).
 */
function stopCallOf(
  found: InstanceProcess,
  dir: string,
  outside: readonly InstanceProcess[],
  folder: string,
  mode: StopTarget['mode'],
): StopCall {
  const identity = IdentitySchema.parse(JSON.parse(readFileSync(path.join(dir, 'instance.json'), 'utf8')));
  if (identity.instanceId !== found.instanceId)
    throw new Error('instance.json names another instance than the process');
  if (outside.some((other) => other.instanceId === found.instanceId)) {
    throw new Error('an instance outside the folder has the same id');
  }
  const parent = path.dirname(dir);
  const slug = path.basename(dir);
  if (identity.kind === 'user' && slug === 'user' && path.basename(parent) === 'instances') {
    return { args: ['stop', '--user', '--force'], env: stopEnv(path.dirname(parent), mode) };
  }
  return { args: ['stop', '--task', slug, '--root', parent], env: stopEnv(path.join(folder, 'stop-home'), mode) };
}

const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).trim().replaceAll(/\s*\n\s*/g, ' | ');

/**
 * Stops every instance whose instance folder lies inside `folder`. It never throws, so that a measured run is not lost: what
 * still runs afterwards is named on stderr with its pid.
 */
export async function stopInstancesInside(
  folder: string,
  target: StopTarget,
  deps: LeftoverDeps = PRODUCT,
): Promise<void> {
  let inside: (InstanceProcess & { readonly instanceDir: string })[] = [];
  try {
    const prefix = `${pathKey(folder)}${path.sep}`;
    const isInside = (one: InstanceProcess): one is InstanceProcess & { readonly instanceDir: string } =>
      one.instanceDir !== null && pathKey(one.instanceDir).startsWith(prefix);
    const all = await deps.list();
    inside = all.filter(isInside);
    if (inside.length === 0) return;
    const outside = all.filter((one) => !isInside(one));
    const failures = new Map<number, string>();
    for (const found of inside) {
      try {
        await deps.stop(target.launcher, stopCallOf(found, found.instanceDir, outside, folder, target.mode));
      } catch (error) {
        failures.set(found.pid, reasonOf(error));
      }
    }
    for (const left of (await deps.list()).filter(isInside)) {
      const why = failures.get(left.pid) ?? 'the stop command left it';
      deps.warn(`CAW_EVALS: an instance still runs, pid ${String(left.pid)} (${why}): ${left.instanceDir}`);
    }
  } catch (error) {
    const pids = inside.length === 0 ? '' : `, pid ${inside.map((one) => String(one.pid)).join(', ')}`;
    deps.warn(`CAW_EVALS: the instances of a work folder were not checked (${reasonOf(error)})${pids}: ${folder}`);
  }
}
