// SEC-24 (05 sections 5.3 S-SEC and 5.6, ADR 0077 point 4): the real user settings and key files are never read or changed.
// Nothing real is opened to prove it: every process runs with `HOME`, `USERPROFILE`, `CLAUDE_CONFIG_DIR` and `MCS_HOME` in a
// temp root that holds decoy settings files and decoy `sessions/<pid>.key` files. After the whole flow the decoys are byte
// for byte the same, no process has opened a key file (every Node process records the files it opens), the key canary is in
// no output, and the installer resolves every scope inside the root. The layout store has a `settings.json` of its own, so
// the last tests hold its code to its own folder, away from every Claude config directory.
import { execFile } from 'node:child_process';
import { cpSync, linkSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assertScopeAllowed,
  createRegistryReader,
  nodeExternalFs,
  projectFolderName,
  resolveWorkspace,
  settingsPathFor,
  userInstanceDirOf,
  type ExternalFs,
  type WorkspaceRef,
} from '@mcs/engine';
import {
  createNodeCustomizeFs,
  customizePaths,
  openCustomizeStore,
  type CustomizeFs,
  type CustomizeStore,
} from '@mcs/engine/customize';
import { CliEnvelopeSchema, HooksApplyResultSchema } from '@mcs/shared';
import { BOOTSTRAP_PANEL_FACTS, createStaticCatalogue } from '@mcs/shared/layout';
import {
  CANARY,
  FIXTURE_EPOCH_MS,
  FakeClock,
  TranscriptBuilder,
  makeJunction,
  scanFilesFor,
  skillFolder,
  waitFor,
  writeRegistryEntry,
  type UserSandbox,
} from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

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

/** The product code that may name a settings file of Claude Code: the hooks installer and the help of its commands. */
const CLAUDE_SETTINGS_NAMED_IN = [
  'packages/cli/src/commands/hooks/shared.ts',
  'packages/engine/src/hooks/installer/settings-io.ts',
];
/**
 * The launch safety of agent control (ADR 0117) reads the settings files of a session before a program may drive it. It
 * reads and never writes; a test below holds it to that.
 */
const CLAUDE_SETTINGS_READ_BY = ['packages/engine/src/terminal-control/launch-settings.ts'];
/**
 * The layout store (ADR 0121) has a switch file of its own, `<instance>/customize/settings.json`. These files name that one
 * and no settings file of Claude Code; the tests of the layout code below prove it. A file is added here only for that
 * switch.
 * `customize/guide.ts` names it in the list of the app's own files that nobody reads or edits by hand.
 */
const LAYOUT_SWITCH_NAMED_IN = [
  'packages/engine/src/customize/paths.ts',
  'packages/engine/src/customize/settings.ts',
  'packages/engine/src/customize/store.ts',
  'packages/engine/src/customize/watcher.ts',
  'packages/shared/src/customize/guide.ts',
  'packages/shared/src/layout/files.ts',
  'packages/shared/src/layout/json-schema.ts',
];

/**
 * The layout code, and all it may import from outside its own folder. None of these modules leads to a home folder or to the
 * environment, so the code can only work below the folder its caller gives it.
 */
const LAYOUT_CODE: Readonly<Record<string, readonly string[]>> = {
  'packages/engine/src/customize': [
    '@mcs/shared',
    '@mcs/shared/customize',
    '@mcs/shared/layout',
    'node:crypto',
    'node:fs',
    'node:fs/promises',
    'node:path',
    'node:timers/promises',
    '../audit/writer.ts',
    '../log/logger.ts',
    '../platform/fsx.ts',
    '../platform/watch-hint.ts',
    '../runtime/error-ring.ts',
    '../workspace/paths.ts',
  ],
  'packages/shared/src/layout': [
    'zod',
    '../api/entities.ts',
    // a data source of a panel reads its query keys from the schema of the route it asks (ADR 0131)
    '../api/filters.ts',
    '../api/ids.ts',
    '../api/routes.ts',
    '../api/terminal.ts',
    '../api/time.ts',
    '../ids.ts',
  ],
  // the guide of `customize` (ADR 0128), which the layout writer of the engine imports. Its `../layout/` modules are sources
  // of the folder above, which the entry above scans: the data panels (ADR 0131) and the verdict of `layout verify` (0129)
  // among them
  'packages/shared/src/customize': [
    'zod',
    '../product.ts',
    '../version.ts',
    '../cli/customize-results.ts',
    '../cli/watch.ts',
    '../api/entities.ts',
    '../api/ids.ts',
    '../layout/builtin.ts',
    '../layout/builtin-panels.generated.ts',
    '../layout/catalogue.ts',
    '../layout/data/describe.ts',
    '../layout/data/examples.ts',
    '../layout/data/limits.ts',
    '../layout/data/source-types.ts',
    '../layout/data/sources/index.ts',
    '../layout/document.ts',
    '../layout/fields.ts',
    '../layout/findings.ts',
    '../layout/ids.ts',
    '../layout/json.ts',
    '../layout/json-schema.ts',
    '../layout/limits.ts',
    '../layout/local-text.ts',
    '../layout/ops.ts',
    '../layout/ops-catalogue.ts',
    '../layout/panel-definition.ts',
    '../layout/parse.ts',
    '../layout/report.ts',
  ],
};
// `from` not after a quote or a dot: the query keys 'from' and 'window.from' in quotes are not the keyword. Only `from`:
// `import` and `require` follow a dot in `module.require(...)`, `import.meta.require(...)` and a spread.
const IMPORTED = /(?:(?<!['".])\bfrom|\bimport|\bimport\s*\(|\brequire\s*\()\s*['"]([^'"]+)['"]/g;
/**
 * What code needs to find a Claude config directory without an import (the environment, its name, a loader that hides the
 * module it loads), and the other settings file of Claude Code.
 */
const FINDS_CLAUDE_HOME =
  /\bprocess(?:\?\.|\.)[A-Za-z_]|\bprocess\[|=\s*process\b|\bglobalThis\b|\bgetBuiltinModule\b|\b(?:import|require)\s*\(\s*[^\s'")]|\bhomedir\b|CLAUDE_CONFIG_DIR|claude[-_]?home|\.claude\b|settings\.local/i;

const isSource = (file: string): boolean => /\.[cm]?[jt]sx?$/.test(file) && !/\.test\.[cm]?[jt]sx?$/.test(file);
const sourcesBelow = (root: string): string[] =>
  readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter(isSource)
    .map((file) => join(root, file));
const fromRuntime = (file: string): string => relative(RUNTIME_DIR, file).split(sep).join('/');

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
  delete handlerEnv['CAW_HOOK_DISABLE'];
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
  cpSync(skillFolder(), skill, { recursive: true });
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

  it('names a settings file only in the hooks installer, its commands and the launch safety', () => {
    const packages = join(RUNTIME_DIR, 'packages');
    const roots = [
      ...readdirSync(packages)
        .filter((name) => name !== 'testkit')
        .map((name) => join(packages, name, 'src')),
      join(RUNTIME_DIR, 'scripts'),
      join(skillFolder(), 'scripts'),
    ];
    const naming = roots
      .flatMap(sourcesBelow)
      .filter((file) => /\bsettings(?:\.local)?\.json\b/.test(readFileSync(file, 'utf8')))
      .map(fromRuntime)
      .sort();
    expect(naming).toEqual([...CLAUDE_SETTINGS_NAMED_IN, ...CLAUDE_SETTINGS_READ_BY, ...LAYOUT_SWITCH_NAMED_IN].sort());
  });

  // the two tests below scan with IMPORTED: this holds it to what it has to see and what it must not take for an import
  it('reads an import in every form, also right after a dot, and no quoted query key', () => {
    const imported = (text: string): string[] => [...text.matchAll(IMPORTED)].map((match) => match[1] ?? '');
    for (const text of [
      "import { x } from 'node:os';",
      "export * from'node:os';",
      "import 'node:os';",
      "await import('node:os')",
      "require('node:os')",
      "module.require('node:os')",
      "import.meta.require('node:os')",
      "{ ...require('node:os') }",
      "[...require('node:os').constants]",
    ]) {
      expect(imported(text), text).toEqual(['node:os']);
    }
    for (const text of ["['from', 'to']", "fields('iso', 'window.from', 'window.to')"]) {
      expect(imported(text), text).toEqual([]);
    }
  });

  it('gives the launch safety no way to write a settings file', () => {
    for (const file of CLAUDE_SETTINGS_READ_BY) {
      const text = readFileSync(join(RUNTIME_DIR, file), 'utf8');
      const imported = [...text.matchAll(IMPORTED)].map((match) => match[1] ?? '');
      expect(
        imported.filter((from) => /\bfs\b|child_process/.test(from)),
        file,
      ).toEqual(['node:fs/promises']);
      // the two calls it takes from the file system, and the one way it opens a file
      expect(/import \{([^}]*)\} from 'node:fs\/promises';/.exec(text)?.[1]?.trim(), file).toBe('open, stat');
      expect(
        [...text.matchAll(/\bopen\(([^)]*)\)/g)].map((match) => match[1]),
        file,
      ).toEqual(["file, 'r'"]);
    }
  });

  it('gives the layout code no way to find a Claude config directory', () => {
    const folders = Object.keys(LAYOUT_CODE);
    // every file that is let name the switch is one of the files checked here
    expect(LAYOUT_SWITCH_NAMED_IN.filter((file) => !folders.some((folder) => file.startsWith(`${folder}/`)))).toEqual(
      [],
    );
    for (const [folder, allowed] of Object.entries(LAYOUT_CODE)) {
      const root = join(RUNTIME_DIR, folder);
      const sources = sourcesBelow(root);
      expect(sources.length, folder).toBeGreaterThan(5);
      // a module of the folder or of a folder below it is one of the sources, and is scanned like the others
      const own = new Set(sources.map((source) => resolve(source)));
      /** A relative import as the folder itself would write it, so the list above holds for every depth. */
      const fromFolder = (file: string, from: string): string | null => {
        if (!from.startsWith('.')) return from;
        const target = resolve(dirname(file), from);
        return own.has(target) ? null : relative(root, target).split(sep).join('/');
      };
      for (const file of sources) {
        const text = readFileSync(file, 'utf8');
        expect(FINDS_CLAUDE_HOME.exec(text)?.[0], fromRuntime(file)).toBeUndefined();
        const outside = [...text.matchAll(IMPORTED)]
          .map((match) => fromFolder(file, match[1] ?? ''))
          .filter((from) => from !== null && !allowed.includes(from));
        expect(outside, fromRuntime(file)).toEqual([]);
      }
    }
  });
});

interface LayoutRig {
  readonly ws: WorkspaceRef;
  /** `<instance>/customize`: the one folder of the layout store. */
  readonly folder: string;
  /** The Claude config directories of the environment: the configured one and the one of the home folder. */
  readonly claudeDirs: readonly string[];
  /** Every call of the store to its file system, with each path of the call. */
  readonly calls: { readonly op: keyof CustomizeFs; readonly file: string }[];
  open(): CustomizeStore;
}

/** The user instance of an environment of its own, below the temp root, and a store whose file system is recorded. */
function layoutRig(name: string, claudeSettings: string): LayoutRig {
  const root = join(task.root, name);
  const home = join(root, 'home');
  const configured = join(root, 'claude-config');
  const env = { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: configured };
  // a path taken from the environment of the process would land in these folders too
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  const claudeDirs = [configured, join(home, '.claude')];
  for (const dir of claudeDirs) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'settings.json'), claudeSettings);
  }
  const instance = userInstanceDirOf(env);
  mkdirSync(instance, { recursive: true });
  const ws = resolveWorkspace(dirname(instance), basename(instance));

  const calls: LayoutRig['calls'] = [];
  const real = createNodeCustomizeFs();
  const note = (op: keyof CustomizeFs, ...files: string[]): void => {
    calls.push(...files.map((file) => ({ op, file })));
  };
  const spy: CustomizeFs = {
    read: (file, maxBytes) => (note('read', file), real.read(file, maxBytes)),
    list: (dir) => (note('list', dir), real.list(dir)),
    dirState: (dir) => (note('dirState', dir), real.dirState(dir)),
    writeAtomic: (file, data) => (note('writeAtomic', file), real.writeAtomic(file, data)),
    keepCopy: (copy, data) => (note('keepCopy', copy), real.keepCopy(copy, data)),
    move: (from, to) => (note('move', from, to), real.move(from, to)),
    remove: (file) => (note('remove', file), real.remove(file)),
  };
  return {
    ws,
    folder: join(ws.dir, 'customize'),
    claudeDirs,
    calls,
    open: () =>
      openCustomizeStore({
        ws,
        clock: new FakeClock(FIXTURE_EPOCH_MS),
        catalogue: () => createStaticCatalogue(BOOTSTRAP_PANEL_FACTS),
        fs: spy,
        hint: false,
      }),
  };
}

/** A Claude config directory holds its settings file and nothing else, as it was. */
function expectUntouched(claudeDirs: readonly string[], claudeSettings: string): void {
  for (const dir of claudeDirs) {
    expect(readdirSync(dir), dir).toEqual(['settings.json']);
    expect(readFileSync(join(dir, 'settings.json'), 'utf8'), dir).toBe(claudeSettings);
  }
}

describe('the layout store never resolves a path in a Claude config directory (SEC-24)', () => {
  it('reads and writes only inside its own folder of the user instance', async () => {
    const claudeSettings = settingsDecoy('layout');
    const rig = layoutRig('layout-own', claudeSettings);
    for (const dir of rig.claudeDirs) {
      expect(inside(dir, rig.folder), dir).toBe(false);
      // whatever folder a caller gives, the switch is in a `customize` folder below it: never the settings file of `dir`
      expect(customizePaths({ dir }).settings).toBe(join(dir, 'customize', 'settings.json'));
    }

    const store = rig.open();
    await store.start();
    await store.updateSettings({ enabled: true });
    await store.applyOps({ baseHash: store.snapshot().hash, ops: [{ op: 'hide', panel: 'projects' }] });
    await store.undo();
    await store.reset('default');
    await store.tickNow();
    await store.stop(1000);

    expect(store.snapshot().enabled).toBe(true);
    expect(rig.calls).toContainEqual({ op: 'writeAtomic', file: join(rig.folder, 'settings.json') });
    expect(rig.calls.filter(({ file }) => file !== rig.folder && !inside(rig.folder, file))).toEqual([]);
    for (const file of Object.values({ ...customizePaths(rig.ws) })) {
      expect(file === rig.folder || inside(rig.folder, file), file).toBe(true);
    }
    expectUntouched(rig.claudeDirs, claudeSettings);
  });

  // in both tests the linked file is a switch that says `true`: a store that used it would show it
  const linkedSwitch = `${JSON.stringify({ schema: 'caw.customize/1', enabled: true })}\n`;

  it('reads and writes nothing through a store folder that is a link into a Claude config directory', async () => {
    const rig = layoutRig('layout-linked-folder', linkedSwitch);
    makeJunction(rig.folder, rig.claudeDirs[0] ?? '');

    const store = rig.open();
    await store.load();
    await expect(store.updateSettings({ enabled: true })).rejects.toMatchObject({ code: 'state_unwritable' });

    expect(store.snapshot().enabled).toBe(false);
    // the store looks at the folder and goes no further
    expect(rig.calls.filter(({ op }) => op !== 'dirState')).toEqual([]);
    expectUntouched(rig.claudeDirs, linkedSwitch);
  });

  it('neither uses nor replaces a switch file that is a link to a settings file of Claude Code', async () => {
    const rig = layoutRig('layout-linked-file', linkedSwitch);
    mkdirSync(rig.folder);
    // a hard link: it needs no privilege on any platform
    linkSync(join(rig.claudeDirs[0] ?? '', 'settings.json'), join(rig.folder, 'settings.json'));

    const store = rig.open();
    await store.load();
    await expect(store.updateSettings({ enabled: false })).rejects.toMatchObject({ code: 'state_unwritable' });

    expect(store.snapshot().enabled).toBe(false);
    expect(store.snapshot().status.code).toBe('settings_unreadable');
    expect(rig.calls.filter(({ op }) => ['writeAtomic', 'keepCopy', 'move', 'remove'].includes(op))).toEqual([]);
    expectUntouched(rig.claudeDirs, linkedSwitch);
  });
});
