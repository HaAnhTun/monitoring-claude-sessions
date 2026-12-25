// The forwarding launcher of the skill folder before the rename (design 07 section 7.1, ADR 0106). `install.mjs` copies this
// file to `<skills>/monitoring-claude-sessions/scripts/mcs.mjs`, where scripts, `.bat` files and MCP registrations still call
// it; it hands argv to `caw.mjs` of the folder `claude-agent-workspace` next to it, in this process, so that the output and
// the exit code are the launcher's own. The program name is `mcs` and the launcher path is that of `caw.mjs`, so that the
// commands the CLI prints name the new folder. ES2020, no top-level await: an old Node still reaches the floor message of
// `caw.mjs`. `node:*` imports only.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const target = join(here, '..', '..', 'claude-agent-workspace', 'scripts', 'caw.mjs');

function fail(line) {
  process.stderr.write(line + '\n');
  process.exitCode = 1;
}

if (existsSync(target)) {
  import(pathToFileURL(target).href)
    .then((launcher) =>
      launcher.run(process.argv.slice(2), {
        program: 'mcs',
        launcherPath: target,
      }),
    )
    .catch((error) => fail(`ERROR: cannot run ${target}: ${error instanceof Error ? error.message : String(error)}`));
} else {
  fail(
    'ERROR: Claude Agent Workspace is not installed next to this folder ' +
      `(expected ${target}); run node install.mjs from its checkout`,
  );
}
