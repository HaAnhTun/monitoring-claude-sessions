// Shared setup of resilience suite B for the operations that change a workspace in place (init, upgrade,
// migrate-workspace): their context, an instance that an older runtime left, a runtime that ships one more migration, and
// the operation run in a process of its own that is killed at an exact point. A point is either a seam of the operation
// (`beforeStep` of upgrade, `resolve` of migrate-workspace) or the rename that puts one file in place (every workspace
// file is written that way), never a matter of timing. The child imports the BUILT engine.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  buildInstanceContext,
  defaultMigrationsDir,
  defaultSkillDir,
  openSqlite,
  type OpContext,
  type UpgradeStep,
} from '@mcs/engine';
import { spawnTracked } from '@mcs/testkit';
import { expect } from 'vitest';

import { BUILD, boot, createRig, session, transcriptPath, turn, type Rig } from './_rig.ts';

const ENGINE = new URL('../../packages/engine/dist/index.js', import.meta.url).href;

/** What an operation of the CLI gets, over the temp repository `repo`. */
export function opContext(repo: string, env: Record<string, string> = {}): OpContext {
  const skillDir = defaultSkillDir();
  return {
    repo,
    root: path.join(repo, '.claude', 'monitor', 'tasks'),
    skillDir,
    runtimeDir: path.join(skillDir, 'runtime'),
    launcherPath: path.join(skillDir, 'scripts', 'mcs.mjs'),
    env,
    clock: { now: () => Date.now() },
    log: {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      stats: { droppedFields: 0, rotations: 0, rotateFailures: 0, writeFailures: 0 },
      close: () => Promise.resolve(),
    },
  };
}

// ---- migrations ------------------------------------------------------------------------------------------------------------

/** The step that the runtime of these tests ships on top of the real ones. */
export const EXTRA_STEP =
  '-- mcs:migration version=2 name=probe_table\nCREATE TABLE probe_table (id INTEGER PRIMARY KEY NOT NULL) STRICT;\nINSERT INTO probe_table (id) VALUES (1);\n';

/** A migrations folder under `dir`: the shipped files, then `extra` over them (file name to text). */
export function migrationsWith(dir: string, extra: Record<string, string>): URL {
  mkdirSync(dir, { recursive: true });
  const real = fileURLToPath(defaultMigrationsDir());
  for (const name of readdirSync(real)) copyFileSync(path.join(real, name), path.join(dir, name));
  for (const [name, sql] of Object.entries(extra)) writeFileSync(path.join(dir, name), sql);
  return pathToFileURL(dir + path.sep);
}

// ---- an older instance -----------------------------------------------------------------------------------------------------

export const OLD_RUNTIME = '3.0.0';

/** Records in `instance.json` that an older runtime wrote the instance. */
export function ageInstance(rig: Rig, instanceId: string = rig.instanceId): void {
  const file = path.join(rig.dir, 'instance.json');
  const instance = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  const aged = { ...instance, instanceId, runtimeVersion: OLD_RUNTIME, dbSchemaVersion: 1 };
  writeFileSync(file, `${JSON.stringify(aged, null, 2)}\n`);
}

/** An instance that has run: a database at schema 1 with one imported turn, left by an older runtime. */
export async function olderInstance(purpose: string): Promise<Rig> {
  const rig = await createRig(purpose);
  const sessionId = 'a0000000-0000-4000-8000-00000000000d';
  turn(session(rig, sessionId), 'msg_conversion_1').write(transcriptPath(rig, sessionId));
  const run = await boot(rig);
  await run.stop();
  ageInstance(rig);
  return rig;
}

export interface DbState {
  readonly integrity: string;
  readonly versions: readonly number[];
  readonly usageRows: number;
}

export function dbState(file: string): DbState {
  const db = openSqlite(file, { readonly: true, fileMustExist: true, timeoutMs: 5000 });
  try {
    return {
      integrity: db.prepare<{ integrity_check: string }>('PRAGMA integrity_check').get()?.integrity_check ?? '',
      versions: db
        .prepare<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version')
        .all()
        .map((row) => row.version),
      usageRows: db.prepare<{ n: number }>('SELECT count(*) AS n FROM usage').get()?.n ?? -1,
    };
  } finally {
    db.close();
  }
}

/** The context of the instance of a rig, built as `serve` builds it; it refuses what `serve` would refuse. */
export function instanceContext(rig: Rig): ReturnType<typeof buildInstanceContext> {
  return buildInstanceContext({
    instanceDir: rig.dir,
    env: { MCS_HOME: rig.mcsHome, CLAUDE_CONFIG_DIR: rig.claudeHome },
    cli: {},
    skillDir: rig.skillDir,
    runtimeDir: rig.runtimeDir,
    build: BUILD,
  });
}

// ---- the operation in a child that dies ------------------------------------------------------------------------------------

export type KillPoint =
  /** Just before or just after the rename that puts the file of this name in place; `nth` counts the renames to it. */
  | { readonly rename: string; readonly when: 'before' | 'after'; readonly nth?: number }
  /** A seam of the operation: the step of `upgrade`, or `resolve` of `migrate-workspace`. */
  | { readonly step: UpgradeStep | 'resolve' };

export type Operation =
  | { readonly op: 'init'; readonly name: string }
  | { readonly op: 'upgrade'; readonly task: string; readonly migrationsDir: string }
  | { readonly op: 'migrate-workspace'; readonly task: string };

const PROGRAM = `
import { writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

process.on('uncaughtException', (error) => {
  writeFileSync(JSON.parse(process.argv[1]).errorFile, String(error?.stack ?? error));
  process.exit(3);
});
const job = JSON.parse(process.argv[1]);
const die = () => {
  writeFileSync(job.killedFile, '');
  process.kill(process.pid, 'SIGKILL');
};
if (job.kill.rename !== undefined) {
  const rename = fsp.rename;
  let seen = 0;
  fsp.rename = async (from, to) => {
    const hit = path.basename(String(to)) === job.kill.rename && (seen += 1) === (job.kill.nth ?? 1);
    if (hit && job.kill.when === 'before') die();
    await rename(from, to);
    if (hit) die();
  };
  syncBuiltinESMExports();
}
const at = (step) => {
  if (job.kill.step === step) die();
};

const engine = await import(job.engine);
if (job.op === 'init') {
  await engine.initWorkspace({ repo: job.ctx.repo, name: job.name });
} else {
  const ctx = { ...job.ctx, env: process.env, clock: { now: () => Date.now() }, log: { debug() {}, info() {}, warn() {}, error() {} } };
  if (job.op === 'upgrade') {
    await engine.opsInstanceUpgrade.run(
      ctx,
      { task: job.task, yes: true },
      { beforeStep: at, migrations: { migrationsDir: new URL(job.migrationsDir) } },
    );
  } else {
    const deps = job.kill.step === 'resolve' ? { resolve: async () => at('resolve') } : {};
    await engine.opsMigrate.apply(ctx, { task: job.task }, deps);
  }
}
`;

/** Runs the operation in a child and requires that it died at `kill`: a run that reaches its end fails the test. */
export async function runKilled(
  root: string,
  env: Record<string, string>,
  repo: string,
  operation: Operation,
  kill: KillPoint,
): Promise<void> {
  if (!existsSync(fileURLToPath(ENGINE))) throw new Error('build the runtime first (npm run build)');
  const killedFile = path.join(root, 'killed');
  const errorFile = path.join(root, 'child-error.txt');
  rmSync(killedFile, { force: true });
  rmSync(errorFile, { force: true });
  // the paths of the context; the child adds the environment, the clock and the log itself
  const { root: tasks, skillDir, runtimeDir, launcherPath } = opContext(repo);
  const ctx = { repo, root: tasks, skillDir, runtimeDir, launcherPath };
  const job = { ...operation, engine: ENGINE, ctx, kill, killedFile, errorFile };
  const child = spawnTracked(
    process.execPath,
    ['--no-warnings', '--input-type=module', '-e', PROGRAM, JSON.stringify(job)],
    { cwd: root, env },
  );
  const code = await child.exited;
  expect(existsSync(errorFile) ? readFileSync(errorFile, 'utf8') : '').toBe('');
  expect(existsSync(killedFile), `the kill point was never reached: ${JSON.stringify(kill)}`).toBe(true);
  expect(code).not.toBe(0);
}
