// `startInstance` of the testkit against a port that is already taken. A task scans to the next free port (`server.portScan`),
// while the port the test asked for is answered by another server: the start has to fail, not hand out that server.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import {
  allocatePort,
  assertPortClosed,
  buildRepo,
  hermeticEnv,
  httpRequest,
  killAllTracked,
  runCli,
  startInstance,
  useTempDirs,
} from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

const makeTemp = useTempDirs();

// A loaded machine needs more than the 20 s hook default to stop a real instance; the stop falls back to ending the tree.
afterEach(async () => {
  await killAllTracked();
}, 120_000);

async function instanceIdAt(port: number): Promise<unknown> {
  const reply = await httpRequest(port, '/api/v3/health');
  return (JSON.parse(reply.body) as { instanceId?: unknown }).instanceId;
}

describe('startInstance with the port already taken', () => {
  it('fails and names both ports, stops the task that scanned away and leaves the holder of the port alone', async () => {
    const root = makeTemp('testkit-start').path;
    const { repo, tasksRoot } = buildRepo(join(root, 'repo'));
    const env = hermeticEnv(root);
    const mcsHome = env['MCS_HOME'] ?? join(root, 'mcs-home');
    const port = await allocatePort();
    for (const slug of ['a', 'b']) {
      const made = await runCli(
        ['init', '--name', `Task ${slug}`, '--slug', slug, '--port', String(port), '--repo', repo],
        { mcsHome, env },
      );
      expect(made.code, made.stderr).toBe(0);
    }
    const holder = await startInstance({ repo, slug: 'a', env }, { port });
    const holderId = await instanceIdAt(port);

    const failure = await startInstance({ repo, slug: 'b', env }, { port }).then(
      () => null,
      (error: unknown) => String(error),
    );
    expect(failure).toMatch(new RegExp(`task b listens on port \\d+, not on port ${String(port)}\\b`));

    const scanned = Number(/listens on port (\d+)/.exec(failure ?? '')?.[1]);
    expect(scanned).not.toBe(port);
    await assertPortClosed(scanned);
    expect(existsSync(join(tasksRoot, 'b', 'state.json'))).toBe(false);
    expect(await instanceIdAt(port)).toBe(holderId);
    await holder.stop();
  }, 120_000);
});
