// `scripts/gen-docs.mjs` (ADR 0075 decision 4): the tables that come from code are generated between marker pairs and `--check`
// compares byte for byte. Everything runs from the TypeScript sources (`@mcs/source`), so no build is needed: the CLI is
// `packages/cli/src/main.ts`, run by the generator with the conditions it was started with.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';

import * as engine from '@mcs/engine';
import * as shared from '@mcs/shared';
import { skillFolder } from '@mcs/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as generatorModule from '../../scripts/gen-docs.mjs';

interface OptionDescription {
  name: string;
  type: 'string' | 'boolean';
  description: string;
}

interface CommandDescription {
  command: string;
  usage: string;
  summary: string;
  aliases: string[];
  options: OptionDescription[];
}

interface Catalogue {
  commands: CommandDescription[];
  globals: OptionDescription[];
}

interface Generated {
  files: Map<string, { content: string; blocks: string[] }>;
  problems: string[];
  pending: string[];
}

interface Generator {
  BLOCK_IDS: string[];
  markerOpen(id: string): string;
  MARKER_CLOSE: string;
  loadCatalogue(cliEntry: string): Promise<Catalogue>;
  generate(options: {
    root: string;
    cliEntry?: string;
    only?: string;
    catalogue?: Catalogue;
    shared?: object;
    engine?: object;
  }): Promise<Generated>;
  assertWritable(path: string): void;
  parseAdr(file: string, text: string): { number: string; title: string; status: string; relations: string };
}

const generator = generatorModule as unknown as Generator;

const RUNTIME = join(import.meta.dirname, '..', '..');
const REPO = join(RUNTIME, '..');
const SCRIPT = join(RUNTIME, 'scripts', 'gen-docs.mjs');
const CLI = join(RUNTIME, 'packages', 'cli', 'src', 'main.ts');
const SKILL = `skills/${basename(skillFolder())}`;
const COMMANDS_FILE = `${SKILL}/reference/commands.md`;

/** Spawning the CLI once per command from the sources takes a while on a shared machine. */
const SLOW = 180_000;

let catalogue: Catalogue;
beforeAll(async () => {
  catalogue = await generator.loadCatalogue(CLI);
}, SLOW);

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(1)) rmSync(dir, { recursive: true, force: true });
});
afterAll(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});
// index 0 is kept until the end (nothing is put there by a test)
roots.push(mkdtempSync(join(tmpdir(), 'mcs-gen-docs-')));

const pair = (id: string) => `${generator.markerOpen(id)}\n${generator.MARKER_CLOSE}\n`;

/** A throw-away repository root with the inputs of the generator and a configuration document that holds its two pairs. */
function makeRoot(configuration = `# Configuration\n\n${pair('config-keys')}\n${pair('env-vars')}`): string {
  const root = mkdtempSync(join(tmpdir(), 'mcs-gen-docs-'));
  roots.push(root);
  cpSync(join(REPO, 'docs', 'decisions'), join(root, 'docs', 'decisions'), { recursive: true });
  cpSync(join(REPO, SKILL, 'config'), join(root, SKILL, 'config'), { recursive: true });
  writeFileSync(join(root, 'docs', 'configuration.md'), configuration);
  return root;
}

const read = (root: string, path: string) => readFileSync(join(root, ...path.split('/')), 'utf8');

function write(root: string, path: string, content: string): void {
  const target = join(root, ...path.split('/'));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

/** Every file below `root` with its content. */
function snapshot(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.set(relative(root, full).split(sep).join('/'), readFileSync(full, 'utf8'));
    }
  };
  walk(root);
  return out;
}

function run(args: readonly string[]) {
  const result = spawnSync(process.execPath, ['--conditions=@mcs/source', SCRIPT, '--cli', CLI, ...args], {
    cwd: RUNTIME,
    encoding: 'utf8',
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

async function content(root: string, block: string): Promise<string> {
  const result = await generator.generate({ root, only: block, catalogue, shared, engine });
  // the coverage rule has its own test: a root whose key table is not filled yet would fail it for the other block
  expect(result.problems.filter((problem) => !problem.endsWith('is not documented'))).toEqual([]);
  const files = [...result.files.values()];
  expect(files).toHaveLength(1);
  return files[0]!.content;
}

/** The first cell of every table row, without the padding and the backticks. */
const firstCells = (markdown: string): string[] =>
  markdown
    .split('\n')
    .filter((line) => line.startsWith('| ') && !line.startsWith('| -'))
    .map((line) => line.split(/(?<!\\)\|/)[1]!.trim());

/** The cells of the row whose first cell starts with `` `key` ``. */
function rowOf(markdown: string, key: string): string[] {
  const rows = markdown.split('\n').filter((line) => line.startsWith(`| \`${key}\` `));
  expect(rows, key).toHaveLength(1);
  return rows[0]!
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((cell) => cell.trim());
}

describe('the CLI reference blocks', () => {
  it(
    'lists every command of the registry, and every option of configure with its text',
    async () => {
      const help = spawnSync(process.execPath, ['--conditions=@mcs/source', CLI, 'help', '--json'], {
        encoding: 'utf8',
      });
      const registry = (JSON.parse(help.stdout) as { data: { commands: { name: string }[] } }).data.commands;
      expect(registry.length).toBeGreaterThan(30);

      const root = makeRoot();
      const commands = await content(root, 'agent-commands');
      for (const { name } of registry) expect(commands, name).toContain(`\n## \`${name}\`\n`);

      const configure = catalogue.commands.find((c) => c.command === 'configure')!;
      const section = commands.slice(commands.indexOf('\n## `configure`\n'));
      const own = section.slice(0, section.indexOf('\n## ', 5));
      for (const option of configure.options.filter((o) => !catalogue.globals.some((g) => g.name === o.name))) {
        expect(own, option.name).toContain(`\`--${option.name}\``);
        expect(own, option.name).toContain(option.description.replaceAll('|', '\\|'));
      }
    },
    SLOW,
  );

  it('fills the command and option tables of a document that holds the pairs', async () => {
    const root = makeRoot();
    write(root, 'docs/cli.md', `# CLI\n\n${pair('cli-commands')}\n${pair('cli-options')}`);
    const commands = await content(root, 'cli-commands');
    for (const c of catalogue.commands) expect(commands).toContain(`\`${c.command}\``);
    const options = await content(root, 'cli-options');
    expect(options).toContain('`--settings-file`');
    expect(options).toContain('use this settings file instead of a scope');
  });

  it('is pending, not a problem, while a hand-written target document does not exist', async () => {
    const result = await generator.generate({ root: makeRoot(), only: 'cli-commands', catalogue, shared, engine });
    expect(result.problems).toEqual([]);
    expect(result.files.size).toBe(0);
    expect(result.pending).toEqual([expect.stringMatching(/cli-commands.*docs\/cli\.md/)]);
  });
});

describe('gen-docs.mjs as a command', () => {
  it(
    'generates, then --check passes; a hand edit inside a block fails with the block id; two runs are byte-identical',
    () => {
      const root = makeRoot();
      const first = run(['--root', root]);
      expect(first.out).toContain('pending');
      expect(first.status).toBe(0);
      const after = snapshot(root);
      expect(after.has('docs/adr-index.md')).toBe(true);
      expect(after.has(COMMANDS_FILE)).toBe(true);
      expect(run(['--root', root, '--check']).status).toBe(0);

      expect(run(['--root', root]).status).toBe(0);
      expect(snapshot(root)).toEqual(after);

      write(root, 'docs/configuration.md', read(root, 'docs/configuration.md').replace('`server.portScan`', '`x`'));
      const edited = run(['--root', root, '--check']);
      expect(edited.status).toBe(1);
      expect(edited.out).toContain('config-keys');
      expect(edited.out).not.toContain('env-vars');

      // the repeats below need no command catalogue, so each asks for one block only
      expect(run(['--root', root, '--only', 'config-keys']).status).toBe(0);
      unlinkSync(join(root, 'docs', 'adr-index.md'));
      const missing = run(['--root', root, '--only', 'adr-index', '--check']);
      expect(missing.status).toBe(1);
      expect(missing.out).toContain('adr-index');
      expect(existsSync(join(root, 'docs', 'adr-index.md'))).toBe(false);
    },
    SLOW,
  );

  it(
    'detects a changed ADR status',
    () => {
      const root = makeRoot();
      expect(run(['--root', root, '--only', 'adr-index']).status).toBe(0);
      const adr = 'docs/decisions/0001-instance-workspace-files.md';
      write(root, adr, read(root, adr).replace('Status: Proposed', 'Status: Accepted'));
      const check = run(['--root', root, '--only', 'adr-index', '--check']);
      expect(check.status).toBe(1);
      expect(check.out).toContain('adr-index');
    },
    SLOW,
  );

  it(
    'writes nothing but the two wholly generated files and the marker blocks',
    () => {
      const root = makeRoot();
      write(root, 'README.md', 'untouched\n');
      write(root, 'docs/other.md', pair('config-keys'));
      const before = snapshot(root);
      expect(run(['--root', root]).status).toBe(0);
      const after = snapshot(root);
      const changed = [...after.keys()].filter((path) => before.get(path) !== after.get(path)).sort();
      expect(changed).toEqual(['docs/adr-index.md', 'docs/configuration.md', COMMANDS_FILE]);
      // the hand-written text around the pairs stays
      expect(after.get('docs/configuration.md')!.startsWith('# Configuration\n\n')).toBe(true);
    },
    SLOW,
  );

  it('refuses unknown arguments and unknown block ids with exit code 2', () => {
    expect(run(['--nope']).status).toBe(2);
    expect(run(['--only', 'nope']).status).toBe(2);
  });

  it(
    'finds the committed documents of this repository current',
    () => {
      const check = run(['--check']);
      expect(check.out).not.toMatch(/gen-docs: (changed|missing|problem)/);
      expect(check.status).toBe(0);
    },
    SLOW,
  );
});

describe('the path guard', () => {
  it('lets the generator write below docs/ and the reference folder of the skill only', () => {
    for (const path of ['docs/adr-index.md', 'docs/configuration.md', COMMANDS_FILE]) {
      expect(() => {
        generator.assertWritable(path);
      }, path).not.toThrow();
    }
    for (const path of [
      'README.md',
      `${SKILL}/SKILL.md`,
      `${SKILL}/bundle/x.md`,
      '../docs/x.md',
      'docs/../README.md',
      'docs\\..\\README.md',
      '/docs/x.md',
      'C:/docs/x.md',
      'docsx/a.md',
    ]) {
      expect(() => {
        generator.assertWritable(path);
      }, path).toThrow(/refus/);
    }
  });
});

describe('marker pairs', () => {
  it('reports a missing pair with the document and the block id, and leaves the document alone', async () => {
    const root = makeRoot(`# Configuration\n\n${pair('env-vars')}`);
    const result = await generator.generate({ root, only: 'config-keys', catalogue, shared, engine });
    expect(result.problems).toEqual(
      expect.arrayContaining([expect.stringMatching(/docs\/configuration\.md.*config-keys/)]),
    );
    expect(result.files.size).toBe(0);
  });

  it.each([
    ['no closing marker', (id: string) => `${generator.markerOpen(id)}\ntext\n`],
    ['two opening markers', (id: string) => `${pair(id)}\n${pair(id)}`],
    [
      'another block inside',
      (id: string) => `${generator.markerOpen(id)}\n${generator.markerOpen('env-vars')}\n${generator.MARKER_CLOSE}\n`,
    ],
  ])('reports %s', async (_name, document) => {
    const root = makeRoot(document('config-keys'));
    const result = await generator.generate({ root, only: 'config-keys', catalogue, shared, engine });
    expect(result.problems.join('\n')).toMatch(/docs\/configuration\.md.*config-keys/);
    expect(result.files.size).toBe(0);
  });
});

describe('the ADR index', () => {
  const adrs = readdirSync(join(REPO, 'docs', 'decisions')).filter((name) => name.endsWith('.md'));

  it('has a row with number, title and status for every ADR file', async () => {
    const index = await content(makeRoot(), 'adr-index');
    for (const name of adrs) expect(index, name).toContain(`(decisions/${name})`);
    expect(index.split('\n').filter((line) => /\(decisions\/\d{4}-/.test(line))).toHaveLength(adrs.length);
    const parsed = adrs.map((name) => generator.parseAdr(name, read(REPO, `docs/decisions/${name}`)));
    for (const adr of parsed) {
      expect(adr.title, adr.number).not.toBe('');
      expect(adr.status, adr.number).toMatch(/^(Proposed|Accepted|Amended|Superseded)$/);
    }
  });

  it('shows Superseded by and Amended by when the status line says so', () => {
    const of = (name: string) => generator.parseAdr(name, read(REPO, `docs/decisions/${name}`));
    expect(of('0044-python-oracle-parity-harness.md')).toMatchObject({
      status: 'Superseded',
      relations: 'Superseded by 0066',
    });
    expect(of('0007-launcher-bootstrap.md').relations).toBe('Amended by 0062, 0064');
    expect(of('0048-local-ci-and-inactive-github-workflow.md').relations).toBe('Amended by 0065; Superseded by 0078');
    expect(of('0065-github-actions-docker-posix-and-ci-status.md').relations).toBe('Partly superseded by 0078');
    expect(of('0010-hook-handler-and-envelope.md')).toMatchObject({ number: '0010', relations: '' });
  });

  it('fails on an ADR without a status line, and on a title whose number is not the file name', async () => {
    const root = makeRoot();
    write(root, 'docs/decisions/0900-no-status.md', '# 0900 No status\n\nText.\n');
    write(root, 'docs/decisions/0901-wrong-number.md', '# 0902 Wrong\n\nStatus: Proposed.\n');
    const result = await generator.generate({ root, only: 'adr-index', catalogue, shared, engine });
    expect(result.problems.join('\n')).toMatch(/0900-no-status\.md.*Status/);
    expect(result.problems.join('\n')).toMatch(/0901-wrong-number\.md/);
    expect(result.files.size).toBe(0);
  });
});

describe('the configuration key table', () => {
  it('has every key of every runtime section exactly once', async () => {
    const table = await content(makeRoot(), 'config-keys');
    const cells = firstCells(table).map((cell) => cell.replace(/^`([^`]+)`.*$/, '$1'));
    const tables = shared as unknown as Record<string, Record<string, { default: unknown }>>;
    const sections = Object.keys(shared.RuntimeOverridesSchema.shape).filter((name) => name !== 'schema_version');
    for (const section of sections) {
      if (section === 'logLevel') {
        expect(cells.filter((cell) => cell === section)).toHaveLength(1);
        continue;
      }
      const keys = tables[`${section[0]!.toUpperCase()}${section.slice(1)}SectionKeys`]!;
      for (const [name, spec] of Object.entries(keys)) {
        // the alert rules are one row each
        const rows =
          section === 'alerts' && name === 'rules'
            ? Object.keys(spec.default as object).map((rule) => `alerts.rules.${rule}`)
            : [`${section}.${name}`];
        for (const key of rows)
          expect(
            cells.filter((cell) => cell === key),
            key,
          ).toHaveLength(1);
      }
    }
  });

  it('has every monitor key, with its default, type and range', async () => {
    const table = await content(makeRoot(), 'config-keys');
    for (const key of Object.keys(engine.CONFIG_KEY_SUPPORT)) rowOf(table, key);
    expect(rowOf(table, 'port')).toEqual(['`port`', 'integer', '`8765`', '1 to 65535']);
    expect(rowOf(table, 'window_hours')).toEqual([
      '`window_hours`',
      'number',
      '`8`',
      'more than 0; a whole number 1 to 8760 unless `import.lookbackHours` is set',
    ]);
    expect(rowOf(table, 'ui.theme')[3]).toBe('one of `auto`, `light`, `dark`');
    expect(rowOf(table, 'server.portScan')).toEqual(['`server.portScan`', 'integer', '`19`', '0 to 99']);
    expect(rowOf(table, 'logLevel')[3]).toBe('one of `error`, `warn`, `info`, `debug`');
    expect(rowOf(table, 'lifecycle.activeSeconds')).toEqual([
      '`lifecycle.activeSeconds`',
      'number or null',
      '`120` (from `active_seconds`)',
      'more than 0, at most 86400',
    ]);
  });

  it('states the bounds that a monitor key gets from the runtime key it fills, fractions included', async () => {
    const table = await content(makeRoot(), 'config-keys');
    const range = (key: string): string => rowOf(table, key)[3]!;
    expect(range('limits.event_window_mb')).toBe('1 to 4096 unless `import.tailWindowBytes` is set');
    expect(range('limits.usage_max_mb')).toBe('0 to 65536 unless `import.backfillMaxBytes` is set');
    for (const [key, derived] of [
      ['active_seconds', 'lifecycle.activeSeconds'],
      ['pending_tool_grace_seconds', 'lifecycle.pendingToolGraceSeconds'],
    ]) {
      expect(range(key!)).toBe(`more than 0, at most 86400 unless \`${derived!}\` is set`);
    }

    // the stated bounds are the ones the schema of the filled key enforces, and only `window_hours` needs a whole number
    const accepts = (section: string, key: string, value: number): boolean =>
      shared.RuntimeOverridesSchema.safeParse({ schema_version: 1, [section]: { [key]: value } }).success;
    expect([0.5, 1, 1.5, 8760, 8761].map((v) => accepts('import', 'lookbackHours', v))).toEqual([
      false,
      true,
      false,
      true,
      false,
    ]);
    const mib = 1_048_576;
    expect([0.5, 1, 1.5, 4096, 4097].map((v) => accepts('import', 'tailWindowBytes', Math.floor(v * mib)))).toEqual([
      false,
      true,
      true,
      true,
      false,
    ]);
  });

  it('fails when a key is not in backticks in docs/configuration.md', async () => {
    const root = makeRoot();
    const full = await content(root, 'config-keys');
    write(root, 'docs/configuration.md', full.replace('`server.portScan`', 'server.portScan'));
    const result = await generator.generate({ root, only: 'env-vars', catalogue, shared, engine });
    expect(result.problems.join('\n')).toMatch(/docs\/configuration\.md.*server\.portScan/);
  });
});

describe('the environment table', () => {
  it('names every documented variable once, with its scope and readers', async () => {
    const table = await content(makeRoot(), 'env-vars');
    for (const variable of shared.DOCUMENTED_ENV_VARS) {
      const row = rowOf(table, variable.name);
      expect(row[1]).toBe(variable.scope);
      for (const reader of variable.readers) expect(row[2]).toContain(`\`${reader}\``);
    }
  });
});
