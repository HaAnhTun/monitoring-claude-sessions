// Shared setup of resilience suite A: one initialised task workspace in a temp root (hermetic `MCS_HOME`, Claude home and
// HOME) that watches one transcripts folder, the real instance runtime over it (the composition root of `serve`), envelope
// lines made by the real hook handler, and the readers of the database. Importing this file registers one `afterEach` that
// stops every runtime booted through it and kills every child process that is still tracked.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import {
  buildInstanceContext,
  createInstanceRuntime,
  defaultSkillDir,
  initWorkspace,
  writeRouteFile,
  type InstanceContext,
  type InstanceDb,
  type InstanceRuntime,
  type InstanceRuntimeOptions,
} from '@mcs/engine';
import { RUNTIME_VERSION } from '@mcs/shared';
import { spoolSegmentName } from '@mcs/shared/protocol';
import {
  TranscriptBuilder,
  buildRepo,
  hermeticEnv,
  hookPayload,
  killAllTracked,
  runHookHandler,
  useTempDirs,
  type HookEventName,
} from '@mcs/testkit';
import { afterEach, expect } from 'vitest';

import { UsageRepo } from '../../packages/engine/src/db/repos/usage.ts';

const makeTemp = useTempDirs();

export const SLUG = 'demo';
export const BUILD = { runtimeVersion: RUNTIME_VERSION, codeStamp: 'abcdef0123' } as const;

export interface Rig {
  readonly root: string;
  readonly repo: string;
  readonly env: Record<string, string>;
  readonly mcsHome: string;
  readonly claudeHome: string;
  /** The watched transcripts folder. */
  readonly folder: string;
  /** The task workspace (real path). */
  readonly dir: string;
  readonly spoolDir: string;
  readonly dbPath: string;
  readonly skillDir: string;
  readonly runtimeDir: string;
  readonly instanceId: string;
}

export interface RigOptions {
  /** Written into `config.json` (a test that starts a real server). */
  readonly port?: number;
  /** `hooks.enabled: true` in `instance.json`, as `mcs hooks install` leaves it. */
  readonly hooks?: boolean;
}

export async function createRig(purpose: string, options: RigOptions = {}): Promise<Rig> {
  const root = realpathSync(makeTemp(purpose).path);
  const env = hermeticEnv(root);
  const mcsHome = path.join(root, 'mcs-home');
  const claudeHome = path.join(root, 'claude-home');
  const folder = path.join(claudeHome, 'projects', 'FIXTURE-project');
  mkdirSync(folder, { recursive: true });
  const { repo } = buildRepo(path.join(root, 'repo'));

  const skillDir = path.join(root, 'skill');
  const runtimeDir = path.join(skillDir, 'runtime');
  mkdirSync(path.join(skillDir, 'config'), { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(
    path.join(skillDir, 'config', 'defaults.json'),
    readFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json')),
  );
  writeFileSync(path.join(runtimeDir, 'defaults.json'), '{"schema_version": 1}\n');

  const seed = path.join(root, 'seed.config.json');
  writeFileSync(seed, `${JSON.stringify({ schema_version: 1, transcripts_dir: folder }, null, 2)}\n`);
  const { ws } = await initWorkspace({
    repo,
    name: 'FIXTURE demo',
    slug: SLUG,
    seedConfig: seed,
    ...(options.port === undefined ? {} : { port: options.port }),
  });
  const dir = realpathSync(ws.dir);
  const file = path.join(dir, 'instance.json');
  const instance = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> & { instanceId: string };
  if (options.hooks === true) {
    writeFileSync(file, `${JSON.stringify({ ...instance, hooks: { enabled: true } }, null, 2)}\n`);
  }
  return {
    root,
    repo,
    env,
    mcsHome,
    claudeHome,
    folder,
    dir,
    spoolDir: path.join(dir, 'data', 'spool'),
    dbPath: path.join(dir, 'data', 'monitor.db'),
    skillDir,
    runtimeDir,
    instanceId: instance.instanceId,
  };
}

// ---- the runtime in this process -------------------------------------------------------------------------------------------

export interface Booted {
  readonly ctx: InstanceContext;
  readonly runtime: InstanceRuntime;
  /** Everything on disk now is read and committed. */
  idle(): Promise<void>;
  /** Stops the runtime and closes the database; safe to call twice. */
  stop(): Promise<void>;
}

const booted: Booted[] = [];

afterEach(async () => {
  for (const run of booted.splice(0)) await run.stop();
  await killAllTracked();
});

/** Opens the database of the rig and starts the real runtime over it, then ingests until idle. */
export async function boot(rig: Rig, options: InstanceRuntimeOptions = {}): Promise<Booted> {
  const run = await open(rig, options);
  await run.runtime.start();
  await run.idle();
  return run;
}

/** Opens the database of the rig and builds the runtime over it, without starting it. */
export async function open(rig: Rig, options: InstanceRuntimeOptions = {}): Promise<Booted> {
  const ctx = await buildInstanceContext({
    instanceDir: rig.dir,
    env: { MCS_HOME: rig.mcsHome, CLAUDE_CONFIG_DIR: rig.claudeHome },
    cli: {},
    skillDir: rig.skillDir,
    runtimeDir: rig.runtimeDir,
    build: BUILD,
  });
  const runtime = createInstanceRuntime(ctx, options);
  let stopped = false;
  const run: Booted = {
    ctx,
    runtime,
    idle: async () => {
      expect((await runtime.ingestUntilIdle({ timeoutMs: 60_000 })).idle).toBe(true);
    },
    stop: async () => {
      if (stopped) return;
      stopped = true;
      await runtime.stop(Date.now() + 10_000);
      ctx.db.close();
      await ctx.logger.close();
    },
  };
  booted.push(run);
  return run;
}

// ---- transcripts -----------------------------------------------------------------------------------------------------------

/** A builder of a session of this rig whose records are one minute old. */
export function session(
  rig: Rig,
  sessionId: string,
  o: { uuidSeed?: string; startMs?: number } = {},
): TranscriptBuilder {
  return new TranscriptBuilder({
    sessionId,
    cwd: path.join(rig.root, 'FIXTURE-cwd'),
    startMs: o.startMs ?? Date.now() - 60_000,
    ...(o.uuidSeed === undefined ? {} : { uuidSeed: o.uuidSeed }),
  });
}

export const transcriptPath = (rig: Rig, sessionId: string): string => path.join(rig.folder, `${sessionId}.jsonl`);

/** One prompt and one answer of 10 / 20 / 100 / 5 tokens (input / output / cache read / cache creation). */
export function turn(b: TranscriptBuilder, messageId: string): TranscriptBuilder {
  b.user(`FIXTURE prompt of ${messageId}`);
  return b.assistant({
    messageId,
    usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 100, cache_creation_input_tokens: 5 },
    stop: 'end_turn',
  });
}

// ---- readers of the database -----------------------------------------------------------------------------------------------

export function rows<T>(db: InstanceDb, sql: string): T[] {
  return db.driver.prepare<T>(sql).all();
}

/** The number in column `n` of the one row of `sql`. */
export function count(db: InstanceDb, sql: string): number {
  return db.driver.prepare<{ n: number }>(sql).get()?.n ?? -1;
}

export interface Totals {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheCreation: number;
  readonly messages: number;
}

/** The sums of the `usage` rows: every message key of the instance once. */
export function usageTotals(db: InstanceDb): Totals {
  const [row] = rows<Totals>(
    db,
    `SELECT coalesce(sum(input_tokens), 0) AS input, coalesce(sum(output_tokens), 0) AS output,
            coalesce(sum(cache_read_tokens), 0) AS cacheRead, coalesce(sum(cache_creation_tokens), 0) AS cacheCreation,
            count(*) AS messages FROM usage`,
  );
  if (row === undefined) throw new Error('the usage sums gave no row');
  return { ...row };
}

/** What `turn` adds up to over `n` messages. */
export const turns = (n: number): Totals => ({
  input: 10 * n,
  output: 20 * n,
  cacheRead: 100 * n,
  cacheCreation: 5 * n,
  messages: n,
});

/** The totals the builders say they wrote, a message id of two builders counted once. */
export function writtenTotals(...builders: readonly TranscriptBuilder[]): Totals {
  const byId = new Map(builders.flatMap((b) => [...b.usageByMessage()]));
  const total = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, messages: byId.size };
  for (const u of byId.values()) {
    total.input += u.input_tokens;
    total.output += u.output_tokens;
    total.cacheRead += u.cache_read_input_tokens;
    total.cacheCreation += u.cache_creation_input_tokens;
  }
  return total;
}

/** The sessions and agents whose stored rollup is not the sum of their `usage` rows (`UsageRepo.verifyRollups`). */
export function rollupMismatches(run: Booted): unknown[] {
  return new UsageRepo(run.ctx.db).verifyRollups(run.ctx.scope);
}

/** The reasons of the identity resets, oldest first. */
export function identityResets(db: InstanceDb): string[] {
  return rows<{ reason: string }>(
    db,
    `SELECT json_extract(detail, '$.reason') AS reason FROM reconciliations WHERE kind = 'identity_reset' ORDER BY id`,
  ).map((r) => r.reason);
}

// ---- hooks and the spool ---------------------------------------------------------------------------------------------------

export type HookStep = readonly [HookEventName, Record<string, unknown>?];

/** The lines of every segment in the spool, in segment order. */
export function spoolLines(rig: Rig): string[] {
  if (!existsSync(rig.spoolDir)) return [];
  return readdirSync(rig.spoolDir)
    .filter((name) => name.endsWith('.ndjson'))
    .sort()
    .flatMap((name) => readFileSync(path.join(rig.spoolDir, name), 'utf8').split('\n'))
    .filter((line) => line !== '');
}

/** Writes the route of the rig as a running instance publishes it: the handler then appends to the spool of the rig. */
export async function publishRoute(rig: Rig): Promise<void> {
  await writeRouteFile(
    {
      instanceId: rig.instanceId,
      instanceDir: rig.dir,
      mcsHome: rig.mcsHome,
      repoDir: rig.repo,
      hooksEnabled: true,
      sessionIds: [],
      transcriptsDir: rig.folder,
      projectsRoot: path.join(rig.claudeHome, 'projects'),
    },
    { stoppedAt: null },
    { now: Date.now() },
  );
}

/** Runs the real handler (the installed stub) once; it must exit 0 and say nothing. */
export async function fire(rig: Rig, sessionId: string, step: HookStep): Promise<void> {
  const [event, extra] = step;
  const base = {
    sessionId,
    cwd: path.join(rig.root, 'FIXTURE-cwd'),
    transcriptPath: transcriptPath(rig, sessionId),
  };
  const run = await runHookHandler(hookPayload(event, base, extra), { mcsHome: rig.mcsHome, event });
  expect({ code: run.code, stdout: run.stdout, stderr: run.stderr }).toEqual({ code: 0, stdout: '', stderr: '' });
}

/**
 * The envelope lines that the real handler writes for `steps`, one per step in step order, taken out of the spool again so
 * that the test decides when, where and in which order they arrive. No runtime may be running on the rig.
 */
export async function captureLines(rig: Rig, sessionId: string, steps: readonly HookStep[]): Promise<string[]> {
  await publishRoute(rig);
  const lines: string[] = [];
  for (const step of steps) {
    rmSync(rig.spoolDir, { recursive: true, force: true });
    await fire(rig, sessionId, step);
    const written = spoolLines(rig);
    expect(written, `lines of ${step[0]}`).toHaveLength(1);
    lines.push(...written);
  }
  rmSync(rig.spoolDir, { recursive: true, force: true });
  return lines;
}

/** Appends whole lines to the segment of the hour of `atMs`. */
export function appendSpool(rig: Rig, lines: readonly string[], atMs: number = Date.now()): string {
  mkdirSync(rig.spoolDir, { recursive: true });
  const file = path.join(rig.spoolDir, spoolSegmentName(atMs));
  appendFileSync(file, lines.map((line) => `${line}\n`).join(''));
  return file;
}

/** The same envelope with another `received_at` (its `event_uid` and everything else stay). */
export function restamp(line: string, receivedAt: number): string {
  return JSON.stringify({ ...(JSON.parse(line) as Record<string, unknown>), received_at: receivedAt });
}
