// `claude plugin validate --strict` on a copy of the plugin (ADR 0105): the id `agent-workspace` passes and the product name
// as a plugin id is refused, which is why the two differ. Runs only where Claude Code with the `plugin` command is on PATH.
// The CLI gets a temp home and a temp config folder and no variable of the developer's session.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { skillFolder } from '@mcs/testkit';
import { afterAll, describe, expect, it } from 'vitest';

// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as flow from '../../scripts/plugin-flow.mjs';
import { REPO } from './tracked-files.ts';

const { findClaude } = flow as unknown as {
  findClaude: (explicit: string | undefined, env: NodeJS.ProcessEnv) => string[];
};

const PLUGIN_ID = 'agent-workspace';
const PRODUCT_AS_ID = 'claude-agent-workspace';
const TIMEOUT = 120_000;

const root = mkdtempSync(join(tmpdir(), 'mcs-plugin-validate-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function folder(...parts: string[]): string {
  const dir = join(root, ...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const home = folder('home');
const env: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:CLAUDE|ANTHROPIC)/i.test(name))),
  HOME: home,
  USERPROFILE: home,
  APPDATA: folder('home', 'AppData', 'Roaming'),
  LOCALAPPDATA: folder('home', 'AppData', 'Local'),
  XDG_CONFIG_HOME: folder('home', '.config'),
  CLAUDE_CONFIG_DIR: folder('claude-config'),
  DISABLE_AUTOUPDATER: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
};

function claude(command: readonly string[], args: readonly string[]): { code: number | null; output: string } {
  const [program, ...first] = command;
  const run = spawnSync(program ?? '', [...first, ...args], {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: TIMEOUT,
    windowsHide: true,
  });
  return { code: run.status, output: `${run.stdout}${run.stderr}` };
}

/** The command line of a Claude Code that can validate a plugin, or `null`. */
function validator(): string[] | null {
  let command: string[];
  try {
    command = findClaude(undefined, process.env);
  } catch {
    return null;
  }
  return claude(command, ['plugin', 'validate', '--help']).code === 0 ? command : null;
}

/** The plugin of the checkout with its manifest under the given id, without the development files around it. */
function pluginNamed(id: string): string {
  const dir = folder(id);
  const manifest = JSON.parse(readFileSync(join(REPO, '.claude-plugin', 'plugin.json'), 'utf8')) as { name: string };
  writeFileSync(join(folder(id, '.claude-plugin'), 'plugin.json'), JSON.stringify({ ...manifest, name: id }));
  const skill = skillFolder();
  cpSync(join(skill, 'SKILL.md'), join(folder(id, 'skills', basename(skill)), 'SKILL.md'));
  return dir;
}

const command = validator();
// Vitest runs no hook of a file whose tests are all skipped, so the folder goes here then.
if (command === null) rmSync(root, { recursive: true, force: true });

describe.skipIf(command === null)('claude plugin validate (ADR 0105)', () => {
  it(
    `accepts the plugin id ${PLUGIN_ID}, which the manifest holds`,
    () => {
      const manifest = JSON.parse(readFileSync(join(REPO, '.claude-plugin', 'plugin.json'), 'utf8')) as {
        name: string;
      };
      expect(manifest.name).toBe(PLUGIN_ID);
      const run = claude(command ?? [], ['plugin', 'validate', '--strict', pluginNamed(PLUGIN_ID)]);
      expect(run.code, run.output).toBe(0);
    },
    TIMEOUT,
  );

  it(
    `rejects ${PRODUCT_AS_ID} as a plugin id`,
    () => {
      const run = claude(command ?? [], ['plugin', 'validate', '--strict', pluginNamed(PRODUCT_AS_ID)]);
      expect(run.code, run.output).toBe(1);
      expect(run.output).toContain(`"${PRODUCT_AS_ID}" is reserved`);
    },
    TIMEOUT,
  );
});
