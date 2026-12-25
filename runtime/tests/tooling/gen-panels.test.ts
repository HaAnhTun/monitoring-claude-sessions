// LH-04 (ADR 0124): `scripts/gen-panels.mjs` copies the definitions of the registry folders into one file of `@mcs/shared`. The
// committed file must equal a fresh generation, and the CLI loads each `definition.ts` through the type stripping of Node, so
// these tests run it as a child process on throw-away folders.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { check, resolveConfig } from 'prettier';
import { afterEach, describe, expect, it } from 'vitest';

const RUNTIME = join(import.meta.dirname, '..', '..');
const SCRIPT = join(RUNTIME, 'scripts', 'gen-panels.mjs');
const TEMPLATE = join(RUNTIME, 'packages', 'web', 'src', 'panels-registry', '_template');
const COMMITTED = join(RUNTIME, 'packages', 'shared', 'src', 'layout', 'builtin-panels.generated.ts');

let root = '';

afterEach(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true });
  root = '';
});

/** A panels folder and the output path beside it, both in a temporary folder. */
function fixture(): { panels: string; out: string } {
  root = mkdtempSync(join(tmpdir(), 'mcs-gen-panels-'));
  writeFileSync(join(root, 'package.json'), '{ "type": "module" }\n');
  const panels = join(root, 'panels-registry');
  mkdirSync(panels);
  return { panels, out: join(root, 'builtin-panels.generated.ts') };
}

function definitionSource(id: string): string {
  return [
    "import type { PanelDefinitionInput } from '@mcs/shared/layout';",
    "import { words } from './i18n.ts';",
    'export const definition = {',
    `  id: '${id}',`,
    '  name: words.name,',
    '  description: words.name,',
    "  category: 'monitoring',",
    "  icon: 'activity',",
    "  kind: 'builtin',",
    '  permissions: [],',
    '  api: 1,',
    "  since: '4.1.0',",
    '} as const satisfies PanelDefinitionInput;',
    '',
  ].join('\n');
}

function addPanel(panels: string, folder: string, id: string): void {
  mkdirSync(join(panels, folder));
  writeFileSync(join(panels, folder, 'definition.ts'), definitionSource(id));
  writeFileSync(join(panels, folder, 'i18n.ts'), `export const words = { name: { en: '${id}', vi: '${id}' } };\n`);
}

function run(...args: string[]): { code: number | null; output: string } {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: RUNTIME,
    encoding: 'utf8',
    windowsHide: true,
  });
  return { code: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('gen-panels', () => {
  it('finds the committed catalogue equal to a fresh generation', () => {
    const result = run('--check');
    expect(result.output).toContain('up to date');
    expect(result.code).toBe(0);
  });

  it('writes the definitions sorted by type with their defaults, Prettier-clean, and skips _ folders', async () => {
    const { panels, out } = fixture();
    addPanel(panels, 'tokens-usage', 'tokens.usage');
    addPanel(panels, 'activity', 'activity');
    addPanel(panels, '_draft', 'draft');
    expect(run('--panels', panels, '--out', out)).toMatchObject({ code: 0 });
    const text = readFileSync(out, 'utf8');
    expect(text).toContain('generated; do not edit');
    expect(text).toContain("id: 'activity'");
    expect(text).toContain("instances: 'many'");
    expect(text.indexOf("id: 'activity'")).toBeLessThan(text.indexOf("id: 'tokens.usage'"));
    expect(text).not.toContain('draft');
    expect(text).not.toContain('\r');
    const options = await resolveConfig(COMMITTED);
    expect(await check(text, { ...options, filepath: COMMITTED })).toBe(true);
  });

  it('loads the definition of the template through the type stripping of Node', () => {
    const { panels, out } = fixture();
    cpSync(TEMPLATE, join(panels, 'template'), { recursive: true });
    expect(run('--panels', panels, '--out', out)).toMatchObject({ code: 0 });
    expect(readFileSync(out, 'utf8')).toContain("id: 'template'");
  });

  it('--check exits 1 on drift and writes nothing, 0 when equal', () => {
    const { panels, out } = fixture();
    addPanel(panels, 'activity', 'activity');
    expect(run('--check', '--panels', panels, '--out', out)).toMatchObject({ code: 1 });
    expect(run('--panels', panels, '--out', out)).toMatchObject({ code: 0 });
    expect(run('--check', '--panels', panels, '--out', out)).toMatchObject({ code: 0 });
    const before = readFileSync(out, 'utf8');
    addPanel(panels, 'errors', 'errors');
    const drift = run('--check', '--panels', panels, '--out', out);
    expect(drift.code).toBe(1);
    expect(drift.output).toContain('npm run panels');
    expect(readFileSync(out, 'utf8')).toBe(before);
  });

  it.each([
    ['a folder that does not match its id', 'other', definitionSource('activity'), 'folder'],
    ['an invalid definition', 'activity', definitionSource('activity').replace("'monitoring'", "'fun'"), '/category'],
    ['a definition.ts that exports none', 'activity', 'export const nothing = 1;\n', 'activity'],
  ])('exits 1 and names %s', (_case, folder, source, named) => {
    const { panels, out } = fixture();
    addPanel(panels, folder, 'activity');
    writeFileSync(join(panels, folder, 'definition.ts'), source);
    const result = run('--panels', panels, '--out', out);
    expect(result.code).toBe(1);
    expect(result.output).toContain(folder);
    expect(result.output).toContain(named);
  });

  it('exits 1 for a panel folder without definition.ts', () => {
    const { panels, out } = fixture();
    mkdirSync(join(panels, 'empty'));
    const result = run('--panels', panels, '--out', out);
    expect(result.code).toBe(1);
    expect(result.output).toContain('empty');
  });

  it('exits 2 on a wrong argument', () => {
    for (const args of [['--nope'], ['--panels'], ['--out']]) {
      const result = run(...args);
      expect(result.code, args.join(' ')).toBe(2);
      expect(result.output).toContain('usage:');
    }
  });
});
