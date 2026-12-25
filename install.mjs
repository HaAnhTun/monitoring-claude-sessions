// Install path (b) of ADR 0061 item 7: copies the self-contained skill folder `skills/claude-agent-workspace/` of this
// checkout to `<CLAUDE_CONFIG_DIR or ~/.claude>/skills/claude-agent-workspace/` (or `<project>/.claude/skills/...`, or
// `<dest>/claude-agent-workspace/`), for people who clone the repository instead of installing the plugin. Plain ESM,
// `node:*` imports only: it needs nothing but Node.
//
//   node install.mjs [--project <dir>] [--dest <skills dir>] [--force] [--dry-run] [--uninstall]
//                    [--legacy shim|remove|keep]
//
// Exit codes: 0 done, 1 refused or failed, 2 usage. Safety rules: a destination is compared with the source by real paths
// (links resolved) and refused when it equals, contains or lies inside the source folder or the checkout, when it is a link or a
// file, or when its folder is a filesystem root; `--force` and `--uninstall` only touch a folder that holds the install marker
// `.caw-installed.json`, a `SKILL.md` named claude-agent-workspace, and no `.git`, `runtime/package.json` or
// `.claude-plugin`. A new copy is built in a temp sibling and renamed into place; with `--force` the old copy is renamed to
// `<dest>.bak-<UTC stamp>` first and removed only after the launcher self-check (`scripts/caw.mjs --version`) of the new copy
// passed (on a failure the new copy is removed and the old one renamed back). The marker is written as the last step.
//
// The folder of the skill before the rename, `<skills>/monitoring-claude-sessions` (ADR 0106), is looked at after the new
// copy is in place. Only an install made by this script (marker `.mcs-installed.json`) or a forwarding folder of it (marker
// `.caw-legacy-shim.json`) is ever changed. By default it becomes a forwarding folder built from `compat/`, with no
// `SKILL.md`, so that old hook entries, MCP registrations and scripts keep working. A backup that cannot be removed because
// a running app holds its native files is a warning; a later run removes it. No settings file is ever read or written.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SKILL_NAME = 'claude-agent-workspace';
export const MARKER = '.caw-installed.json';
/** The canonical launcher of the skill (CAW-04); the self-check runs it. `scripts/mcs.mjs` is only its alias. */
export const LAUNCHER_FILE = 'caw.mjs';
export const LEGACY_SKILL_NAME = 'monitoring-claude-sessions';
export const LEGACY_MARKER = '.mcs-installed.json';
export const SHIM_MARKER = '.caw-legacy-shim.json';
const LEGACY_MODES = ['shim', 'remove', 'keep'];
/** The files of the forwarding folder: the file of `compat/` and its name in `scripts/` of the old skill folder. */
const SHIM_FILES = [
  ['legacy-launcher.mjs', 'mcs.mjs'],
  ['legacy-hook.mjs', 'mcs-hook.mjs'],
];
/** sha256 of the two defaults files of the last release before the rename program (commit 12005cf): an edit keeps a backup. */
const PRE_CAW_DEFAULTS = [
  ['config/defaults.json', 'b6ccc94690390694546ff8a649f203926bb2e995ae0e56708b264ecb67897d84'],
  ['runtime/defaults.json', 'cba2e027925c2a8c9b0ccbe58ab575a62b3651db29d639598ca1aeedd639ad8a'],
];
/** The names this script gives a backup: `<skill folder>.bak-<UTC stamp>`, with the process id when that name was taken. */
const BACKUP_NAME = /^(.+)\.bak-\d{8}T\d{6}Z(?:-\d+)?$/;
/** Error codes of a removal that fails because a running process maps or holds a file of the folder (Windows). */
const HELD_CODES = ['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'];
const CHECKOUT_SIGNS = ['.git', join('runtime', 'package.json'), '.claude-plugin'];

const USAGE = [
  'usage: node install.mjs [--project <dir>] [--dest <skills dir>] [--force] [--dry-run] [--uninstall]',
  '                        [--legacy shim|remove|keep]',
  `  default destination: <CLAUDE_CONFIG_DIR or ~/.claude>/skills/${SKILL_NAME}`,
  `  --project <dir>   install into <dir>/.claude/skills/${SKILL_NAME}`,
  `  --dest <dir>      install into <dir>/${SKILL_NAME}`,
  '  --force           replace an existing install (made by this script)',
  '  --dry-run         print the paths and every decision, write nothing',
  '  --uninstall       remove an install made by this script, and its forwarding folder',
  `  --legacy <mode>   an old ${LEGACY_SKILL_NAME} folder that this script made: shim (default) replaces it`,
  '                    by a forwarding folder, remove deletes it, keep leaves it',
].join('\n');

class Refusal extends Error {}

/** Parses the arguments: `{ options }` or `{ usage: message }`. */
export function parseArgs(argv) {
  const options = { project: undefined, dest: undefined, force: false, dryRun: false, uninstall: false, help: false };
  options.legacy = 'shim';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--force') options.force = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--uninstall') options.uninstall = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--legacy') {
      const value = argv[i + 1];
      if (!LEGACY_MODES.includes(value)) return { usage: '--legacy needs shim, remove or keep' };
      options.legacy = value;
      i += 1;
    } else if (arg === '--project' || arg === '--dest') {
      const value = argv[i + 1];
      if (value === undefined || value === '' || value.startsWith('--')) return { usage: `${arg} needs a folder` };
      options[arg.slice(2)] = value;
      i += 1;
    } else return { usage: `unknown argument: ${arg}` };
  }
  if (options.project !== undefined && options.dest !== undefined)
    return { usage: '--project and --dest exclude each other' };
  if (options.force && options.uninstall) return { usage: '--force and --uninstall exclude each other' };
  return { options };
}

/** The skills folder the options name (not resolved for links). */
export function skillsDirOf(options, env) {
  if (options.dest !== undefined) return resolve(options.dest);
  if (options.project !== undefined) return resolve(options.project, '.claude', 'skills');
  const config = env.CLAUDE_CONFIG_DIR;
  return config !== undefined && config !== '' ? resolve(config, 'skills') : join(homedir(), '.claude', 'skills');
}

/** The real path of `path`; for a missing path, the real path of its nearest existing ancestor plus the rest. */
export function realOf(path) {
  const rest = [];
  let current = resolve(path);
  for (;;) {
    try {
      return join(realpathSync.native(current), ...rest);
    } catch {
      const parent = dirname(current);
      if (parent === current) return join(current, ...rest);
      rest.unshift(current.slice(parent.length).replace(/^[\\/]+/, ''));
      current = parent;
    }
  }
}

function norm(path) {
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

/** True when `child` equals `parent` or lies inside it (both real, absolute paths). */
export function isInside(child, parent) {
  const rel = relative(norm(parent), norm(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function isRoot(path) {
  return parse(path).root === path || norm(resolve(path)) === norm(parse(resolve(path)).root);
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** True when the folder holds a `SKILL.md` whose front matter says `name:` with `name`. */
function hasSkillManifest(dir, name = SKILL_NAME) {
  try {
    const text = readFileSync(join(dir, 'SKILL.md'), 'utf8');
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    return front !== null && new RegExp(`^name:\\s*${name}\\s*$`, 'm').test(front[1]);
  } catch {
    return false;
  }
}

/** The version of the source skill folder from its bundle stamp, or null. */
function sourceVersion(source) {
  try {
    const stamp = JSON.parse(readFileSync(join(source, 'bundle', '.mcs-build.json'), 'utf8'));
    return typeof stamp.runtimeVersion === 'string' ? stamp.runtimeVersion : null;
  } catch {
    return null;
  }
}

/** `20261019T101112Z` from a date. */
export function utcStamp(date) {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
}

/**
 * Copies `from` into the new folder `to`, file by file in sorted order, and returns the relative file paths (forward
 * slashes). A link or a special file in the source stops the copy: the skill folder must be self-contained.
 */
function copyTree(from, to, prefix, files) {
  mkdirSync(to);
  const entries = readdirSync(from, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const entry of entries) {
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    const stat = lstatSync(src);
    if (stat.isSymbolicLink()) throw new Error(`the source holds a link: ${rel}`);
    if (stat.isDirectory()) copyTree(src, dst, rel, files);
    else if (stat.isFile()) {
      copyFileSync(src, dst);
      files.push(rel);
    } else throw new Error(`the source holds a special file: ${rel}`);
  }
  return files;
}

/** Runs the launcher of an installed copy with `--version`: `{ ok, version, detail }`. */
function selfCheck(dir) {
  const launcher = join(dir, 'scripts', LAUNCHER_FILE);
  const run = spawnSync(process.execPath, [launcher, '--version'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
  });
  const out = typeof run.stdout === 'string' ? run.stdout.trim() : '';
  // `caw` since the rename; `mcs` is what the launcher of a release before it prints.
  const m = /^(?:caw|mcs) (\S+)$/m.exec(out);
  if (run.status === 0 && m !== null) return { ok: true, version: m[1], detail: out };
  const err = typeof run.stderr === 'string' ? run.stderr.trim() : '';
  return { ok: false, version: null, detail: `exit ${String(run.status)}${err === '' ? '' : `: ${err}`}` };
}

function removeTree(path) {
  rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** The checks shared by every mode; returns the facts the plan needs or throws a Refusal. */
function inspect(options, env, scriptDir, say) {
  const checkout = realOf(scriptDir);
  const sourcePath = join(checkout, 'skills', SKILL_NAME);
  if (!existsSync(join(sourcePath, 'scripts', LAUNCHER_FILE)) || !hasSkillManifest(sourcePath)) {
    throw new Refusal(`no skill folder next to install.mjs (expected ${sourcePath})`);
  }
  const source = realOf(sourcePath);
  const skillsDir = skillsDirOf(options, env);
  const target = join(skillsDir, SKILL_NAME);
  const realSkillsDir = realOf(skillsDir);
  const realTarget = realOf(target);
  say(`source:      ${source} (version ${String(sourceVersion(source))})`);
  say(`destination: ${target}`);
  say(`real path:   ${realTarget}`);
  if (isRoot(realSkillsDir) || isRoot(realTarget)) {
    throw new Refusal(`the destination folder ${realSkillsDir} is a filesystem root`);
  }
  if (isInside(realTarget, checkout) || isInside(checkout, realTarget)) {
    throw new Refusal(
      options.project !== undefined && norm(realTarget) === norm(checkout)
        ? `${target} resolves to the source checkout ${checkout}: this project already uses the checkout itself`
        : `the destination ${realTarget} equals, contains or lies inside the source checkout ${checkout}`,
    );
  }
  if (isInside(realTarget, source) || isInside(source, realTarget)) {
    throw new Refusal(`the destination ${realTarget} equals, contains or lies inside the source folder ${source}`);
  }
  const stat = lstatOrNull(target);
  if (stat !== null && stat.isSymbolicLink()) throw new Refusal(`the destination ${target} is a link`);
  if (stat !== null && !stat.isDirectory()) throw new Refusal(`the destination ${target} is not a folder`);
  say(`decision:    paths are separate from the source checkout`);
  return { checkout, source, skillsDir, target, exists: stat !== null };
}

/** Refuses a folder that this script may not replace or remove. */
function checkReplaceable(target, say) {
  for (const sign of CHECKOUT_SIGNS) {
    if (existsSync(join(target, sign))) throw new Refusal(`${target} holds ${sign}: it looks like a checkout`);
  }
  if (!existsSync(join(target, MARKER)))
    throw new Refusal(`${target} has no ${MARKER}: it was not installed by this script`);
  if (!hasSkillManifest(target)) throw new Refusal(`${target} holds no SKILL.md named ${SKILL_NAME}`);
  say(`decision:    ${target} is an install made by this script`);
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** A free name for the backup of `path`. */
function backupPathOf(path, stamp) {
  const backup = `${path}.bak-${stamp}`;
  return existsSync(backup) ? `${backup}-${String(process.pid)}` : backup;
}

/**
 * Removes a folder that was replaced. Its `SKILL.md` goes first, so that Claude Code never loads it as a second skill, and its
 * `marker` goes last, so that a partly removed folder is still recognised and a later run removes the rest. A removal that
 * fails is a warning: the new copy is already in place.
 */
function discardBackup(path, marker, say) {
  try {
    rmSync(join(path, 'SKILL.md'), { force: true });
    for (const name of readdirSync(path)) if (name !== marker) removeTree(join(path, name));
    removeTree(path);
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : messageOf(error);
    say(
      HELD_CODES.includes(code)
        ? `warning:     the old copy stays at ${path} because a running app holds files (${code}); run caw stop, then delete it`
        : `warning:     the old copy stays at ${path}: it could not be removed (${code}); delete it yourself`,
    );
  }
}

/** The defaults files of an old install that differ from the release before the rename (a missing file holds no edit). */
function editedDefaults(dir) {
  return PRE_CAW_DEFAULTS.filter(([rel, hash]) => {
    const file = join(dir, rel);
    if (!existsSync(file)) return false;
    try {
      return createHash('sha256').update(readFileSync(file)).digest('hex') !== hash;
    } catch {
      return true;
    }
  }).map(([rel]) => rel);
}

/** `discardBackup` for the backup of an old install: one with edited defaults is kept, without its `SKILL.md`. */
function discardLegacyBackup(path, say) {
  const edited = editedDefaults(path);
  if (edited.length === 0) {
    discardBackup(path, LEGACY_MARKER, say);
    return;
  }
  rmSync(join(path, 'SKILL.md'), { force: true });
  say(`legacy:      kept ${path} because ${edited.join(' and ')} was edited`);
}

/**
 * What lies at the path of the old skill folder: `absent`, `ours` (an install made by this script), `shim` (a forwarding
 * folder of this script) or `foreign` (anything else, which is never changed).
 */
function legacyState(path, checkout) {
  const stat = lstatOrNull(path);
  if (stat === null) return 'absent';
  if (stat.isSymbolicLink() || !stat.isDirectory()) return 'foreign';
  const real = realOf(path);
  if (isInside(real, checkout) || isInside(checkout, real)) return 'foreign';
  if (CHECKOUT_SIGNS.some((sign) => existsSync(join(path, sign)))) return 'foreign';
  if (existsSync(join(path, LEGACY_MARKER)) && hasSkillManifest(path, LEGACY_SKILL_NAME)) return 'ours';
  const scripts = lstatOrNull(join(path, 'scripts'));
  const linked = scripts !== null && scripts.isSymbolicLink();
  if (existsSync(join(path, SHIM_MARKER)) && !existsSync(join(path, 'SKILL.md')) && !linked) return 'shim';
  return 'foreign';
}

/** Builds the forwarding folder in the new folder `dir` from `compat/` of the installed skill. It has no `SKILL.md`. */
function writeShim(dir, compatDir, version) {
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  for (const [from, to] of SHIM_FILES) copyFileSync(join(compatDir, from), join(dir, 'scripts', to));
  const marker = { shim: true, forwardsTo: SKILL_NAME, version, installedAt: new Date().toISOString() };
  writeFileSync(join(dir, SHIM_MARKER), JSON.stringify(marker, null, 2) + '\n');
}

/** Runs both forwarding scripts with `--version`; returns what failed, or null. */
function checkShim(dir) {
  for (const [, script] of SHIM_FILES) {
    const run = spawnSync(process.execPath, [join(dir, 'scripts', script), '--version'], {
      cwd: dir,
      input: '',
      encoding: 'utf8',
      timeout: 60_000,
      windowsHide: true,
    });
    const out = typeof run.stdout === 'string' ? run.stdout.trim() : '';
    // the launcher prints `caw <version>`; the hook stays silent and exits 0 on any failure, so it must print something
    const expected = script === 'mcs.mjs' ? /^caw \S+$/m : /^\S+$/;
    if (run.status !== 0 || !expected.test(out)) return `${script}: exit ${String(run.status)}`;
  }
  return null;
}

/** Puts a new forwarding folder at `legacy`; on any failure the old folder is back. */
function replaceByShim(facts, state, version, say) {
  const { skillsDir, target } = facts;
  const legacy = join(skillsDir, LEGACY_SKILL_NAME);
  const stamp = utcStamp(new Date());
  const staging = join(skillsDir, `.${LEGACY_SKILL_NAME}.shim-tmp-${stamp}-${String(process.pid)}`);
  const backup = backupPathOf(legacy, stamp);
  let moved = false;
  try {
    writeShim(staging, join(target, 'compat'), version);
    renameSync(legacy, backup);
    moved = true;
    renameSync(staging, legacy);
    const failed = checkShim(legacy);
    if (failed !== null) throw new Error(`self-check of the forwarding folder failed (${failed})`);
  } catch (error) {
    if (moved) {
      removeTree(legacy);
      renameSync(backup, legacy);
    }
    removeTree(staging);
    throw new Error(
      `the new copy is installed, but ${legacy} could not be replaced: ${messageOf(error)}; the old folder is ` +
        `${moved ? 'back' : 'unchanged (run caw stop if an app is running from it)'}; run again with --force to retry`,
      { cause: error },
    );
  }
  if (state === 'ours') discardLegacyBackup(backup, say);
  else discardBackup(backup, SHIM_MARKER, say);
  say(`legacy:      ${legacy} now forwards to ${target}`);
}

/** Deletes the old skill folder; it is renamed first, so that a held file leaves no half-removed folder at the old path. */
function removeLegacy(facts, state, say) {
  const legacy = join(facts.skillsDir, LEGACY_SKILL_NAME);
  const backup = backupPathOf(legacy, utcStamp(new Date()));
  try {
    renameSync(legacy, backup);
  } catch (error) {
    throw new Error(
      `the new copy is installed, but ${legacy} could not be removed: ${messageOf(error)}; run caw stop, then run ` +
        'again with --force',
      { cause: error },
    );
  }
  if (state === 'ours') discardLegacyBackup(backup, say);
  else discardBackup(backup, SHIM_MARKER, say);
  say(`legacy:      removed ${legacy}`);
}

/** Looks at the old skill folder and does what `--legacy` says (design 07 section 7.1); prints only with `--dry-run`. */
function migrateLegacy(facts, options, version, say) {
  const legacy = join(facts.skillsDir, LEGACY_SKILL_NAME);
  const state = legacyState(legacy, facts.checkout);
  if (state === 'absent') return;
  if (state === 'foreign') {
    say(
      `legacy:      ${legacy} was not installed by this script; two skills (${SKILL_NAME} and ${LEGACY_SKILL_NAME}) ` +
        'may load, remove it yourself',
    );
    return;
  }
  say(`legacy:      ${legacy} is ${state === 'ours' ? 'an install of an older version' : 'a forwarding folder'}`);
  if (options.legacy === 'keep') {
    say(
      state === 'ours'
        ? `warning:     ${legacy} stays as it is: two skills will load`
        : `decision:    ${legacy} stays as it is`,
    );
    return;
  }
  const remove = options.legacy === 'remove';
  say(
    remove ? `decision:    delete ${legacy}` : `decision:    replace ${legacy} by a forwarding folder without SKILL.md`,
  );
  if (options.dryRun) return;
  if (remove) removeLegacy(facts, state, say);
  else replaceByShim(facts, state, version, say);
}

/** The backups an earlier run could not remove: folders with a backup name of this script and its marker. */
function listLeftovers(skillsDir, legacyMode) {
  let names;
  try {
    names = readdirSync(skillsDir).sort();
  } catch {
    return [];
  }
  const leftovers = [];
  for (const name of names) {
    const skill = BACKUP_NAME.exec(name)?.[1];
    if (skill !== SKILL_NAME && skill !== LEGACY_SKILL_NAME) continue;
    const path = join(skillsDir, name);
    if (lstatOrNull(path)?.isDirectory() !== true) continue;
    if (CHECKOUT_SIGNS.some((sign) => existsSync(join(path, sign)))) continue;
    const has = (marker) => existsSync(join(path, marker));
    if (skill === SKILL_NAME) {
      if (has(MARKER)) leftovers.push({ path, marker: MARKER });
    } else if (legacyMode !== 'keep') {
      if (has(LEGACY_MARKER)) leftovers.push({ path, marker: LEGACY_MARKER });
      else if (has(SHIM_MARKER)) leftovers.push({ path, marker: SHIM_MARKER });
    }
  }
  return leftovers;
}

function sweepLeftovers(leftovers, options, say) {
  for (const { path, marker } of leftovers) {
    // a backup of an old install with edited defaults was kept on purpose
    if (marker === LEGACY_MARKER && editedDefaults(path).length > 0) continue;
    say(`decision:    remove the backup an earlier run left: ${path}`);
    if (!options.dryRun) discardBackup(path, marker, say);
  }
}

function uninstall(facts, options, say) {
  const legacy = join(facts.skillsDir, LEGACY_SKILL_NAME);
  const shim = options.legacy !== 'keep' && legacyState(legacy, facts.checkout) === 'shim';
  if (!facts.exists && !shim) throw new Refusal(`nothing to uninstall: ${facts.target} does not exist`);
  if (facts.exists) checkReplaceable(facts.target, say);
  const paths = [...(facts.exists ? [facts.target] : []), ...(shim ? [legacy] : [])];
  for (const path of paths) {
    if (options.dryRun) say(`dry run:     would remove ${path}`);
    else {
      removeTree(path);
      say(`removed:     ${path}`);
    }
  }
}

function install(facts, options, say) {
  const { source, skillsDir, target } = facts;
  if (facts.exists) {
    if (!options.force) throw new Refusal(`${target} already exists; use --force to replace it`);
    checkReplaceable(target, say);
  }
  const stamp = utcStamp(new Date());
  const staging = join(skillsDir, `.${SKILL_NAME}.tmp-${stamp}-${String(process.pid)}`);
  const backup = backupPathOf(target, stamp);
  const leftovers = listLeftovers(skillsDir, options.legacy);
  say(`decision:    copy ${source} to the temp sibling ${staging}`);
  if (facts.exists) say(`decision:    rename the old copy to ${backup}, remove it after the self-check`);
  say(`decision:    rename the temp sibling to ${target}, run its launcher --version, write ${MARKER}`);
  if (options.dryRun) {
    migrateLegacy(facts, options, null, say);
    sweepLeftovers(leftovers, options, say);
    say('dry run:     nothing written');
    return;
  }
  mkdirSync(skillsDir, { recursive: true });
  let files;
  try {
    files = copyTree(source, staging, '', []);
  } catch (error) {
    removeTree(staging);
    throw new Error(`copy failed, nothing changed: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  if (facts.exists) renameSync(target, backup);
  try {
    renameSync(staging, target);
  } catch (error) {
    removeTree(staging);
    if (facts.exists) renameSync(backup, target);
    throw error;
  }
  const check = selfCheck(target);
  if (!check.ok) {
    removeTree(target);
    if (facts.exists) renameSync(backup, target);
    throw new Error(
      `self-check of the new copy failed (${check.detail}); ${facts.exists ? 'the old copy is back' : 'nothing installed'}`,
    );
  }
  const marker = {
    skill: SKILL_NAME,
    version: check.version,
    sourceVersion: sourceVersion(source),
    installedAt: new Date().toISOString(),
    files,
  };
  writeFileSync(join(target, MARKER), JSON.stringify(marker, null, 2) + '\n');
  if (facts.exists) discardBackup(backup, MARKER, say);
  say(`installed:   ${target} (caw ${String(check.version)}, ${String(files.length)} files)`);
  migrateLegacy(facts, options, check.version, say);
  sweepLeftovers(leftovers, options, say);
}

/** Runs the installer and returns the exit code. `io` carries `out` and `err` line writers. */
export function main(argv, env, scriptDir, io) {
  const parsed = parseArgs(argv);
  if (parsed.usage !== undefined) {
    io.err(`ERROR: ${parsed.usage}`);
    io.err(USAGE);
    return 2;
  }
  const options = parsed.options;
  if (options.help) {
    io.out(USAGE);
    return 0;
  }
  try {
    const facts = inspect(options, env, scriptDir, io.out);
    if (options.uninstall) uninstall(facts, options, io.out);
    else install(facts, options, io.out);
    return 0;
  } catch (error) {
    io.err(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

function isEntry() {
  try {
    const entry = process.argv[1];
    return (
      entry !== undefined &&
      pathToFileURL(realpathSync(entry)).href === pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href
    );
  } catch {
    return false;
  }
}

if (isEntry()) {
  process.exitCode = main(process.argv.slice(2), process.env, dirname(fileURLToPath(import.meta.url)), {
    out: (line) => process.stdout.write(line + '\n'),
    err: (line) => process.stderr.write(line + '\n'),
  });
}
