// CAW-126 (ADR 0128): `scripts/gen-customize.mjs` turns the templates of `docs/customization/` into the committed lines of
// `@mcs/shared/customize` and into the rendered goldens. The committed files must equal a fresh generation, and the two
// texts an agent reads first keep their byte budgets with the real version. `npm run customize:check` is no gate of
// `npm run ci`: this test is what fails when a template is edited without a new generation.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { RUNTIME_VERSION } from '@mcs/shared';
import { CUSTOMIZE_BUDGETS, buildManifest, registryPanels, renderGuide, utf8ByteLength } from '@mcs/shared/customize';
import { afterEach, describe, expect, it } from 'vitest';

// @ts-expect-error TS7016: repository scripts are plain .mjs files without declaration files
import * as generatorModule from '../../scripts/gen-customize.mjs';

interface Generator {
  GOLDEN_RUNTIME: string;
  GENERATED_FILE: string;
  GUIDE_TEMPLATE_FILE: string;
  DATA_TEMPLATE_FILE: string;
  HOME_TEMPLATE_FILE: string;
  GUIDE_GOLDEN: string;
  DATA_GOLDEN: string;
  HOME_GOLDEN: string;
  generate(root?: string): Promise<Map<string, string>>;
  compareFiles(files: Map<string, string>, root: string): string[];
}

const generator = generatorModule as unknown as Generator;

const RUNTIME = join(import.meta.dirname, '..', '..');
const REPO = resolve(RUNTIME, '..');
const SCRIPT = join(RUNTIME, 'scripts', 'gen-customize.mjs');

let root = '';

afterEach(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true });
  root = '';
});

/** A copy of everything the generator reads and writes, so a test may edit a template. */
function copy(): string {
  root = mkdtempSync(join(tmpdir(), 'mcs-gen-customize-'));
  const files = [
    generator.GUIDE_TEMPLATE_FILE,
    generator.DATA_TEMPLATE_FILE,
    generator.HOME_TEMPLATE_FILE,
    generator.GENERATED_FILE,
    generator.GUIDE_GOLDEN,
    generator.DATA_GOLDEN,
    generator.HOME_GOLDEN,
  ];
  for (const file of files) cpSync(join(REPO, file), join(root, file), { recursive: true });
  return root;
}

const run = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

describe('the generated customization files', () => {
  it('equal a fresh generation', async () => {
    const files = await generator.generate();
    expect([...files.keys()]).toEqual([
      generator.GENERATED_FILE,
      generator.GUIDE_GOLDEN,
      generator.DATA_GOLDEN,
      generator.HOME_GOLDEN,
    ]);
    expect(generator.compareFiles(files, REPO)).toEqual([]);
  });

  it('are what `npm run customize:check` compares, from the sources and without a build', () => {
    const checked = run('--check');
    expect(checked.stderr).toBe('');
    expect(checked.status).toBe(0);
  });

  it('drift when a template is edited, and a new generation ends the drift', () => {
    const at = copy();
    const template = join(at, generator.GUIDE_TEMPLATE_FILE);
    writeFileSync(template, `${readFileSync(template, 'utf8')} - a new rule\n`);
    const drifted = run('--check', '--root', at);
    expect(drifted.status).toBe(1);
    expect(drifted.stderr).toContain(generator.GENERATED_FILE);
    expect(drifted.stderr).toContain(generator.GUIDE_GOLDEN);
    expect(run('--root', at).status).toBe(0);
    expect(run('--check', '--root', at).status).toBe(0);
    expect(readFileSync(join(at, generator.GUIDE_GOLDEN), 'utf8')).toContain(' - a new rule\n');
  });

  it('are not written from a template that does not render, and a wrong argument is a usage error', () => {
    const at = copy();
    writeFileSync(join(at, generator.HOME_TEMPLATE_FILE), '{{version}}\n{{table:nothing}}\n');
    const before = readFileSync(join(at, generator.HOME_GOLDEN), 'utf8');
    const refused = run('--root', at);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('unknown marker table:nothing');
    expect(readFileSync(join(at, generator.HOME_GOLDEN), 'utf8')).toBe(before);
    expect(run('--bogus').status).toBe(2);
  });

  it('name no release in the goldens', () => {
    const golden = readFileSync(join(REPO, generator.GUIDE_GOLDEN), 'utf8');
    expect(golden.split('\n', 1)[0]).toContain(` ${generator.GOLDEN_RUNTIME}]`);
  });

  it('keeps the scripts of the root manifest and stays out of the gates of `npm run ci`', () => {
    const { scripts } = JSON.parse(readFileSync(join(RUNTIME, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['customize']).toBe('node scripts/gen-customize.mjs');
    expect(scripts['customize:check']).toBe('node scripts/gen-customize.mjs --check');
    expect(readFileSync(join(dirname(SCRIPT), 'ci.mjs'), 'utf8')).not.toContain('customize');
  });
});

describe('the texts an agent reads first', () => {
  it('the guide of the real version is at most 8,000 bytes', () => {
    const guide = renderGuide();
    expect(guide).toContain(` ${RUNTIME_VERSION}]`);
    expect(utf8ByteLength(guide)).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.guide);
    expect(CUSTOMIZE_BUDGETS.guide).toBe(8_000);
  });

  it('the manifest of the real version, as `--json` prints it, is at most 2,000 bytes', () => {
    const data = buildManifest({
      cli: 'caw',
      runtime: RUNTIME_VERSION,
      instance: { initialized: true, running: true, url: 'http://127.0.0.1:65535', viewers: 2 },
      home: `C:\\Users\\${'a'.repeat(38)}\\AppData\\Local\\mcs\\instances\\user\\customize`,
      active: { layout: 'a'.repeat(40), builtin: false, hash: `sha256:${'f'.repeat(64)}`, appliedAt: null },
      pending: { proposals: 20, driftOnDisk: true },
      layouts: { builtin: 1, user: 24 },
      broken: false,
      panels: registryPanels(),
      sources: 0,
    });
    const envelope = {
      schema: 'mcs.cli/1',
      command: 'customize',
      ok: true,
      exitCode: 0,
      data,
      error: null,
      warnings: [],
    };
    expect(utf8ByteLength(`${JSON.stringify(envelope, null, 2)}\n`)).toBeLessThanOrEqual(CUSTOMIZE_BUDGETS.manifest);
    expect(CUSTOMIZE_BUDGETS.manifest).toBe(2_000);
  });
});
