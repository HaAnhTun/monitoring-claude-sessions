// A real demo instance for the cross-stack tests of the web client (CAW-173): the demo of the testkit, `init` and `start`
// through the built CLI in a hermetic temp root, a port of `allocatePort()`, and the API client of the web pointed at it.
// Nothing of the server package is imported: the server is a separate process, reached over HTTP only.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { PANEL_CONFIG_KEY, PANEL_KEYS, routes, type PanelKey } from '@mcs/shared';
import {
  allocatePort,
  buildDemo,
  hermeticEnv,
  makeTempDir,
  runCli,
  startInstance,
  waitFor,
  type DemoResult,
} from '@mcs/testkit';

import { createApiClient, type ApiClient } from '../../src/data/api-client.ts';
import { pathFor } from '../../src/data/endpoints.ts';

const SLUG = 'demo';
/** Generous: the machine that runs the tests is shared. */
const CLIENT_TIMEOUT_MS = 30_000;
const IMPORT_TIMEOUT_MS = 60_000;

export interface DemoInstanceOptions {
  /** Panels switched off in the instance config; every other panel is on. */
  readonly disabledPanels?: readonly PanelKey[];
  /** Removes the chain log of the demo repository before the start: the attempts panel then answers `partial`. */
  readonly withoutChainLog?: boolean;
  /** Marks the hooks as enabled in `instance.json`, so that the server publishes a route for the hook handler. */
  readonly withHooks?: boolean;
}

export interface DemoInstance {
  readonly port: number;
  readonly baseUrl: string;
  readonly demo: DemoResult;
  /** The hermetic environment of the instance. */
  readonly env: Readonly<Record<string, string>>;
  /** The web API client of this instance. */
  readonly api: ApiClient;
  /** Stops the server; its files stay. */
  halt(): Promise<void>;
  /** Starts it again on the same port: the same instance id, a new epoch. */
  resume(): Promise<void>;
  /** Stops the server and removes every file. */
  stop(): Promise<void>;
}

function enableHooks(repo: string): void {
  const file = join(repo, '.claude', 'monitor', 'tasks', SLUG, 'instance.json');
  const instance = JSON.parse(readFileSync(file, 'utf8')) as { hooks: { enabled: boolean } };
  instance.hooks.enabled = true;
  writeFileSync(file, `${JSON.stringify(instance, null, 2)}\n`);
}

/** Starts the instance and returns once all eight demo sessions are imported to the last byte. */
export async function startDemoInstance(options: DemoInstanceOptions = {}): Promise<DemoInstance> {
  const root = makeTempDir('web-int');
  const env = hermeticEnv(root.path);
  const mcsHome = join(root.path, 'mcs-home');
  let halt = (): Promise<void> => Promise.resolve();
  const stop = async (): Promise<void> => {
    try {
      await halt();
    } finally {
      root.remove();
    }
  };

  try {
    const demo = await buildDemo({ root: root.path, nowMs: Date.now() });
    if (options.withoutChainLog === true) rmSync(join(demo.repo, 'logs', 'chain.log'));
    const disabled = options.disabledPanels ?? [];
    // the demo config narrows the event window below what the runtime accepts; docker is off: no container is asked for
    const seed = {
      ...Object.fromEntries(Object.entries(demo.configJson).filter(([key]) => key !== 'limits')),
      panels: Object.fromEntries(PANEL_KEYS.map((key) => [PANEL_CONFIG_KEY[key], !disabled.includes(key)])),
    };
    const seedFile = join(root.path, 'seed.config.json');
    writeFileSync(seedFile, `${JSON.stringify(seed, null, 2)}\n`);

    const port = await allocatePort();
    const init = await runCli(
      ['init', '--name', SLUG, '--slug', SLUG, '--repo', demo.repo, '--config', seedFile, '--port', String(port)],
      { mcsHome, env },
    );
    if (init.code !== 0) throw new Error(`init exited ${String(init.code)}: ${init.stderr || init.stdout}`);
    // `hooks install` copies the hook file of the bundle, which a checkout build does not have: the flag it writes is set
    // here, and the test runs the built handler itself
    if (options.withHooks === true) enableHooks(demo.repo);
    // no scan for another port: a port that someone else took in between fails the start, instead of leaving this test to
    // talk to the other server
    const fixed = await runCli(
      ['configure', '--task', SLUG, '--repo', demo.repo, '--set', 'server.portScan=0', '--reason', 'test instance'],
      { mcsHome, env },
    );
    if (fixed.code !== 0) throw new Error(`configure exited ${String(fixed.code)}: ${fixed.stderr || fixed.stdout}`);

    const resume = async (): Promise<void> => {
      const started = await startInstance({ repo: demo.repo, slug: SLUG, env }, { port });
      halt = () => started.stop();
    };
    await resume();

    const baseUrl = `http://127.0.0.1:${String(port)}`;
    const api = createApiClient({ baseUrl, timeoutMs: CLIENT_TIMEOUT_MS });
    const ids = Object.values(demo.sessions).map((session) => session.sessionId);
    await waitFor(
      async () => {
        const page = await api.get('sessions', routes.listSessions.path, routes.listSessions.response, {
          query: { limit: '100' },
        });
        const listed = new Set(page.items.map((item) => item.id));
        if (!ids.every((id) => listed.has(id))) return false;
        for (const sessionId of ids) {
          const path = pathFor('session', routes.getSession, { sessionId });
          const detail = await api.get('session', path, routes.getSession.response);
          if (detail.files.some((file) => file.behindBytes !== 0)) return false;
        }
        return true;
      },
      { what: 'every demo transcript imported', timeoutMs: IMPORT_TIMEOUT_MS, intervalMs: 200 },
    );

    return { port, baseUrl, demo, env, api, halt: () => halt(), resume, stop };
  } catch (error) {
    await stop().catch(() => undefined);
    throw error;
  }
}
