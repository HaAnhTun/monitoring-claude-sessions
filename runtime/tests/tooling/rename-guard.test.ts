// The rename guard (ADR 0105, design 07 section 12.3): the names before Claude Agent Workspace stay only where an old and a new
// version meet or where history is told. Every other place is a row of `ALLOWED`, and a row that no longer matches the file
// fails too. Every old name is built at run time, so this file never matches itself.
import { describe, expect, it } from 'vitest';

import { isBundle, readText, trackedFiles } from './tracked-files.ts';

const j = (...parts: string[]): string => parts.join('');

const SKILL = j('monitoring-', 'claude-sessions');
const PLUGIN = j('session-', 'monitor');
const PRODUCT = j('Session ', 'monitor');
const TITLE = j('Claude session ', 'monitor');
const ALIAS_FILE = j('scripts/', 'mcs.mjs');
const LAUNCHER_VARIABLE = j('$', 'MCS');
const TOKENS = [SKILL, PLUGIN, PRODUCT, TITLE, ALIAS_FILE, LAUNCHER_VARIABLE];

/** Historic records, kept as written (the Python-free guard skips them too). */
const SKIPPED = ['docs/design/', 'docs/decisions/'];

/** The file name of the migration guide, which every document that links it must spell. */
const GUIDE_NAME = j('migrating-from-', PLUGIN);
/** The host of every schema `$id`: an identifier that is never fetched (ADR 0105, frozen). */
const SCHEMA_HOST = j('https://', SKILL, '.local/');

export interface Allowed {
  readonly file: string;
  readonly token: string;
  /** The number of occurrences the file holds. */
  readonly max: number;
  readonly reason: string;
}

export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

/** The launcher variable is matched as a whole name: a variable that only starts with it has a name of its own. */
function patternOf(token: string): RegExp {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(token === LAUNCHER_VARIABLE ? `${escaped}(?![A-Za-z0-9_])` : escaped, 'g');
}

function withoutFrozen(path: string, text: string): string {
  const rest = path.startsWith('schemas/') ? text.replaceAll(SCHEMA_HOST, '') : text;
  return rest.replaceAll(GUIDE_NAME, '');
}

const keyOf = (file: string, token: string): string => `${file} [${token}]`;

/** Every old name outside the list and every row of the list that does not say what the files hold. */
export function violations(files: readonly SourceFile[], allowed: readonly Allowed[]): string[] {
  const found = new Map<string, number>();
  for (const { path, text } of files) {
    const rest = withoutFrozen(path, text);
    for (const token of TOKENS) {
      const count = rest.match(patternOf(token))?.length ?? 0;
      if (count > 0) found.set(keyOf(path, token), count);
    }
  }
  const problems: string[] = [];
  const listed = new Set<string>();
  for (const { file, token, max, reason } of allowed) {
    const key = keyOf(file, token);
    if (listed.has(key)) problems.push(`${key}: listed twice`);
    listed.add(key);
    if (reason.trim() === '') problems.push(`${key}: no reason`);
    const count = found.get(key) ?? 0;
    if (count > max) problems.push(`${key}: ${String(count)} occurrences, ${String(max)} allowed`);
    if (count < max) problems.push(`${key}: stale entry, the file holds ${String(count)} of ${String(max)}`);
  }
  for (const [key, count] of found) {
    if (!listed.has(key)) problems.push(`${key}: ${String(count)} occurrences of an old name`);
  }
  return problems.sort();
}

const row = (file: string, token: string, max: number, reason: string): Allowed => ({ file, token, max, reason });

const GUIDE = `docs/${GUIDE_NAME}.md`;
const HISTORY = 'the changelog names what the rename changed and what earlier releases shipped';
const MIGRATION = 'the migration guide tells which old names to look for';
const UPGRADE = 'the upgrade section of the README names the product a reader comes from';
const ADDRESS = 'the repository address in the install commands, as in plugin.json';
const ALIAS = 'documents the alias launcher that stays through 5.x (ADR 0105)';
const TROUBLE = 'a troubleshooting row names what an old install shows';
const DOC_COMMANDS = 'the document command check still reads the launcher variable and alias of older documents';
const INSTALLER = 'the installer finds the folder of an older release by its name (ADR 0106)';
const COMPAT = 'the forwarding folder is installed at the old path (ADR 0106)';

export const ALLOWED: readonly Allowed[] = [
  row(
    '.claude-plugin/marketplace.json',
    PLUGIN,
    2,
    'the deprecated entry that keeps an installed old plugin loading (ADR 0105)',
  ),
  row(
    '.claude-plugin/plugin.json',
    SKILL,
    1,
    'the repository address; it changes when the owner renames the repository',
  ),
  row('LICENSE.txt', SKILL, 1, 'the copyright holder line is the legal call of the owner (design 07, amendment A4)'),
  row(
    'skills/claude-agent-workspace/LICENSE.txt',
    SKILL,
    1,
    'the byte copy of the root licence in the skill folder, the same copyright holder line (CAW-180)',
  ),
  row('CHANGELOG.md', PRODUCT, 1, HISTORY),
  row('CHANGELOG.md', SKILL, 2, HISTORY),
  row('CHANGELOG.md', PLUGIN, 5, HISTORY),
  row('CHANGELOG.md', ALIAS_FILE, 3, HISTORY),
  row(GUIDE, PRODUCT, 2, MIGRATION),
  row(GUIDE, SKILL, 3, MIGRATION),
  row(GUIDE, PLUGIN, 5, MIGRATION),
  row(GUIDE, ALIAS_FILE, 4, MIGRATION),
  row('README.md', PRODUCT, 1, UPGRADE),
  row('README.md', PLUGIN, 2, UPGRADE),
  row('README.md', SKILL, 2, ADDRESS),
  row('README.vi.md', PRODUCT, 2, UPGRADE),
  row('README.vi.md', PLUGIN, 2, UPGRADE),
  row('README.vi.md', SKILL, 2, ADDRESS),
  row('CLAUDE.md', ALIAS_FILE, 1, ALIAS),
  row('docs/architecture.md', ALIAS_FILE, 1, ALIAS),
  row('docs/development.md', ALIAS_FILE, 1, ALIAS),
  row('skills/claude-agent-workspace/scripts/caw.mjs', ALIAS_FILE, 1, ALIAS),
  row(`skills/claude-agent-workspace/${ALIAS_FILE}`, ALIAS_FILE, 1, ALIAS),
  row('runtime/scripts/plugin-flow.mjs', ALIAS_FILE, 1, 'an installed plugin must hold the alias launcher too'),
  row('docs/adr-index.md', ALIAS_FILE, 1, 'the title of a historic decision record, generated from it'),
  row('docs/install.md', SKILL, 3, ADDRESS),
  row('docs/troubleshooting.md', SKILL, 1, TROUBLE),
  row('docs/troubleshooting.md', PLUGIN, 2, TROUBLE),
  row('skills/claude-agent-workspace/reference/troubleshooting.md', SKILL, 1, TROUBLE),
  row('skills/claude-agent-workspace/reference/troubleshooting.md', PLUGIN, 2, TROUBLE),
  row('install.mjs', SKILL, 2, INSTALLER),
  row('install.mjs', ALIAS_FILE, 1, INSTALLER),
  row('runtime/tests/tooling/install-skill.test.ts', SKILL, 1, INSTALLER),
  row('runtime/tests/tooling/install-skill.test.ts', ALIAS_FILE, 1, INSTALLER),
  row('runtime/tests/tooling/launcher.test.ts', SKILL, 1, COMPAT),
  row('skills/claude-agent-workspace/compat/legacy-hook.mjs', SKILL, 1, COMPAT),
  row('skills/claude-agent-workspace/compat/legacy-launcher.mjs', SKILL, 1, COMPAT),
  row('skills/claude-agent-workspace/compat/legacy-launcher.mjs', ALIAS_FILE, 1, COMPAT),
  row('runtime/tests/tooling/plugin-layout.test.ts', SKILL, 1, 'checks that the migration guide names the old names'),
  row('runtime/tests/tooling/plugin-layout.test.ts', PLUGIN, 2, 'checks the deprecated entry and the migration guide'),
  row('runtime/tests/tooling/plugin-layout.test.ts', LAUNCHER_VARIABLE, 2, 'checks that SKILL.md no longer teaches it'),
  row('runtime/scripts/gen-schemas.mjs', SKILL, 1, 'the host of every schema id, frozen (ADR 0105)'),
  row('runtime/scripts/doc-commands.mjs', LAUNCHER_VARIABLE, 3, DOC_COMMANDS),
  row('runtime/tests/tooling/doc-commands.test.ts', LAUNCHER_VARIABLE, 13, DOC_COMMANDS),
  row('runtime/tests/tooling/doc-commands.test.ts', ALIAS_FILE, 5, DOC_COMMANDS),
  row(
    'runtime/packages/engine/test/fixtures/legacy-workspace/README.md',
    ALIAS_FILE,
    1,
    'a workspace written by an older release',
  ),
];

const scanned = (): SourceFile[] =>
  trackedFiles()
    .filter((path) => !isBundle(path) && !SKIPPED.some((folder) => path.startsWith(folder)))
    .flatMap((path) => {
      const text = readText(path);
      return text === null ? [] : [{ path, text }];
    });

describe('the rename guard (ADR 0105)', () => {
  it('finds no old name outside the allow-list and no stale entry in it', () => {
    expect(violations(scanned(), ALLOWED)).toEqual([]);
  });

  it('flags every old name in a new file', () => {
    for (const token of TOKENS) {
      expect(violations([{ path: 'runtime/probe.ts', text: `see ${token} here\n` }], [])).toContain(
        `runtime/probe.ts [${token}]: 1 occurrences of an old name`,
      );
    }
  });

  it('flags one occurrence too many and a stale entry, a missing file included', () => {
    const allowed = [row('a.md', SKILL, 1, 'kept'), row('gone.md', PLUGIN, 1, 'kept')];
    expect(violations([{ path: 'a.md', text: `${SKILL} ${SKILL}` }], allowed)).toEqual([
      `a.md [${SKILL}]: 2 occurrences, 1 allowed`,
      `gone.md [${PLUGIN}]: stale entry, the file holds 0 of 1`,
    ]);
    expect(violations([{ path: 'a.md', text: SKILL }], [row('a.md', SKILL, 2, 'kept')])).toEqual([
      `a.md [${SKILL}]: stale entry, the file holds 1 of 2`,
    ]);
  });

  it('refuses a row without a reason and a row listed twice', () => {
    const files = [{ path: 'a.md', text: SKILL }];
    expect(violations(files, [row('a.md', SKILL, 1, ' ')])).toEqual([`a.md [${SKILL}]: no reason`]);
    expect(violations(files, [row('a.md', SKILL, 1, 'x'), row('a.md', SKILL, 1, 'x')])).toEqual([
      `a.md [${SKILL}]: listed twice`,
    ]);
  });

  it('leaves the schema id host and the name of the migration guide alone, and only those', () => {
    const id = `"$id": "${SCHEMA_HOST}schemas/state.v1.schema.json"`;
    expect(violations([{ path: 'schemas/state.v1.schema.json', text: id }], [])).toEqual([]);
    expect(violations([{ path: 'runtime/probe.ts', text: id }], [])).toHaveLength(1);
    expect(violations([{ path: 'x.md', text: `[guide](docs/${GUIDE_NAME}.md)` }], [])).toEqual([]);
    expect(violations([{ path: 'x.md', text: `[guide](#upgrading-from-${PLUGIN})` }], [])).toHaveLength(1);
  });

  it('reads the launcher variable as a whole name', () => {
    expect(violations([{ path: 'x.ts', text: `${LAUNCHER_VARIABLE}_HOME/logs` }], [])).toEqual([]);
    expect(violations([{ path: 'x.ts', text: `\`${LAUNCHER_VARIABLE} status\`` }], [])).toHaveLength(1);
  });
});
