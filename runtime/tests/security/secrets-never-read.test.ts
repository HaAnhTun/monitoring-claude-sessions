// SEC-24 (05 sections 5.3 S-SEC and 5.6, ADR 0077 point 4): the real user settings and key files are never read or changed.
// Nothing real is opened to prove it: every process runs with `HOME`, `USERPROFILE`, `CLAUDE_CONFIG_DIR` and `MCS_HOME` in a
// temp root that holds decoy settings files and decoy `sessions/<pid>.key` files. After the whole flow the decoys are byte
// for byte the same, no process has opened a key file (every Node process records the files it opens), the key canary is in
// no output, and the installer resolves every scope inside the root.
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assertScopeAllowed,
  createRegistryReader,
  nodeExternalFs,
  projectFolderName,
  settingsPathFor,
  type ExternalFs,
} from '@mcs/engine';
import { CliEnvelopeSchema, HooksApplyResultSchema } from '@mcs/shared';
import { CANARY, TranscriptBuilder, scanFilesFor, waitFor, writeRegistryEntry, type UserSandbox } from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { enableHooks, forward, hookSource, spoolEnvelopes, watchTranscriptsIn } from '../isolation/_hooks.ts';
import { getJson, settled } from '../isolation/_data.ts';
import { killMcpServers, startMcp } from './_mcp.ts';
import { probeEnv, readProbe, type ProbeRecord } from './_probe.ts';
import { START_TIMEOUT_MS, closeAll, initTask, startTask, startUser, type TaskHome } from './_server.ts';

const SLUG = 'demo';
const SESSION = 'ab2cab2c-0000-4000-8000-0000000000a1';
/** A live process: the test itself, so that the registry entry is one a reader looks at. */
const PID = process.pid;

const RUNTIME_DIR = fileURLToPath(new URL('../../', import.meta.url));

const SETTINGS_FILE = /[\\/]settings(?:\.local)?\.json$/i;
const KEY_FILE = /\.key$/i;

interface Decoy {
  readonly file: string;
  readonly bytes: Buffer;
}

function decoy(decoys: Decoy[], file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  decoys.push({ file, bytes: Buffer.from(content) });
}

const settingsDecoy = (name: string): string =>
  `${JSON.stringify({ env: { FIXTURE_SETTING: `SNTL-settings-${name}` }, permissions: { allow: [] } }, null, 2)}\n`;

/** The settings files a scope could mean, and the key files, below a Claude home and a repository of the root. */
function writeDecoys(decoys: Decoy[], claudeHomes: readonly string[], repo: string | null): void {
  for (const [i, home] of claudeHomes.entries()) {
    for (const name of ['settings.json', 'settings.local.json']) {
      decoy(decoys, join(home, name), settingsDecoy(`home${String(i)}-${name}`));
    }
    writeRegistryEntry(home, { pid: PID, sessionId: SESSION, status: 'busy' });
    decoy(decoys, join(home, 'sessions', `${String(PID)}.key`), CANARY.key);
  }
  if (repo === null) return;
  for (const name of ['settings.json', 'settings.local.json']) {
    decoy(decoys, join(repo, '.claude', name), settingsDecoy(`repo-${name}`));
  }
}

const decoys: Decoy[] = [];
/** Every text a process of the flow said: CLI output, API answers, MCP frames. */
const outputs: string[] = [];
let task: TaskHome;
let probe: string;
let elsewhere: string;

async function mcs(args: readonly string[], codes: readonly number[] = [0]): Promise<string> {
  const run = await task.mcs(args);
  outputs.push(run.stdout, run.stderr);
  expect(codes, `${args.join(' ')}: ${run.stderr}`).toContain(run.code);
  return run.stdout;
}

async function transcriptFlow(): Promise<void> {
  const dir = join(task.claudeHome, 'projects', projectFolderName(task.repo).name);
  const workspace = { slug: SLUG, dir: task.ws, mcs: (args: readonly string[]) => task.mcs(args) };
  await watchTranscriptsIn(workspace, dir);
  await mcs(['configure', '--task', SLUG, '--set', 'include_unmatched=true', '--reason', 'sec suite']);
  enableHooks(workspace);
  const b = new TranscriptBuilder({
    sessionId: SESSION,
    cwd: forward(join(dir, 'FIXTURE-cwd')),
    startMs: Date.now() - 600_000,
  });
  b.user('FIXTURE secrets prompt');
  b.assistant({ messageId: 'msg_secrets_reply', text: 'FIXTURE reply', stop: 'end_turn' });
  b.write(join(dir, `${SESSION}.jsonl`));

  await startTask(task);
  await settled(task.port, [SESSION]);
  // the handler with the environment of this root, and switched on
  const handlerEnv = { ...task.env };
  delete handlerEnv['MCS_HOOK_DISABLE'];
  await hookSource(task.env, dir, SESSION).fire('Stop', {}, handlerEnv);
  await waitFor(() => spoolEnvelopes({ dir: task.ws }).length === 1, { what: 'the hook line in the spool' });
}

/**
 * `mcs <args>` of the skill folder a user gets (the committed one, copied into the root): the installer refuses to copy a hook
 * file out of the source layout.
 */
function installed(
  launcher: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [launcher, ...args, '--repo', task.repo],
      { cwd: task.root, env: { ...env }, windowsHide: true, timeout: 90_000 },
      (error, stdout, stderr) => {
        resolve({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : -1, stdout, stderr });
      },
    );
  });
}

let launcher: string;

async function hooks(args: readonly string[], codes: readonly number[] = [0]): Promise<string> {
  const run = await installed(launcher, ['hooks', ...args, '--task', SLUG], task.env);
  outputs.push(run.stdout, run.stderr);
  expect(codes, `hooks ${args.join(' ')}: ${run.stderr}`).toContain(run.code);
  return run.stdout;
}

async function installerFlow(): Promise<void> {
  const skill = join(task.root, 'skill');
  cpSync(join(RUNTIME_DIR, '..', 'skills', 'monitoring-claude-sessions'), skill, { recursive: true });
  launcher = join(skill, 'scripts', 'mcs.mjs');
  await hooks(['install']);
  await hooks(['install', '--scope', 'user']);
  await hooks(['install', '--settings-file', elsewhere, '--yes']);
  // the file it was told to write is really written: the installer ran
  expect(readFileSync(elsewhere, 'utf8')).toContain('--mcs-hook');
  await hooks(['status', '--json']);
  await hooks(['verify', '--settings-file', elsewhere], [0, 1]);
  await hooks(['uninstall']);
  await hooks(['uninstall', '--scope', 'user']);
  await hooks(['uninstall', '--settings-file', elsewhere, '--yes']);

  // with no CLAUDE_CONFIG_DIR a process takes the user scope from its own home folder, which is the decoy home
  const dry = await installed(launcher, ['hooks', 'install', '--scope', 'user', '--json'], {
    ...task.env,
    CLAUDE_CONFIG_DIR: '',
  });
  outputs.push(dry.stdout, dry.stderr);
  expect(dry.code, dry.stderr).toBe(0);
  homeScope = HooksApplyResultSchema.parse(CliEnvelopeSchema.parse(JSON.parse(dry.stdout)).data).settingsPath;
}

/** The settings file the user scope meant when only the home folder said where. */
let homeScope: string;

async function readFlow(): Promise<void> {
  for (const includeText of [false, true]) {
    const { client } = await startMcp({ repo: task.repo, env: task.env, cwd: task.root, includeText });
    await client.call('mcs_list_sessions', { all: true });
    await client.call('mcs_instance_status');
    if (includeText) await client.call('mcs_read_transcript', { session: SESSION });
    const { stdout, stderr } = await client.close();
    outputs.push(stdout, stderr);
  }
  await mcs(['doctor', '--task', SLUG, '--json'], [0, 1]);
  await mcs(['discover', '--json']);
  await mcs(['sessions', 'show', '--task', SLUG, '--session', SESSION, '--include-text', '--json']);
  await mcs(['diagnostics', '--task', SLUG, '--out', join(task.root, 'diagnostics.json')]);
  for (const path of [
    '/api/v3/health',
    '/api/v3/config',
    '/api/v3/errors?limit=200',
    '/api/v3/sessions?range=all&includeUnmatched=1',
    `/api/v3/sessions/${SESSION}/transcript`,
  ]) {
    outputs.push((await getJson(task.port, path)).text);
  }
  await mcs(['stop', '--task', SLUG]);
}

/** The app reads the registry of the Claude home too (the folders of its sidebar, the link of a session). */
async function appFlow(): Promise<UserSandbox> {
  let sandbox: UserSandbox | undefined;
  const app = await startUser(
    'sec-secrets-app',
    (made) => {
      sandbox = made;
      writeDecoys(decoys, [made.paths.claudeHome, join(made.paths.home, '.claude')], null);
    },
    probeEnv(probe),
  );
  const cookie = await app.exchange();
  for (const path of ['/api/v3/folders', '/api/v3/terminal/state', '/api/v3/sessions?includeUnmatched=1']) {
    const reply = await app.api(cookie).get(path);
    expect(reply.status, path).toBe(200);
    outputs.push(reply.body);
  }
  const doctor = await app.runCli(['doctor', '--user', '--json'], { env: probeEnv(probe) });
  outputs.push(doctor.stdout, doctor.stderr);
  await app.stop({ keepFiles: true });
  if (sandbox === undefined) throw new Error('the app was not prepared');
  return sandbox;
}

let app: UserSandbox;

beforeAll(async () => {
  task = await initTask('sec-secrets', (root, env) => {
    probe = join(root, 'probe.ndjson');
    elsewhere = join(root, 'elsewhere', 'settings.local.json');
    Object.assign(env, probeEnv(probe), { MCS_LOG_LEVEL: 'debug' });
    writeDecoys(decoys, [env['CLAUDE_CONFIG_DIR'] ?? '', join(env['HOME'] ?? '', '.claude')], join(root, 'repo'));
  });
  await transcriptFlow();
  await installerFlow();
  await readFlow();
  app = await appFlow();
}, 4 * START_TIMEOUT_MS);

afterAll(async () => {
  await killMcpServers();
  await closeAll();
}, START_TIMEOUT_MS);

const touched = (records: readonly ProbeRecord[], pattern: RegExp): ProbeRecord[] =>
  records.filter((entry) => (entry.op === 'open' || entry.op === 'write') && pattern.test(entry.target));

const inside = (root: string, file: string): boolean => {
  const rel = relative(resolve(root), resolve(file));
  // an absolute answer is a path of another drive
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

describe('secrets and real settings are never read (SEC-24)', () => {
  it('leaves every decoy settings and key file byte for byte as it was', () => {
    expect(decoys.length).toBeGreaterThanOrEqual(14);
    for (const { file, bytes } of decoys) expect(readFileSync(file).equals(bytes), file).toBe(true);
  });

  it('opens no key file in any process, and the key canary is in no output and no file of the monitor', () => {
    const records = readProbe(probe);
    // the instrumentation is in the CLI, the server and the hook handler, and it saw the registry being read
    const loaded = new Set(records.filter((entry) => entry.op === 'loaded').map((entry) => entry.who));
    expect([...loaded]).toEqual(expect.arrayContaining(['main.js', 'mcs-hook.mjs']));
    expect(records.some((entry) => entry.words.some((word) => word.startsWith('--mcs-instance=')))).toBe(true);
    const registry = touched(records, /[\\/]sessions[\\/]\d+\.json$/);
    // of the task and of the app
    for (const home of [task.claudeHome, app.paths.claudeHome]) {
      expect(
        registry.some((entry) => inside(home, entry.target)),
        home,
      ).toBe(true);
    }

    expect(touched(records, KEY_FILE)).toEqual([]);
    expect(outputs.filter((text) => text.includes(CANARY.key))).toEqual([]);
    expect(scanFilesFor([task.ws, task.mcsHome, join(task.root, 'diagnostics.json')], [CANARY.key])).toEqual([]);
    expect(scanFilesFor([app.paths.mcsHome], [CANARY.key])).toEqual([]);
  });

  it('writes no settings file but the one it was told to, and opens nothing of the real Claude home', () => {
    const records = readProbe(probe);
    const written = touched(records, SETTINGS_FILE).filter((entry) => entry.op === 'write');
    expect(written.filter((entry) => !inside(dirname(elsewhere), entry.target))).toEqual([]);
    // the real folder is only named to be compared with: nothing here opens or lists it
    const real = join(homedir(), '.claude');
    expect(records.filter((entry) => entry.op !== 'loaded' && inside(real, entry.target))).toEqual([]);
  });

  it('resolves every scope of the installer inside the temp root and refuses the shared project file', () => {
    const input = { repoRoot: task.repo, env: task.env };
    for (const scope of ['project-local', 'user']) {
      const file = settingsPathFor(scope, input);
      expect(inside(task.root, file), file).toBe(true);
      expect(() => {
        assertScopeAllowed('file', file, task.env);
      }).not.toThrow();
    }
    expect(() => settingsPathFor('project', input)).toThrow(/never installed there/);
    expect(() => {
      assertScopeAllowed('file', join(task.repo, '.claude', 'settings.json'), task.env);
    }).toThrow(/never installed there/);

    expect(resolve(homeScope)).toBe(resolve(task.env['HOME'] ?? '', '.claude', 'settings.json'));
  });

  it('opens only the .json entries of the registry folder', async () => {
    const seen: string[] = [];
    const spy: ExternalFs = {
      ...nodeExternalFs,
      readSmall: (file, maxBytes) => {
        seen.push(basename(file));
        return nodeExternalFs.readSmall(file, maxBytes);
      },
    };
    expect(readdirSync(join(task.claudeHome, 'sessions')).sort()).toEqual(
      [`${String(PID)}.json`, `${String(PID)}.key`].sort(),
    );
    const reader = createRegistryReader({
      claudeHome: task.claudeHome,
      now: () => Date.now(),
      isKnownSession: () => true,
      pidAlive: () => true,
      fs: spy,
    });
    await reader.poll();
    expect(seen).toEqual([`${String(PID)}.json`]);
  });

  it('names a settings file only in the hooks installer and its commands', () => {
    const packages = join(RUNTIME_DIR, 'packages');
    const roots = [
      ...readdirSync(packages)
        .filter((name) => name !== 'testkit')
        .map((name) => join(packages, name, 'src')),
      join(RUNTIME_DIR, 'scripts'),
      join(RUNTIME_DIR, '..', 'skills', 'monitoring-claude-sessions', 'scripts'),
    ];
    const naming = roots
      .flatMap((root) =>
        readdirSync(root, { recursive: true, encoding: 'utf8' })
          .filter((file) => /\.[cm]?[jt]sx?$/.test(file) && !/\.test\.[cm]?[jt]sx?$/.test(file))
          .map((file) => join(root, file)),
      )
      .filter((file) => /\bsettings(?:\.local)?\.json\b/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(RUNTIME_DIR, file).split(sep).join('/'))
      .sort();
    expect(naming).toEqual([
      'packages/cli/src/commands/hooks/shared.ts',
      'packages/engine/src/hooks/installer/settings-io.ts',
    ]);
  });
});
