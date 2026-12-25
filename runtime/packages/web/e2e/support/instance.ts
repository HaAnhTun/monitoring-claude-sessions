// A real instance for the browser specs of CAW-170 (04 11.4): the demo data of the testkit in a temp tree of its own, the real
// CLI (`init`, optionally `hooks enable`, `start`), and hook payloads through the real handler only. No settings
// file is touched: `hooks enable` changes the task and its route file below the temp MCS_HOME. `stop()` stops the instance,
// asserts that the port is closed and that the temp tree is gone. Run the specs inside the machine lock, after `npm run build`.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { CLI_NAME, routes } from '@mcs/shared';
import {
  allocatePort,
  assertPortClosed,
  buildClaudeHome,
  buildDemo,
  hermeticEnv,
  httpRequest,
  makeTempDir,
  runCli,
  runHookHandler,
  startInstance,
  waitFor,
  type DemoLetter,
  type DemoResult,
  type SessionSpec,
  type StartedInstance,
} from '@mcs/testkit';

/** The ports of the Playwright suites (plan section 3.2). */
export const E2E_PORT_RANGE: readonly [number, number] = [18500, 18599];

export interface E2eOptions {
  readonly slug: string;
  /** Demo letters to write (default: all eight). */
  readonly letters?: DemoLetter[];
  /** Run `hooks enable`, so that the handler routes payloads of this repository to the instance. */
  readonly hooks?: boolean;
  /**
   * The per-user state folder. Default: one inside the temp tree of the instance. A second instance passes the folder of the
   * first, so that one hook handler serves both and the route files alone decide (02 2.6.2).
   */
  readonly mcsHome?: string;
  /** Sessions written next to the demo ones before the first start. */
  readonly sessions?: (at: { repo: string; project: string; nowMs: number }) => SessionSpec[];
  /** Changes the demo config before `init` (the safety spec of CAW-171 adds a session rule). */
  readonly seed?: (config: Record<string, unknown>) => Record<string, unknown>;
}

export interface E2eInstance {
  readonly baseUrl: string;
  readonly port: number;
  /** The temp tree of this instance. */
  readonly root: string;
  readonly repo: string;
  readonly slug: string;
  readonly mcsHome: string;
  /** `<repo>/.claude/monitor/tasks/<slug>`. */
  readonly workspace: string;
  readonly demo: DemoResult;
  /** Runs the real CLI with the environment of the instance; rejects when it does not exit 0. */
  mcs(args: readonly string[]): Promise<{ stdout: string; stderr: string }>;
  /** One payload through the real hook handler, as Claude Code runs it. */
  deliver(payload: unknown): Promise<{ code: number; stdout: string; stderr: string }>;
  /** The body of `GET <path>`; rejects on a status other than 200. */
  getJson(path: string): Promise<unknown>;
  /** Waits until the list holds each of these sessions and their transcript files are imported to the end. */
  settle(sessionIds: readonly string[]): Promise<void>;
  /** `stop` through the CLI; the data stays for `start`. */
  halt(): Promise<void>;
  start(): Promise<void>;
  restart(): Promise<void>;
  /** Stops the instance, asserts that the port is closed, removes the temp tree and asserts that it is gone. */
  stop(): Promise<void>;
}

/** Starts an instance; a failing step stops what was started, removes the temp tree and rejects. */
export async function startE2eInstance(options: E2eOptions): Promise<E2eInstance> {
  const nowMs = Date.now();
  const temp = makeTempDir('e2e');
  let running: StartedInstance | undefined;
  let port = 0;

  const stop = async (): Promise<void> => {
    const failures: string[] = [];
    try {
      if (running !== undefined) await running.stop();
      running = undefined;
      if (port !== 0) await assertPortClosed(port);
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    } finally {
      temp.remove();
    }
    if (existsSync(temp.path)) failures.push(`the temp tree is still there: ${temp.path}`);
    if (failures.length > 0) throw new Error(`e2e instance stop: ${failures.join('; ')}`);
  };

  try {
    const root = temp.path;
    const env = hermeticEnv(root);
    const mcsHome = options.mcsHome ?? join(root, 'mcs-home');
    // both names: CAW_HOME wins, so an `options.mcsHome` must replace it too
    env['CAW_HOME'] = mcsHome;
    env['MCS_HOME'] = mcsHome;
    for (const dir of [mcsHome, join(root, 'home')]) mkdirSync(dir, { recursive: true });

    const demo = await buildDemo({
      root,
      nowMs,
      ...(options.letters === undefined ? {} : { letters: options.letters }),
    });
    if (options.sessions !== undefined) {
      const sessions = options.sessions({ repo: demo.repo, project: basename(demo.projectDir), nowMs });
      buildClaudeHome(demo.claudeHome, { sessions, nowMs });
    }

    const mcs = async (args: readonly string[]): Promise<{ stdout: string; stderr: string }> => {
      const result = await runCli(args, { mcsHome, env });
      if (result.code !== 0) {
        throw new Error(
          `${CLI_NAME} ${args[0] ?? ''} exited ${String(result.code)}: ${result.stderr || result.stdout}`,
        );
      }
      return result;
    };

    // The demo config is the legacy flat config. Its event window (`limits.event_window_mb: 0.2`) is below what the runtime
    // accepts, so `limits` is left out of the seed; everything else, `poll.stale_after_ms` included, is used as written.
    const seed = Object.fromEntries(Object.entries(demo.configJson).filter(([key]) => key !== 'limits'));
    const seedFile = join(root, 'e2e.seed.config.json');
    writeFileSync(seedFile, `${JSON.stringify(options.seed?.(seed) ?? seed, null, 2)}\n`);

    port = await allocatePort(E2E_PORT_RANGE);
    const task = ['--task', options.slug, '--repo', demo.repo];
    await mcs([
      'init',
      '--name',
      `FIXTURE ${options.slug}`,
      '--slug',
      options.slug,
      '--repo',
      demo.repo,
      '--port',
      String(port),
      '--config',
      seedFile,
    ]);
    if (options.hooks === true) await mcs(['hooks', 'enable', ...task]);

    const start = async (): Promise<void> => {
      running = await startInstance({ repo: demo.repo, slug: options.slug, env }, { port });
    };
    const halt = async (): Promise<void> => {
      await running?.stop();
      running = undefined;
    };
    const getJson = async (path: string): Promise<unknown> => {
      const reply = await httpRequest(port, path);
      if (reply.status !== 200) throw new Error(`GET ${path} answered ${String(reply.status)}`);
      const body: unknown = JSON.parse(reply.body);
      return body;
    };
    const settle = async (sessionIds: readonly string[]): Promise<void> => {
      await waitFor(
        async () => {
          for (const id of sessionIds) {
            const detail = routes.getSession.response.parse(await getJson(`/api/v3/sessions/${id}`));
            if (!detail.files.every((file) => file.state === 'active' && file.behindBytes === 0)) return false;
          }
          return true;
        },
        { what: `${String(sessionIds.length)} imported sessions`, timeoutMs: 90_000, intervalMs: 250 },
      );
    };

    await start();
    return {
      baseUrl: `http://127.0.0.1:${String(port)}`,
      port,
      root,
      repo: demo.repo,
      slug: options.slug,
      mcsHome,
      workspace: join(demo.repo, '.claude', 'monitor', 'tasks', options.slug),
      demo,
      mcs,
      deliver: (payload) => runHookHandler(payload, { mcsHome }),
      getJson,
      settle,
      halt,
      start,
      restart: async () => {
        await halt();
        await start();
      },
      stop,
    };
  } catch (error) {
    await stop().catch(() => undefined);
    throw error;
  }
}
