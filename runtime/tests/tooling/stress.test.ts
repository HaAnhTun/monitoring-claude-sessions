// `scripts/stress.mjs` (05 section 3.2): the isolation and resilience projects in shuffled order with the seeds 1 to 3. Driven
// with a stub vitest in a throw-away workspace.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const RUNTIME = join(import.meta.dirname, '..', '..');

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mcs-stress-'));
  mkdirSync(join(root, 'scripts'));
  for (const name of ['stress.mjs', 'lib.mjs']) cpSync(join(RUNTIME, 'scripts', name), join(root, 'scripts', name));
  const tool = join(root, 'node_modules', 'vitest');
  mkdirSync(tool, { recursive: true });
  writeFileSync(join(tool, 'package.json'), JSON.stringify({ type: 'module', bin: { vitest: 'vitest.mjs' } }));
  // Logs its arguments; fails for the seeds listed in `failing`.
  writeFileSync(
    join(tool, 'vitest.mjs'),
    [
      "import { appendFileSync, existsSync, readFileSync } from 'node:fs';",
      "const args = process.argv.slice(2).join(' ');",
      "appendFileSync('calls.log', `${args}\\n`);",
      "const failing = existsSync('failing') ? readFileSync('failing', 'utf8').split(',') : [];",
      "process.exit(failing.includes(args.split('seed=')[1]) ? 7 : 0);",
      '',
    ].join('\n'),
  );
  writeFileSync(join(root, 'vitest.config.ts'), "projects: [{ name: 'isolation' }, { name: 'resilience' }]\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function stress(args: readonly string[] = []): { status: number | null; stdout: string; calls: string[] } {
  const result = spawnSync(process.execPath, [join(root, 'scripts', 'stress.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  let calls: string[] = [];
  try {
    calls = readFileSync(join(root, 'calls.log'), 'utf8').trim().split('\n');
  } catch {
    // vitest was never started
  }
  return { status: result.status, stdout: result.stdout, calls };
}

const call = (seed: number, projects = '--project isolation --project resilience'): string =>
  `run ${projects} --sequence.shuffle --sequence.seed=${seed}`;

describe('scripts/stress.mjs', () => {
  it('starts vitest three times, shuffled with the seeds 1 to 3', () => {
    const run = stress();
    expect(run.calls).toEqual([call(1), call(2), call(3)]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('3 of 3 seeds passed');
  });

  it('runs every seed, names the failing one and exits 1', () => {
    writeFileSync(join(root, 'failing'), '2');
    const run = stress();
    expect(run.calls).toEqual([call(1), call(2), call(3)]);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('seed 2 failed (exit 7)');
    expect(run.stdout).toContain('2 of 3 seeds passed');
    expect(run.stdout).not.toContain('seed 1 failed');
  });

  it('adds the security project once the Vitest configuration declares it', () => {
    writeFileSync(join(root, 'vitest.config.ts'), "test: { name: 'security', environment: 'node' }\n");
    const projects = '--project isolation --project resilience --project security';
    expect(stress().calls).toEqual([call(1, projects), call(2, projects), call(3, projects)]);
  });

  it('refuses arguments, so a release run cannot be narrowed by accident', () => {
    const run = stress(['--seed=9']);
    expect(run.status).toBe(2);
    expect(run.calls).toEqual([]);
  });
});
