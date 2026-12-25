// `mcs serve` ends gracefully on every signal the platform delivers (05 4.9, 01 4.5): the signal is sent to the command
// only, as `kill`, a service manager or a closed session does, and the command passes it on. The server process itself
// under SIGTERM and SIGHUP is covered by `packages/server/test/posix-control.int.test.ts`.
//
// Windows: skipped. Console control events cannot be sent to a process that has no console of its own, and
// `process.kill` ends a process there without running any handler (01 4.5). Ctrl+C forwarding is covered by the unit
// tests of `serveForeground`, the forced stop by `process-lifecycle.test.ts`.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CLI_NAME, StateFileSchema } from '@mcs/shared';
import { allocatePort, assertPortClosed, httpRequest, spawnTracked, waitFor } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { SLUG, createRig, type Rig } from './_rig.ts';

const CLI = fileURLToPath(new URL('../../packages/cli/dist/main.js', import.meta.url));
/** The servers started here: one that a failing test left behind is ended. */
const servers: number[] = [];

afterEach(() => {
  for (const pid of servers.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // gone already
    }
  }
});

async function serving(rig: Rig, port: number): Promise<ReturnType<typeof spawnTracked>> {
  const command = spawnTracked(
    process.execPath,
    ['--no-warnings', CLI, 'serve', '--task', SLUG, '--repo', rig.repo, '--port', String(port)],
    { cwd: rig.root, env: rig.env },
  );
  const stateFile = path.join(rig.dir, 'state.json');
  await waitFor(async () => existsSync(stateFile) && (await httpRequest(port, '/api/v3/health')).status === 200, {
    what: 'the foreground server to answer',
    timeoutMs: 30_000,
  });
  servers.push(StateFileSchema.parse(JSON.parse(readFileSync(stateFile, 'utf8'))).pid);
  return command;
}

describe.skipIf(process.platform === 'win32')(`${CLI_NAME} serve under a signal (POSIX)`, () => {
  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    '%s: exit 0, the server is gone, state.json is removed and the port is closed',
    async (signal) => {
      const rig = await createRig('res-signals');
      const port = await allocatePort();
      const command = await serving(rig, port);

      process.kill(command.pid, signal);

      expect(await command.exited).toBe(0);
      expect(existsSync(path.join(rig.dir, 'state.json'))).toBe(false);
      await assertPortClosed(port);
    },
    60_000,
  );
});
