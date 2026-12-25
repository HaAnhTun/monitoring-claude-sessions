// Fake `claude` for the plugin flow tests: records each call (argument list, working folder and the variables that matter) as one
// JSON line in FAKE_CLAUDE_LOG and imitates the `plugin` commands inside CLAUDE_CONFIG_DIR: `marketplace add` remembers the
// folder, `install` copies the plugin folder of that marketplace into the cache, `list` and `uninstall` read that state.
// FAKE_CLAUDE_PLAN (JSON) changes the answers:
// { noPlugin: true, exit: { "<command>": code }, keepListed: true, details: "text", plant: [{ in, path, bytes }] }
// where `in` is "cache" (the installed folder), "home", "config" or "root" (the parent of the config folder).
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const args = process.argv.slice(2);
const plan = JSON.parse(process.env.FAKE_CLAUDE_PLAN ?? '{}');
const NAMES = [
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'CLAUDE_CONFIG_DIR',
  'MCS_HOME',
  'MCS_HOOK_DISABLE',
  'DISABLE_AUTOUPDATER',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'PATH',
];
const env = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ args, cwd: process.cwd(), env })}\n`);

const config = process.env.CLAUDE_CONFIG_DIR;
const stateFile = join(config, 'plugins', 'fake-state.json');
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
const save = () => {
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state));
};
const done = (text, command) => {
  process.stdout.write(`${text}\n`);
  process.exit(plan.exit?.[command] ?? 0);
};

if (args[0] === '--version') done('2.1.358 (Claude Code)', 'version');
if (args[0] !== 'plugin') process.exit(9);
const command = args[1] === 'marketplace' ? `marketplace ${args[2]}` : args[1];

if (command === '--help') {
  done(
    plan.noPlugin === true
      ? 'Usage: claude [options] [command] [prompt]'
      : 'Usage: claude plugin\n\nCommands:\n  install\n  marketplace\n  uninstall\n  validate',
    'help',
  );
}
if (command === 'validate') done('Validation passed', 'validate');
if (command === 'marketplace add') {
  state.marketplace = args[3];
  save();
  done('{"outcome":"ok"}', command);
}
if (command === 'install') {
  if (plan.exit?.install !== undefined) done('{"outcome":"error","message":"install refused by the plan"}', 'install');
  const catalog = JSON.parse(readFileSync(join(state.marketplace, '.claude-plugin', 'marketplace.json'), 'utf8'));
  const [entry] = catalog.plugins;
  const target = join(config, 'plugins', 'cache', catalog.name, entry.name, entry.version);
  cpSync(join(state.marketplace, entry.source), target, { recursive: true });
  state.installed = { id: `${entry.name}@${catalog.name}`, version: entry.version, installPath: target };
  state.skill = basename(entry.source);
  save();
  const roots = { cache: target, home: process.env.HOME, config, root: dirname(config) };
  for (const planted of plan.plant ?? []) {
    const file = join(roots[planted.in], planted.path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.alloc(planted.bytes ?? 1, 'x'));
  }
  done('{"outcome":"ok"}', 'install');
}
if (command === 'list') {
  const builtin = { id: 'fake-builtin@builtin', version: 'unknown', scope: 'user' };
  done(JSON.stringify(state.installed === undefined ? [builtin] : [state.installed, builtin]), 'list');
}
if (command === 'details') {
  done(plan.details ?? `Component inventory\n  Skills (1)  ${state.skill}\n  Agents (0)`, 'details');
}
if (command === 'uninstall') {
  if (plan.keepListed !== true) delete state.installed;
  save();
  done('{"outcome":"ok"}', 'uninstall');
}
process.exit(9);
