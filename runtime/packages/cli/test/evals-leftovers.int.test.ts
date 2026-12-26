// CAW-134: an agent under test can start a server inside the throw-away folder of its run. The harness stops exactly those
// instances, with the product's own `stop`, before it removes the folder. Real detached servers: a task and an app inside the
// folder, a task outside it. No model is called.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  allocatePort,
  buildRepo,
  claudeFreePath,
  hermeticEnv,
  killAllTracked,
  runCli,
  startInstance,
  useTempDirs,
} from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { makeWorkFolder } from './evals/lib/instance.ts';

const makeTemp = useTempDirs();
const CLI = join(import.meta.dirname, '..', 'dist', 'main.js');

/** Stops what a failing test left running, by the same `stop` a person would use. */
const stops: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  try {
    for (const stop of stops.splice(0)) await stop();
  } finally {
    await killAllTracked();
  }
}, 120_000);

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function pidOf(instanceDir: string): number {
  const state = JSON.parse(readFileSync(join(instanceDir, 'state.json'), 'utf8')) as { pid: number };
  return state.pid;
}

describe('the work folder of an eval run', () => {
  it('AUD-105 stops the instances started inside it, and no other, before it is removed', async () => {
    const root = makeTemp('evals-leftovers').path;
    const env: Record<string, string> = { ...hermeticEnv(root), PATH: claudeFreePath() };
    const cli = async (args: readonly string[], cwd: string, over: Record<string, string> = {}): Promise<void> => {
      const merged = { ...env, ...over };
      const done = await runCli(args, { mcsHome: merged['MCS_HOME'] ?? '', env: merged, cwd });
      expect(done.code, `${args.join(' ')}: ${done.stderr}`).toBe(0);
    };

    // a task of another repository: the harness must leave it alone
    const { repo } = buildRepo(join(root, 'repo'));
    await cli(['init', '--slug', 'outside', '--repo', repo], root);
    const outside = await startInstance({ repo, slug: 'outside', env }, { port: await allocatePort() });

    const work = makeWorkFolder({ launcher: CLI, mode: 'dev', codeStamp: '0000000000' }, false);
    // what the agent of the defect did: a task in its project folder
    const taskDir = join(work.cwd, '.claude', 'monitor', 'tasks', 'three-sessions');
    await cli(['init', '--slug', 'three-sessions'], work.cwd);
    // cwd `root` for the cleanups: after a passing run the work folder is gone
    stops.push(() =>
      runCli(['stop', '--task', 'three-sessions', '--repo', work.cwd], {
        mcsHome: env['MCS_HOME'] ?? '',
        env,
        cwd: root,
      }),
    );
    await cli(['start', '--task', 'three-sessions', '--port', String(await allocatePort())], work.cwd);
    // and the app, with a home of its own inside the folder
    const home = join(work.dir, 'own-home');
    const appEnv = { CAW_HOME: home, MCS_HOME: home };
    const appPort = String(await allocatePort());
    await cli(['config', 'set', 'server.port', appPort], work.cwd, appEnv);
    await cli(['config', 'set', 'server.portScan', '0'], work.cwd, appEnv);
    stops.push(() => runCli(['stop', '--user', '--force'], { mcsHome: home, env: { ...env, ...appEnv }, cwd: root }));
    await cli(['start', '--user', '--no-open', '--allow-elevated', '--port', appPort], work.cwd, appEnv);
    const inside = [pidOf(taskDir), pidOf(join(home, 'instances', 'user'))];
    expect(inside.map(isAlive)).toEqual([true, true]);

    await work.remove();

    expect(inside.map(isAlive)).toEqual([false, false]);
    expect(existsSync(work.dir)).toBe(false);
    expect(isAlive(outside.pid)).toBe(true);
    // nothing is left to stop, and a stop with the home inside the folder would make that folder again
    stops.length = 0;
  }, 120_000);
});
