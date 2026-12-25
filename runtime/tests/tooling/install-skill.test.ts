// The root installer `install.mjs` (ADR 0061 item 7, WP-89): fresh install with identical bytes and a working launcher, the
// refusals (existing install, checkout-like folders, links, files, roots, a project whose skill path is a link to the checkout),
// `--force` through a temp sibling with the backup restored on a failed copy or a failed self-check, `--dry-run`, `--uninstall`.
// Every run uses temp destinations and a temp HOME / USERPROFILE / CLAUDE_CONFIG_DIR; the real home is never used. Most runs use a
// fake checkout (a copy of `install.mjs` next to a tiny skill folder with a fake launcher) built like the owner's setup.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, parse, resolve } from 'node:path';

import { CLI_NAME } from '@mcs/shared';
import { hermeticEnv, makeJunction, skillFolder, snapshotTree, spawnTracked, waitFor } from '@mcs/testkit';
import { afterAll, describe, expect, it } from 'vitest';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const INSTALLER = join(REPO, 'install.mjs');
const NAME = basename(skillFolder());

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A fresh temp folder by its real path, with a space in its name. */
function tempRoot(label: string): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), `caw install ${label}-`)));
  temps.push(dir);
  return dir;
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const SKILL_MD = `---\nname: ${NAME}\ndescription: Synthetic test skill.\n---\n\n# Test\n`;

function launcherSource(code: number, version: string): string {
  return code === 0
    ? `process.stdout.write('${CLI_NAME} ${version}\\n');\n`
    : `process.stderr.write('ERROR: broken launcher\\n');\nprocess.exitCode = ${String(code)};\n`;
}

/** A fake checkout like the owner's: `.git`, `runtime/package.json`, `.claude-plugin/`, `install.mjs` and the skill folder. */
function fakeCheckout(root: string, opts: { launcherCode?: number; version?: string } = {}): string {
  const checkout = join(root, 'checkout');
  mkdirSync(join(checkout, '.git'), { recursive: true });
  write(join(checkout, 'runtime', 'package.json'), '{ "name": "fake", "version": "0.0.0" }\n');
  write(join(checkout, '.claude-plugin', 'plugin.json'), '{ "name": "fake" }\n');
  copyFileSync(INSTALLER, join(checkout, 'install.mjs'));
  const skill = join(checkout, 'skills', NAME);
  write(join(skill, 'SKILL.md'), SKILL_MD);
  write(join(skill, 'scripts', 'caw.mjs'), launcherSource(opts.launcherCode ?? 0, opts.version ?? '9.9.9-test'));
  write(join(skill, 'bundle', '.mcs-build.json'), `{ "runtimeVersion": "${opts.version ?? '9.9.9-test'}" }\n`);
  write(join(skill, 'reference', 'notes with space.md'), 'Synthetic test data. Not real data.\n');
  write(join(skill, 'bundle', 'web', 'a.js'), 'export const a = 1;\n');
  return checkout;
}

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(installer: string, args: readonly string[], env: Record<string, string>, cwd?: string): Run {
  const r = spawnSync(process.execPath, [installer, ...args], {
    cwd: cwd ?? dirname(installer),
    env,
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** A temp root with a fake checkout and a hermetic environment. */
function setup(label: string, opts: { launcherCode?: number; version?: string } = {}) {
  const root = tempRoot(label);
  const checkout = fakeCheckout(root, opts);
  const env = hermeticEnv(join(root, 'state'));
  const installer = join(checkout, 'install.mjs');
  const skills = join(root, 'dest skills');
  return { root, checkout, env, installer, skills, target: join(skills, NAME), source: join(checkout, 'skills', NAME) };
}

/** Relative path -> bytes (base64) of every file below `dir`. */
function filesOf(dir: string, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) Object.assign(out, filesOf(join(dir, entry.name), rel));
    else out[rel] = readFileSync(join(dir, entry.name)).toString('base64');
  }
  return out;
}

function siblingsOf(skills: string): string[] {
  return readdirSync(skills).sort();
}

describe('install.mjs: the version line of the self-check', () => {
  const printing = (line: string): string => `process.stdout.write('${line}\\n');\n`;

  it.each(['caw', 'mcs'])('accepts a launcher that prints `%s <version>`', (name) => {
    const s = setup(`line-${name}`);
    write(join(s.source, 'scripts', 'caw.mjs'), printing(`${name} 9.9.9-test`));
    const r = run(s.installer, ['--dest', s.skills], s.env);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('(caw 9.9.9-test, ');
  });

  it('refuses a launcher that prints the version under another name', () => {
    const s = setup('line-other');
    write(join(s.source, 'scripts', 'caw.mjs'), printing('other 9.9.9-test'));
    const r = run(s.installer, ['--dest', s.skills], s.env);
    expect(r.code).toBe(1);
    expect(existsSync(s.target)).toBe(false);
  });
});

describe('install.mjs: install', () => {
  it('copies the real skill folder byte for byte and the copy answers --version', () => {
    const root = tempRoot('real');
    const env = hermeticEnv(join(root, 'state'));
    const skills = join(root, 'my skills');
    const r = run(INSTALLER, ['--dest', skills], env, root);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(NAME).toBe('claude-agent-workspace');
    const target = join(skills, NAME);
    const source = join(REPO, 'skills', NAME);
    const copied = filesOf(target);
    const marker = JSON.parse(Buffer.from(copied['.caw-installed.json'] ?? '', 'base64').toString('utf8')) as {
      files: string[];
      version: string;
      installedAt: string;
    };
    delete copied['.caw-installed.json'];
    expect(copied).toEqual(filesOf(source));
    // the example corpus comes with the skill: the index and every file it lists (ADR 0130)
    const index = Buffer.from(copied['examples/index.json'] ?? '', 'base64').toString('utf8');
    const listed = (JSON.parse(index) as { file: string }[]).map((entry) => `examples/${entry.file}`);
    expect(listed.length).toBeGreaterThan(0);
    for (const file of listed) expect(Object.keys(copied), file).toContain(file);
    expect([...marker.files].sort()).toEqual(Object.keys(copied).sort());
    expect(marker.installedAt).toMatch(/Z$/);
    // the self-check runs the canonical launcher; the alias next to it answers the same
    for (const file of ['caw.mjs', 'mcs.mjs']) {
      const version = spawnSync(process.execPath, [join(target, 'scripts', file), '--version'], {
        env,
        encoding: 'utf8',
        windowsHide: true,
      });
      expect(version.status, file).toBe(0);
      expect(version.stdout.trim(), file).toBe(`${CLI_NAME} ${marker.version}`);
    }
    expect(siblingsOf(skills)).toEqual([NAME]);
    // nothing outside the destination: the temp state folders stay empty or absent
    expect(existsSync(join(root, 'state', 'claude-home'))).toBe(false);
  }, 60_000);

  it('uses CLAUDE_CONFIG_DIR, then the home folder, as the default destination', () => {
    const s = setup('default');
    const r = run(s.installer, [], s.env);
    expect(r.code).toBe(0);
    expect(existsSync(join(s.env['CLAUDE_CONFIG_DIR'] ?? '', 'skills', NAME, '.caw-installed.json'))).toBe(true);
    const env = { ...s.env };
    delete env['CLAUDE_CONFIG_DIR'];
    const r2 = run(s.installer, [], env);
    expect(r2.code).toBe(0);
    expect(existsSync(join(env['USERPROFILE'] ?? '', '.claude', 'skills', NAME, 'SKILL.md'))).toBe(true);
  });

  it('refuses a second run without --force and changes nothing', () => {
    const s = setup('twice');
    expect(run(s.installer, ['--dest', s.skills], s.env).code).toBe(0);
    const before = snapshotTree(s.skills);
    const r = run(s.installer, ['--dest', s.skills], s.env);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('--force');
    expect(snapshotTree(s.skills)).toEqual(before);
  });

  it('--force replaces the copy through a temp sibling and removes the backup', () => {
    const s = setup('force');
    expect(run(s.installer, ['--dest', s.skills], s.env).code).toBe(0);
    write(join(s.source, 'reference', 'notes with space.md'), 'Changed synthetic text.\n');
    const r = run(s.installer, ['--dest', s.skills, '--force'], s.env);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(readFileSync(join(s.target, 'reference', 'notes with space.md'), 'utf8')).toBe('Changed synthetic text.\n');
    expect(siblingsOf(s.skills)).toEqual([NAME]);
  });

  it('--force keeps the old copy when the copy fails midway', () => {
    const s = setup('midway');
    expect(run(s.installer, ['--dest', s.skills], s.env).code).toBe(0);
    const before = snapshotTree(s.skills);
    // a link inside the source stops the copy after the files sorted before it were copied
    const elsewhere = join(s.root, 'elsewhere');
    mkdirSync(elsewhere);
    makeJunction(join(s.source, 'reference', 'zz-link'), elsewhere);
    const r = run(s.installer, ['--dest', s.skills, '--force'], s.env);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('copy failed');
    expect(snapshotTree(s.skills)).toEqual(before);
  });

  it('--force renames the old copy back when the self-check of the new one fails', () => {
    const s = setup('selfcheck');
    expect(run(s.installer, ['--dest', s.skills], s.env).code).toBe(0);
    const before = snapshotTree(s.skills);
    write(join(s.source, 'scripts', 'caw.mjs'), launcherSource(1, 'x'));
    const r = run(s.installer, ['--dest', s.skills, '--force'], s.env);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('self-check');
    expect(snapshotTree(s.skills)).toEqual(before);
  });

  it('installs nothing when the self-check of a fresh copy fails', () => {
    const s = setup('fresh-fail', { launcherCode: 1 });
    const r = run(s.installer, ['--dest', s.skills], s.env);
    expect(r.code).toBe(1);
    expect(siblingsOf(s.skills)).toEqual([]);
  });

  it('runs the self-check through caw.mjs and never through the alias mcs.mjs next to it', () => {
    const s = setup('selfcheck-alias');
    write(join(s.source, 'scripts', 'mcs.mjs'), launcherSource(1, 'broken alias'));
    const r = run(s.installer, ['--dest', s.skills], s.env);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('9.9.9-test');
    expect(siblingsOf(s.skills)).toEqual([NAME]);
  });

  it('--dry-run prints the real paths and every decision and writes nothing', () => {
    const s = setup('dry');
    const r = run(s.installer, ['--dest', s.skills, '--dry-run'], s.env);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(realpathSync.native(s.source));
    expect(r.stdout).toContain(s.target);
    expect(r.stdout).toContain('decision:');
    expect(existsSync(s.skills)).toBe(false);
    expect(run(s.installer, ['--dest', s.skills], s.env).code).toBe(0);
    const before = snapshotTree(s.skills);
    const r2 = run(s.installer, ['--dest', s.skills, '--force', '--dry-run'], s.env);
    expect(r2.code).toBe(0);
    expect(r2.stdout).toContain('.bak-');
    expect(snapshotTree(s.skills)).toEqual(before);
  });
});

describe('install.mjs: refusals', () => {
  it('refuses a destination inside the source folder or the checkout, also relative', () => {
    const s = setup('inside');
    const before = snapshotTree(s.checkout);
    for (const args of [
      ['--dest', join(s.source, 'reference')],
      ['--dest', join(s.checkout, 'skills')],
      ['--dest', s.checkout],
    ]) {
      const r = run(s.installer, args, s.env);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.stderr).toMatch(/source (checkout|folder)/);
    }
    expect(run(s.installer, ['--dest', '.'], s.env, s.source).code).toBe(1);
    expect(run(s.installer, ['--dest', join('..', '..')], s.env, join(s.source, 'scripts')).code).toBe(1);
    expect(snapshotTree(s.checkout)).toEqual(before);
  });

  it('refuses a project whose skill path is a link to the checkout, even with --force or --uninstall', () => {
    const s = setup('project-link');
    const project = join(s.root, 'project');
    mkdirSync(join(project, '.claude', 'skills'), { recursive: true });
    makeJunction(join(project, '.claude', 'skills', NAME), s.checkout);
    const before = snapshotTree(s.checkout);
    for (const extra of [[], ['--force'], ['--uninstall'], ['--dry-run']]) {
      const r = run(s.installer, ['--project', project, ...extra], s.env);
      expect(r.code, extra.join(' ')).toBe(1);
      expect(r.stderr).toContain('resolves to the source checkout');
    }
    expect(snapshotTree(s.checkout)).toEqual(before);
    expect(existsSync(join(s.checkout, 'install.mjs'))).toBe(true);
  });

  it('refuses a destination that is a file or a link to another folder', () => {
    const s = setup('file-link');
    write(s.target, 'a file\n');
    for (const extra of [[], ['--force'], ['--uninstall']]) {
      const r = run(s.installer, ['--dest', s.skills, ...extra], s.env);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('not a folder');
    }
    rmSync(s.target);
    const other = join(s.root, 'other');
    write(join(other, 'keep.txt'), 'keep\n');
    write(join(other, '.caw-installed.json'), '{}\n');
    write(join(other, 'SKILL.md'), SKILL_MD);
    makeJunction(s.target, other);
    for (const extra of [['--force'], ['--uninstall']]) {
      const r = run(s.installer, ['--dest', s.skills, ...extra], s.env);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('is a link');
    }
    expect(readFileSync(join(other, 'keep.txt'), 'utf8')).toBe('keep\n');
  });

  it('refuses a source whose scripts folder holds only the legacy alias mcs.mjs and no caw.mjs', () => {
    const s = setup('no-caw');
    rmSync(join(s.source, 'scripts', 'caw.mjs'));
    write(join(s.source, 'scripts', 'mcs.mjs'), launcherSource(0, '9.9.9-test'));
    const r = run(s.installer, ['--dest', s.skills], s.env);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('no skill folder next to install.mjs');
    expect(existsSync(s.skills)).toBe(false);
  });

  it('refuses a filesystem root as the destination folder', () => {
    const s = setup('root');
    const r = run(s.installer, ['--dest', parse(s.root).root, '--dry-run'], s.env);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('filesystem root');
  });

  it('refuses --force and --uninstall on a folder without the marker', () => {
    const s = setup('no-marker');
    write(join(s.target, 'SKILL.md'), SKILL_MD);
    write(join(s.target, 'own.txt'), 'not ours\n');
    const before = snapshotTree(s.skills);
    for (const extra of [['--force'], ['--uninstall']]) {
      const r = run(s.installer, ['--dest', s.skills, ...extra], s.env);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('.caw-installed.json');
    }
    expect(snapshotTree(s.skills)).toEqual(before);
  });

  it('refuses --force and --uninstall on a marked folder that looks like a checkout', () => {
    for (const sign of ['.git', 'runtime/package.json', '.claude-plugin']) {
      const s = setup(`sign-${sign.replace(/[./]/g, '_')}`);
      write(join(s.target, 'SKILL.md'), SKILL_MD);
      write(join(s.target, '.caw-installed.json'), '{}\n');
      if (sign === 'runtime/package.json') write(join(s.target, sign), '{}\n');
      else mkdirSync(join(s.target, sign));
      for (const extra of [['--force'], ['--uninstall']]) {
        const r = run(s.installer, ['--dest', s.skills, ...extra], s.env);
        expect(r.code, `${sign} ${extra.join(' ')}`).toBe(1);
        expect(r.stderr).toContain('looks like a checkout');
      }
      expect(existsSync(join(s.target, sign))).toBe(true);
    }
  });

  it('exits 2 on a usage error', () => {
    const s = setup('usage');
    for (const args of [['--bogus'], ['--dest'], ['--dest', 'a', '--project', 'b'], ['--force', '--uninstall']]) {
      const r = run(s.installer, args, s.env);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.stderr).toContain('usage:');
    }
  });
});

describe('install.mjs: uninstall', () => {
  it('removes an install made by the script and nothing else', () => {
    const s = setup('uninstall');
    expect(run(s.installer, ['--dest', s.skills], s.env).code).toBe(0);
    write(join(s.skills, 'other-skill', 'SKILL.md'), '---\nname: other\n---\n');
    const dry = run(s.installer, ['--dest', s.skills, '--uninstall', '--dry-run'], s.env);
    expect(dry.code).toBe(0);
    expect(existsSync(s.target)).toBe(true);
    const r = run(s.installer, ['--dest', s.skills, '--uninstall'], s.env);
    expect(r.code).toBe(0);
    expect(siblingsOf(s.skills)).toEqual(['other-skill']);
    expect(run(s.installer, ['--dest', s.skills, '--uninstall'], s.env).code).toBe(1);
  });

  it('refuses a marked folder whose SKILL.md is not this skill', () => {
    const s = setup('uninstall-name');
    write(join(s.target, 'SKILL.md'), '---\nname: something-else\n---\n');
    write(join(s.target, '.caw-installed.json'), '{}\n');
    const r = run(s.installer, ['--dest', s.skills, '--uninstall'], s.env);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('SKILL.md');
    expect(existsSync(join(s.target, 'SKILL.md'))).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('removes a read-only file of an installed copy', () => {
    const s = setup('readonly');
    expect(run(s.installer, ['--dest', s.skills], s.env).code).toBe(0);
    chmodSync(join(s.target, 'SKILL.md'), 0o444);
    expect(run(s.installer, ['--dest', s.skills, '--uninstall'], s.env).code).toBe(0);
    expect(existsSync(s.target)).toBe(false);
  });
});

// ---- the folder of the skill before the rename (design 07 section 7.1, ADR 0106) ---------------------------------------

const LEGACY = 'monitoring-claude-sessions';
const SKILL_SOURCE = join(REPO, 'skills', NAME);
const COMPAT_FILES = ['legacy-hook.mjs', 'legacy-launcher.mjs'];
const SHIM_FILES = ['.caw-legacy-shim.json', 'scripts/mcs-hook.mjs', 'scripts/mcs.mjs'];
const VERSION = '9.9.9-test';

/** `config/defaults.json` of the last release before CAW (commit 12005cf), byte for byte. */
const PRE_CAW_CONFIG = [
  '{',
  '  "_comment": "Shared defaults for every monitored task. A task\'s config.json overrides single keys; dict keys (panels, ui, poll, limits) merge key by key, lists and scalars replace. Keys starting with _ are ignored.",',
  '  "schema_version": 1,',
  '  "title": "Claude sessions monitor",',
  '  "port": 8765,',
  '  "repo": ".",',
  '  "transcripts_dir": "auto",',
  '  "window_hours": 8,',
  '  "active_seconds": 120,',
  '  "pending_tool_grace_seconds": 900,',
  '  "include_unmatched": false,',
  '  "session_rules": [],',
  '  "session_ids": [],',
  '  "panels": { "machine": true, "git": true, "logs": true, "ledger": false, "chain_log": false, "attempts": false },',
  '  "live_log_globs": [],',
  '  "chain_log": null,',
  '  "ledger": null,',
  '  "stop_file": null,',
  '  "attempts": null,',
  '  "watched_processes": ["claude.exe", "java.exe", "node.exe", "python.exe", "docker.exe", "com.docker.backend.exe", "vmmemWSL", "chrome.exe", "Code.exe"],',
  '  "docker": true,',
  '  "ui": { "theme": "auto", "density": "comfortable", "newest_first": true, "show_tools": true, "show_thinking": false, "show_prompts": false },',
  '  "poll": { "events_ms": 1500, "sessions_ms": 6000, "machine_ms": 2000, "logs_ms": 3000, "overview_ms": 5000, "attempts_ms": 6000, "stale_after_ms": 15000 },',
  '  "limits": { "event_window_mb": 8, "max_events": 20000, "text_chars": 6000, "usage_scan_budget_ms": 1500, "usage_max_mb": 512 }',
  '}',
  '',
].join('\n');
/** `runtime/defaults.json` of the same release. */
const PRE_CAW_RUNTIME = '{\n  "schema_version": 1\n}\n';

/** `setup` plus what the forwarding folder needs: the real launcher, the real compat files and a fake hook handler. */
function legacySetup(label: string) {
  const s = setup(label);
  copyFileSync(join(SKILL_SOURCE, 'scripts', 'caw.mjs'), join(s.source, 'scripts', 'caw.mjs'));
  mkdirSync(join(s.source, 'compat'));
  for (const file of COMPAT_FILES) copyFileSync(join(SKILL_SOURCE, 'compat', file), join(s.source, 'compat', file));
  // the launcher looks for the CLI of the bundle before it answers `--version`
  write(join(s.source, 'bundle', 'mcs-cli.mjs'), 'export async function main() {\n  return 0;\n}\n');
  write(
    join(s.source, 'bundle', 'mcs-hook.mjs'),
    `export const HANDLER_VERSION = '${VERSION}';\nexport async function runHook() {}\n`,
  );
  return { ...s, legacy: join(s.skills, LEGACY) };
}

/** An install of the old skill as the installer of the release before CAW left it (synthetic files, real defaults). */
function legacyInstall(dir: string, opts: { config?: string; runtime?: string } = {}): void {
  write(join(dir, 'SKILL.md'), `---\nname: ${LEGACY}\ndescription: Synthetic old skill.\n---\n`);
  write(join(dir, '.mcs-installed.json'), `{ "skill": "${LEGACY}" }\n`);
  write(join(dir, 'scripts', 'mcs.mjs'), 'process.stdout.write("mcs 4.0.0\\n");\n');
  write(join(dir, 'scripts', 'mcs-hook.mjs'), 'process.exit(0);\n');
  write(join(dir, 'config', 'defaults.json'), opts.config ?? PRE_CAW_CONFIG);
  write(join(dir, 'runtime', 'defaults.json'), opts.runtime ?? PRE_CAW_RUNTIME);
}

/** Runs a script of the forwarding folder with `--version`. */
function versionOf(dir: string, script: string, env: Record<string, string>): Run {
  const r = spawnSync(process.execPath, [join(dir, 'scripts', script), '--version'], {
    env,
    input: '',
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** The folder is the forwarding folder: two scripts equal to the compat files, the marker and nothing else. */
function expectShim(legacy: string, source: string, version = VERSION): void {
  expect(Object.keys(filesOf(legacy)).sort()).toEqual(SHIM_FILES);
  for (const [script, compat] of [
    ['mcs.mjs', 'legacy-launcher.mjs'],
    ['mcs-hook.mjs', 'legacy-hook.mjs'],
  ] as const) {
    expect(readFileSync(join(legacy, 'scripts', script), 'utf8'), script).toBe(
      readFileSync(join(source, 'compat', compat), 'utf8'),
    );
  }
  const marker = JSON.parse(readFileSync(join(legacy, '.caw-legacy-shim.json'), 'utf8')) as Record<string, unknown>;
  expect(marker).toEqual({ shim: true, forwardsTo: NAME, version, installedAt: expect.stringMatching(/Z$/) as string });
}

/** The one backup folder of the old skill that is left in `skills`. */
function legacyBackupOf(skills: string): string {
  const found = readdirSync(skills).filter((name) => name.startsWith(`${LEGACY}.bak-`));
  expect(found).toHaveLength(1);
  return join(skills, found[0] ?? '');
}

describe('install.mjs: the folder of the skill before the rename', () => {
  it('leaves nothing at the old path of a fresh machine', () => {
    const s = legacySetup('legacy-absent');
    const r = run(s.installer, ['--dest', s.skills], s.env);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).not.toContain('legacy:');
    expect(siblingsOf(s.skills)).toEqual([NAME]);
  });

  it('replaces an install it made by a forwarding folder without SKILL.md and removes the backup', () => {
    const s = legacySetup('legacy-ours');
    legacyInstall(s.legacy);
    const r = run(s.installer, ['--dest', s.skills], s.env);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('forwarding folder');
    expectShim(s.legacy, s.source);
    expect(siblingsOf(s.skills)).toEqual([NAME, LEGACY]);
    expect(versionOf(s.legacy, 'mcs.mjs', s.env)).toEqual({ code: 0, stdout: `caw ${VERSION}\n`, stderr: '' });
    expect(versionOf(s.legacy, 'mcs-hook.mjs', s.env)).toEqual({ code: 0, stdout: `${VERSION}\n`, stderr: '' });
  });

  it('does the same with an explicit --legacy shim and in the skills folder of --project', () => {
    const s = legacySetup('legacy-project');
    const project = join(s.root, 'project');
    const skills = join(project, '.claude', 'skills');
    legacyInstall(join(skills, LEGACY));
    const r = run(s.installer, ['--project', project, '--legacy', 'shim'], s.env);
    expect(r.code, r.stderr).toBe(0);
    expectShim(join(skills, LEGACY), s.source);
    expect(siblingsOf(skills)).toEqual([NAME, LEGACY]);
  });

  it('--legacy remove deletes the old install', () => {
    const s = legacySetup('legacy-remove');
    legacyInstall(s.legacy);
    const r = run(s.installer, ['--dest', s.skills, '--legacy', 'remove'], s.env);
    expect(r.code, r.stderr).toBe(0);
    expect(siblingsOf(s.skills)).toEqual([NAME]);
  });

  it('--legacy keep leaves the old install and warns that two skills will load', () => {
    const s = legacySetup('legacy-keep');
    legacyInstall(s.legacy);
    const before = snapshotTree(s.legacy);
    const r = run(s.installer, ['--dest', s.skills, '--legacy', 'keep'], s.env);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('two skills will load');
    expect(snapshotTree(s.legacy)).toEqual(before);
  });

  it('exits 2 on a --legacy value it does not know and writes nothing', () => {
    const s = legacySetup('legacy-usage');
    for (const args of [['--legacy'], ['--legacy', 'delete'], ['--legacy', '--force']]) {
      const r = run(s.installer, ['--dest', s.skills, ...args], s.env);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.stderr).toContain('--legacy needs shim, remove or keep');
    }
    expect(existsSync(s.skills)).toBe(false);
  });

  it.each([
    [
      'a folder without the old marker',
      (dir: string) => {
        legacyInstall(dir);
        rmSync(join(dir, '.mcs-installed.json'));
      },
    ],
    [
      'a marked folder whose SKILL.md names another skill',
      (dir: string) => {
        legacyInstall(dir);
        write(join(dir, 'SKILL.md'), '---\nname: something-else\n---\n');
      },
    ],
    [
      'a marked folder that looks like a checkout',
      (dir: string) => {
        legacyInstall(dir);
        mkdirSync(join(dir, '.git'));
      },
    ],
    [
      'a forwarding folder to which somebody added a SKILL.md',
      (dir: string) => {
        write(join(dir, '.caw-legacy-shim.json'), '{}\n');
        write(join(dir, 'SKILL.md'), '---\nname: own\n---\n');
      },
    ],
    [
      'a file',
      (dir: string) => {
        write(dir, 'a file\n');
      },
    ],
  ])('leaves %s alone, with a warning, in every mode', (_label, make) => {
    const s = legacySetup('legacy-foreign');
    make(s.legacy);
    const snapshot = (): string =>
      lstatSync(s.legacy).isFile() ? readFileSync(s.legacy, 'utf8') : snapshotTree(s.legacy);
    const before = snapshot();
    for (const args of [[], ['--force', '--legacy', 'remove'], ['--force', '--legacy', 'keep'], ['--uninstall']]) {
      const r = run(s.installer, ['--dest', s.skills, ...args], s.env);
      expect(r.code, `${args.join(' ')}: ${r.stderr}`).toBe(0);
      if (!args.includes('--uninstall')) expect(r.stdout).toContain('was not installed by this script');
      expect(snapshot()).toEqual(before);
    }
  });

  it('leaves a link at the old path and what it points to alone', () => {
    const s = legacySetup('legacy-link');
    const other = join(s.root, 'other');
    legacyInstall(other);
    mkdirSync(s.skills, { recursive: true });
    makeJunction(s.legacy, other);
    const before = snapshotTree(other);
    const r = run(s.installer, ['--dest', s.skills, '--legacy', 'remove'], s.env);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('was not installed by this script');
    expect(lstatSync(s.legacy).isSymbolicLink()).toBe(true);
    expect(snapshotTree(other)).toEqual(before);
  });

  it.each([
    ['the launcher of the forwarding folder', 'legacy-launcher.mjs', 'process.exitCode = 1;\n'],
    ['the hook of the forwarding folder', 'legacy-hook.mjs', 'process.exit(0);\n'],
  ])('restores the old folder when %s fails its self-check, and --force retries', (_label, file, broken) => {
    const s = legacySetup('legacy-selfcheck');
    legacyInstall(s.legacy);
    const before = snapshotTree(s.legacy);
    write(join(s.source, 'compat', file), broken);
    const r = run(s.installer, ['--dest', s.skills], s.env);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('the new copy is installed');
    expect(r.stderr).toContain('is back');
    expect(snapshotTree(s.legacy)).toEqual(before);
    expect(siblingsOf(s.skills)).toEqual([NAME, LEGACY]);
    copyFileSync(join(SKILL_SOURCE, 'compat', file), join(s.source, 'compat', file));
    const retry = run(s.installer, ['--dest', s.skills, '--force'], s.env);
    expect(retry.code, retry.stderr).toBe(0);
    expectShim(s.legacy, s.source);
    expect(siblingsOf(s.skills)).toEqual([NAME, LEGACY]);
  });

  it('refreshes the forwarding folder on a second run and leaves nothing else behind', () => {
    const s = legacySetup('legacy-twice');
    legacyInstall(s.legacy);
    expect(run(s.installer, ['--dest', s.skills], s.env).code).toBe(0);
    write(
      join(s.source, 'compat', 'legacy-launcher.mjs'),
      `// changed\n${readFileSync(join(SKILL_SOURCE, 'compat', 'legacy-launcher.mjs'), 'utf8')}`,
    );
    for (let i = 0; i < 2; i += 1) {
      const r = run(s.installer, ['--dest', s.skills, '--force'], s.env);
      expect(r.code, r.stderr).toBe(0);
      expectShim(s.legacy, s.source);
      expect(siblingsOf(s.skills)).toEqual([NAME, LEGACY]);
    }
    const keep = snapshotTree(s.legacy);
    expect(run(s.installer, ['--dest', s.skills, '--force', '--legacy', 'keep'], s.env).code).toBe(0);
    expect(snapshotTree(s.legacy)).toEqual(keep);
    expect(run(s.installer, ['--dest', s.skills, '--force', '--legacy', 'remove'], s.env).code).toBe(0);
    expect(siblingsOf(s.skills)).toEqual([NAME]);
  });

  it('--uninstall removes the forwarding folder too, also when it is all that is left; --legacy keep keeps it', () => {
    const s = legacySetup('legacy-uninstall');
    legacyInstall(s.legacy);
    expect(run(s.installer, ['--dest', s.skills], s.env).code).toBe(0);
    const kept = run(s.installer, ['--dest', s.skills, '--uninstall', '--legacy', 'keep'], s.env);
    expect(kept.code, kept.stderr).toBe(0);
    expect(siblingsOf(s.skills)).toEqual([LEGACY]);
    const alone = run(s.installer, ['--dest', s.skills, '--uninstall'], s.env);
    expect(alone.code, alone.stderr).toBe(0);
    expect(siblingsOf(s.skills)).toEqual([]);
    legacyInstall(s.legacy);
    expect(run(s.installer, ['--dest', s.skills], s.env).code).toBe(0);
    const both = run(s.installer, ['--dest', s.skills, '--uninstall'], s.env);
    expect(both.code, both.stderr).toBe(0);
    expect(siblingsOf(s.skills)).toEqual([]);
    expect(run(s.installer, ['--dest', s.skills, '--uninstall'], s.env).code).toBe(1);
  });

  it('--uninstall leaves an old install that was never migrated', () => {
    const s = legacySetup('legacy-uninstall-ours');
    legacyInstall(s.legacy);
    expect(run(s.installer, ['--dest', s.skills, '--legacy', 'keep'], s.env).code).toBe(0);
    const before = snapshotTree(s.legacy);
    expect(run(s.installer, ['--dest', s.skills, '--uninstall'], s.env).code).toBe(0);
    expect(siblingsOf(s.skills)).toEqual([LEGACY]);
    expect(snapshotTree(s.legacy)).toEqual(before);
  });

  it('--dry-run prints what it would do with the old folder and writes nothing', () => {
    const s = legacySetup('legacy-dry');
    legacyInstall(s.legacy);
    const before = snapshotTree(s.skills);
    for (const [mode, says] of [
      ['shim', 'by a forwarding folder without SKILL.md'],
      ['remove', 'decision:    delete'],
      ['keep', 'two skills will load'],
    ] as const) {
      const r = run(s.installer, ['--dest', s.skills, '--legacy', mode, '--dry-run'], s.env);
      expect(r.code, r.stderr).toBe(0);
      expect(r.stdout, mode).toContain('legacy:');
      expect(r.stdout, mode).toContain(says);
      expect(snapshotTree(s.skills)).toEqual(before);
    }
    expect(run(s.installer, ['--dest', s.skills], s.env).code).toBe(0);
    const installed = snapshotTree(s.skills);
    for (const extra of [['--force'], ['--uninstall']]) {
      const r = run(s.installer, ['--dest', s.skills, ...extra, '--dry-run'], s.env);
      expect(r.code, r.stderr).toBe(0);
      expect(r.stdout).toContain(s.legacy);
      expect(snapshotTree(s.skills)).toEqual(installed);
    }
  });

  it.each([
    ['config/defaults.json', { config: PRE_CAW_CONFIG.replace('"window_hours": 8', '"window_hours": 9') }],
    ['runtime/defaults.json', { runtime: '{ "schema_version": 1, "title": "own" }\n' }],
  ])('keeps the backup of an old install, without its SKILL.md, when %s was edited', (file, opts) => {
    const s = legacySetup('legacy-edited');
    legacyInstall(s.legacy, opts);
    const edited = readFileSync(join(s.legacy, ...file.split('/')), 'utf8');
    const r = run(s.installer, ['--dest', s.skills], s.env);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain(`because ${file} was edited`);
    expectShim(s.legacy, s.source);
    const backup = legacyBackupOf(s.skills);
    expect(existsSync(join(backup, 'SKILL.md'))).toBe(false);
    expect(readFileSync(join(backup, ...file.split('/')), 'utf8')).toBe(edited);
    // a later run sweeps leftovers, never this one
    const again = run(s.installer, ['--dest', s.skills, '--force'], s.env);
    expect(again.code, again.stderr).toBe(0);
    expect(readFileSync(join(backup, ...file.split('/')), 'utf8')).toBe(edited);
  });

  it('keeps the edited defaults with --legacy remove as well', () => {
    const s = legacySetup('legacy-edited-remove');
    legacyInstall(s.legacy, { config: '{ "port": 8800 }\n' });
    const r = run(s.installer, ['--dest', s.skills, '--legacy', 'remove'], s.env);
    expect(r.code, r.stderr).toBe(0);
    expect(existsSync(s.legacy)).toBe(false);
    expect(readFileSync(join(legacyBackupOf(s.skills), 'config', 'defaults.json'), 'utf8')).toBe('{ "port": 8800 }\n');
  });

  it('sweeps the backups an earlier run could not remove, and no folder that is not its own', () => {
    const s = legacySetup('legacy-sweep');
    expect(run(s.installer, ['--dest', s.skills], s.env).code).toBe(0);
    const own = join(s.skills, `${NAME}.bak-20260101T000000Z`);
    write(join(own, '.caw-installed.json'), '{}\n');
    write(join(own, 'SKILL.md'), SKILL_MD);
    const oldOwn = join(s.skills, `${LEGACY}.bak-20260101T000000Z-123`);
    legacyInstall(oldOwn);
    const unmarked = join(s.skills, `${NAME}.bak-20260102T000000Z`);
    write(join(unmarked, 'keep.txt'), 'keep\n');
    const named = join(s.skills, `${NAME}.bak-mine`);
    write(join(named, '.caw-installed.json'), '{}\n');

    const dry = run(s.installer, ['--dest', s.skills, '--force', '--dry-run'], s.env);
    expect(dry.code, dry.stderr).toBe(0);
    expect(dry.stdout).toContain(own);
    expect(existsSync(own)).toBe(true);

    const r = run(s.installer, ['--dest', s.skills, '--force'], s.env);
    expect(r.code, r.stderr).toBe(0);
    expect(siblingsOf(s.skills)).toEqual([NAME, basename(unmarked), basename(named)].sort());
  });

  it('migrates an old install with the real skill folder of this checkout', () => {
    const root = tempRoot('legacy-real');
    const env = hermeticEnv(join(root, 'state'));
    const skills = join(root, 'my skills');
    const legacy = join(skills, LEGACY);
    legacyInstall(legacy);
    const r = run(INSTALLER, ['--dest', skills], env, root);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    const marker = JSON.parse(readFileSync(join(skills, NAME, '.caw-installed.json'), 'utf8')) as { version: string };
    expectShim(legacy, SKILL_SOURCE, marker.version);
    expect(versionOf(legacy, 'mcs.mjs', env)).toEqual({ code: 0, stdout: `caw ${marker.version}\n`, stderr: '' });
    const hook = versionOf(legacy, 'mcs-hook.mjs', env);
    expect(hook.code, hook.stderr).toBe(0);
    expect(hook.stdout).toMatch(/^\d+\.\d+\.\d+/);
    expect(siblingsOf(skills)).toEqual([NAME, LEGACY]);
  }, 60_000);

  // a running app maps the terminal addon of its own skill folder: Windows lets that folder be renamed but not deleted
  it.runIf(process.platform === 'win32' && process.arch === 'x64')(
    'warns and exits 0 when a running app holds the native files of a backup; a later run sweeps it',
    async () => {
      const s = legacySetup('legacy-held');
      const rel = ['bundle', 'native', 'win32-x64', 'prebuilds', 'win32-x64', 'conpty.node'];
      mkdirSync(dirname(join(s.source, ...rel)), { recursive: true });
      copyFileSync(join(SKILL_SOURCE, ...rel), join(s.source, ...rel));
      expect(run(s.installer, ['--dest', s.skills], s.env).code).toBe(0);
      legacyInstall(s.legacy);
      mkdirSync(dirname(join(s.legacy, ...rel)), { recursive: true });
      copyFileSync(join(SKILL_SOURCE, ...rel), join(s.legacy, ...rel));

      const ready = join(s.root, 'ready');
      const holder = spawnTracked(process.execPath, [
        '-e',
        `const fs = require('node:fs'); for (const file of process.argv.slice(1, 3)) process.dlopen({ exports: {} }, file); fs.writeFileSync(process.argv[3], 'ok'); setInterval(() => {}, 60000);`,
        join(s.target, ...rel),
        join(s.legacy, ...rel),
        ready,
      ]);
      try {
        await waitFor(() => existsSync(ready), { timeoutMs: 30_000 });
        write(join(s.source, 'reference', 'notes with space.md'), 'Changed synthetic text.\n');
        const r = run(s.installer, ['--dest', s.skills, '--force'], s.env);
        expect(r.stderr).toBe('');
        expect(r.code).toBe(0);
        expect(r.stdout.match(/a running app holds files/g)).toHaveLength(2);
        expect(r.stdout).toContain('run caw stop');
        expect(readFileSync(join(s.target, 'reference', 'notes with space.md'), 'utf8')).toBe(
          'Changed synthetic text.\n',
        );
        expectShim(s.legacy, s.source);
        const backups = readdirSync(s.skills).filter((name) => name.includes('.bak-'));
        expect(backups).toHaveLength(2);
        for (const name of backups) {
          expect(r.stdout).toContain(join(s.skills, name));
          expect(existsSync(join(s.skills, name, 'SKILL.md')), name).toBe(false);
        }
      } finally {
        holder.kill();
        await holder.exited;
      }
      const later = run(s.installer, ['--dest', s.skills, '--force'], s.env);
      expect(later.code, later.stderr).toBe(0);
      expect(siblingsOf(s.skills)).toEqual([NAME, LEGACY]);
    },
    120_000,
  );
});

describe('install.mjs: static', () => {
  it('imports only node:* modules', () => {
    const text = readFileSync(INSTALLER, 'utf8');
    const specifiers = [...text.matchAll(/^\s*import\s[\s\S]*?from\s+'([^']+)'/gm)].map((m) => m[1]);
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((s) => !s?.startsWith('node:'))).toEqual([]);
    expect(text).not.toMatch(/\bimport\(/);
    expect(text).not.toMatch(/\brequire\(/);
  });
});
