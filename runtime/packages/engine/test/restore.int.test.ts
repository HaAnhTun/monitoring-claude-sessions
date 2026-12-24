// The restore list across two runs of the user services (ADR 0113): the real runtime over a real workspace, database, importer,
// registry folder, folder service and linker, with the real terminal service over a scripted pseudo terminal (`FakePtyBackend`).
// What is proved: three linked terminals are recorded, a forced stop through `decideShutdown` closes the run with its reason, the
// next services offer the three, a resume adopts one, a kill removes one, and a run that was never stopped reads as unclean.
// Every directory is a temp directory, the ids and pids are invented, and nothing leaves this process.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { RUNTIME_VERSION } from '@mcs/shared';
import { buildClaudeHome, useTempDirs, waitFor, writeRegistryEntry } from '@mcs/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultSkillDir } from '../src/config/defaults.ts';
import { createDaMemoryReader } from '../src/folders/da-memory.ts';
import { projectFolderName } from '../src/ingest/transcripts/discovery.ts';
import { buildInstanceContext, type InstanceContext } from '../src/runtime/context.ts';
import { createUserServices, type CreateUserServicesOptions } from '../src/runtime/create-user-services.ts';
import { createInstanceRuntime, type InstanceRuntime } from '../src/runtime/instance-runtime.ts';
import { decideShutdown, type UserServices } from '../src/runtime/user-services.ts';
import { FakePtyBackend } from '../src/terminal/fake-pty.ts';
import { restoreFileOf } from '../src/terminal/restore-store.ts';
import { initWorkspace } from '../src/workspace/init.ts';

const makeTemp = useTempDirs();
const SHIPPED_DEFAULTS = readFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), 'utf8');
const HOUR = 3_600_000;

// FIXTURE: invented ids and pids. 70001 and up are not processes of this machine that anything here touches.
const SESSIONS = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
] as const;
const FIRST_PID = 70_001;

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

interface World {
  readonly ctx: InstanceContext;
  readonly claudeHome: string;
  readonly folder: string;
  /** The options that keep the user services inside the test. */
  options(backend: FakePtyBackend): CreateUserServicesOptions;
}

async function world(): Promise<World> {
  const root = makeTemp('restore-int').path;
  const skill = path.join(root, 'skill');
  mkdirSync(path.join(skill, 'config'), { recursive: true });
  mkdirSync(path.join(skill, 'runtime'), { recursive: true });
  writeFileSync(path.join(skill, 'config', 'defaults.json'), SHIPPED_DEFAULTS);
  writeFileSync(
    path.join(skill, 'runtime', 'defaults.json'),
    `${JSON.stringify({
      schema_version: 1,
      import: { discoveryIntervalMs: 1000 },
      lifecycle: { registryPollMs: 1000 },
      // the program of a session is the Node binary: the scripted pseudo terminal never starts it, but it has to exist
      terminal: { command: process.execPath, killTimeoutMs: 500 },
      projects: { linkPollMs: 100 },
    })}\n`,
  );
  const repo = path.join(root, 'repo');
  mkdirSync(repo);
  const { ws } = await initWorkspace({ repo, name: 'Demo', slug: 'demo', kind: 'user' });
  const folder = path.join(root, 'work', 'app');
  mkdirSync(folder, { recursive: true });
  const dirName = projectFolderName(folder).name;
  const claudeHome = path.join(root, 'claude-home');
  buildClaudeHome(claudeHome, {
    nowMs: Date.now(),
    sessions: SESSIONS.map((id, index) => ({
      id,
      project: dirName,
      cwd: folder,
      mtimeAgeMs: HOUR,
      startMs: Date.now() - 2 * HOUR,
      build: (b) => {
        b.user('a prompt of a known session').assistant({ messageId: `msg_${String(index)}`, stop: 'end_turn' });
      },
    })),
  });
  vi.stubEnv('CLAUDE_CONFIG_DIR', claudeHome);
  const ctx = await buildInstanceContext({
    instanceDir: ws.dir,
    env: { MCS_HOME: path.join(root, 'mcs-home'), CLAUDE_CONFIG_DIR: claudeHome },
    cli: {},
    skillDir: skill,
    runtimeDir: path.join(skill, 'runtime'),
    build: { runtimeVersion: RUNTIME_VERSION, codeStamp: 'abcdef0123' },
  });
  cleanups.push(async () => {
    ctx.db.close();
    await ctx.logger.close();
  });
  return {
    ctx,
    claudeHome,
    folder,
    options: (backend) => ({
      terminal: { backend, env: () => ({}) },
      picker: null,
      native: null,
      folders: {
        daMemory: createDaMemoryReader({ dir: path.join(root, 'no-da-memory'), cacheMs: 0 }),
        homeDir: root,
      },
      tree: { descendants: () => Promise.resolve(new Set<number>()) },
      pidAlive: () => true,
      exitHook: { on: () => undefined, off: () => undefined },
    }),
  };
}

/** The user services alone, started like the runtime starts them; the importer's work of the first run is in the database. */
async function services(w: World, backend = new FakePtyBackend({ firstPid: FIRST_PID + 100 })): Promise<UserServices> {
  const user = createUserServices(w.ctx, { ingest: { hintSession: () => undefined } }, w.options(backend));
  for (const component of user.components) await component.start();
  cleanups.push(async () => {
    for (const component of [...user.components].reverse()) await component.stop(Date.now() + 10_000);
  });
  return user;
}

function terminalOf(user: Pick<UserServices, 'terminal'>): NonNullable<UserServices['terminal']> {
  if (user.terminal === null || user.terminal === undefined) throw new Error('the terminal host is missing');
  return user.terminal;
}

function restoreOf(
  user: Pick<UserServices, 'terminal'>,
): NonNullable<NonNullable<UserServices['terminal']>['restore']> {
  const { restore } = terminalOf(user);
  if (restore === null) throw new Error('the restore list is missing');
  return restore;
}

interface StoredFile {
  readonly running: boolean;
  readonly lastRun: { readonly reason: string; readonly forced: boolean; readonly terminals: number } | null;
  readonly entries: readonly { readonly id: string; readonly sessionId: string }[];
}

const fileOf = (w: World): StoredFile =>
  JSON.parse(readFileSync(restoreFileOf(w.ctx.instanceDir), 'utf8')) as StoredFile;

const sorted = (ids: readonly string[]): string[] => [...ids].sort();

/** The first run: three terminals, each linked to a known session through the registry, then a forced stop. */
async function firstRun(w: World): Promise<void> {
  const backend = new FakePtyBackend({ firstPid: FIRST_PID });
  const runtime: InstanceRuntime = createInstanceRuntime(w.ctx, {
    factories: { createUserServices: (c, s) => createUserServices(c, s, w.options(backend)) },
  });
  await runtime.start();
  await runtime.ingestUntilIdle({ timeoutMs: 25_000 });
  await waitFor(() => SESSIONS.every((id) => w.ctx.queries.resumeFacts(w.ctx.scope, id) !== null), {
    what: 'the known sessions are in the database',
    timeoutMs: 25_000,
    intervalMs: 100,
  });
  const user = runtime.user;
  if (user === null) throw new Error('a user instance has user services');
  for (const [index, sessionId] of SESSIONS.entries()) {
    await terminalOf(user).sessions.create({ path: w.folder });
    writeRegistryEntry(w.claudeHome, {
      pid: FIRST_PID + index,
      sessionId,
      cwd: w.folder,
      startedAt: Date.now() + 400,
      status: 'idle',
    });
  }
  await waitFor(() => fileOfOrNull(w)?.entries.length === SESSIONS.length, {
    what: 'the three sessions are recorded',
    timeoutMs: 25_000,
    intervalMs: 100,
  });
  expect(sorted(fileOf(w).entries.map((e) => e.sessionId))).toEqual(sorted(SESSIONS));
  // while the terminals are live nothing of them is offered
  expect((await restoreOf(user).list()).entries).toEqual([]);

  const decision = decideShutdown({ kind: 'user', reason: 'stop', force: true, stopping: false, census: user.census });
  expect(decision).toEqual({ allow: true, drained: true });
  await runtime.stop(Date.now() + 10_000);
  // the processes are gone, and with them their registry files
  rmSync(path.join(w.claudeHome, 'sessions'), { recursive: true, force: true });
}

function fileOfOrNull(w: World): StoredFile | null {
  try {
    return fileOf(w);
  } catch {
    return null;
  }
}

describe('the restore list across restarts', () => {
  it('a forced stop keeps three conversations, the next run offers them, a resume adopts and a kill removes', async () => {
    const w = await world();
    await firstRun(w);
    expect(fileOf(w)).toMatchObject({ running: false, lastRun: { reason: 'stop', forced: true, terminals: 3 } });
    expect(fileOf(w).entries).toHaveLength(3);

    const second = await services(w);
    const listed = await restoreOf(second).list();
    expect(listed).toMatchObject({ available: true, lastRun: { reason: 'stop', forced: true, terminals: 3 } });
    expect(listed.entries.map((e) => [e.status, e.origin])).toEqual([
      ['restorable', 'previous'],
      ['restorable', 'previous'],
      ['restorable', 'previous'],
    ]);
    const [adopted] = listed.entries;
    if (adopted === undefined) throw new Error('no entry to resume');

    const row = await terminalOf(second).resume({ sessionId: adopted.sessionId, fork: false });
    expect((await restoreOf(second).list()).entries.map((e) => e.id)).not.toContain(adopted.id);
    expect((await restoreOf(second).list()).entries).toHaveLength(2);
    // the entry is the terminal's now: its end by the kill route removes it
    await terminalOf(second).sessions.kill(row.name);
    await waitFor(() => fileOf(w).entries.length === 2, {
      what: 'the entry of the killed terminal is removed',
      timeoutMs: 10_000,
      intervalMs: 50,
    });
    expect(fileOf(w).entries.map((e) => e.id)).not.toContain(adopted.id);
    expect(fileOf(w).running).toBe(true);
  });

  it('a run that was never stopped is unclean for the next one', async () => {
    const w = await world();
    await firstRun(w);
    // a run that opens and is never stopped before the next one starts: what a killed process leaves behind
    await services(w);
    expect(fileOf(w).running).toBe(true);
    const next = await services(w);
    const listed = await restoreOf(next).list();
    expect(listed.lastRun).toMatchObject({ reason: 'unclean', forced: false, terminals: 3 });
    expect(sorted(listed.entries.map((e) => e.sessionId))).toEqual(sorted(SESSIONS));
  });
});
