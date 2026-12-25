// A real instance with the restore list of a last run (ADR 0113), shared by the restore tests: the app, the database, the access
// service and the terminal side as the boot code builds them, over the REAL user services of the engine with a scripted pseudo
// terminal. The restore file and the monitored session it names are written before the services start. Every value is invented.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  buildInstanceContext,
  createDaMemoryReader,
  createLogger,
  createUserServices,
  defaultSkillDir,
  initWorkspace,
  projectFolderName,
  userRootOf,
  type InstanceContext,
} from '@mcs/engine';
import { FakePtyBackend } from '@mcs/engine/testing';
import { RUNTIME_VERSION, routes } from '@mcs/shared';
import { CANARY, FakeClock, allocatePort, assertPortClosed, httpRequest, makeTempDir } from '@mcs/testkit';

import { createApp, createHttpServer } from '../../../src/app.ts';
import { createAccessVerifier } from '../../../src/http/access-guard.ts';
import { readLegacyTask } from '../../../src/routes/meta.ts';
import { createTerminalServer } from '../../../src/terminal/index.ts';
import { mintAndExchange, pageOrigin, writeHeaders } from './auth.ts';

export type HttpReply = Awaited<ReturnType<typeof httpRequest>>;

const START = Date.UTC(2026, 10, 15, 8, 0, 0);
// FIXTURE: invented data for tests
const INSTANCE = '22222222-2222-4222-8222-222222222222';
export const SESSION_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
export const ENTRY_ID = 'r_0123456789ab';
export const CONTROL_TOKEN = 'ab'.repeat(32);

export interface RestoreStack {
  readonly port: number;
  readonly cookie: string;
  readonly folder: string;
  readonly logFile: string;
  /** `data/terminal-restore.json` of the instance. */
  readonly file: string;
  /** The read of the list, by default with the cookie. */
  get(headers?: Record<string, string>): Promise<HttpReply>;
  /** A forget, by default with the cookie and the origin of the page. */
  post(body: unknown, o?: { headers?: Record<string, string>; origin?: string }): Promise<HttpReply>;
}

export interface RestoreStackOptions {
  /** Writes the restore file (or what stands at its place) before the services start; default: one entry of an unclean run. */
  readonly plant?: (at: { readonly file: string; readonly folder: string; readonly now: number }) => void;
}

const cleanups: (() => Promise<void>)[] = [];

/** Stops every stack of the test and removes its folder. */
export async function closeRestoreStacks(): Promise<void> {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}

/** What the importer would have written for the session of the entry: a project, a session and its transcript with a canary. */
function seedSession(ctx: InstanceContext, folder: string, now: number): void {
  const put = (table: string, row: Record<string, string | number | null>): number => {
    const columns = Object.keys(row);
    return ctx.db.driver
      .prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((c) => `:${c}`).join(', ')})`)
      .run(row).lastInsertRowid;
  };
  const dirName = projectFolderName(folder).name;
  const project = put('projects', {
    project_key: dirName.toLowerCase(),
    dir_name: dirName,
    root_path: folder,
    first_seen_at: now,
    last_activity_at: now,
  });
  put('sessions', {
    session_uid: SESSION_ID,
    project_id: project,
    first_seen_at: now,
    started_at: now,
    last_activity_at: now,
    state: 'completed',
    cwd: folder,
    entrypoint: 'cli',
    continued_in: null,
    updated_at: now,
  });
  const file = path.join(ctx.claudeHome, 'projects', dirName, `${SESSION_ID}.jsonl`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ type: 'user', message: { role: 'user', content: CANARY.prompt } })}\n`);
  put('transcript_files', {
    path: file,
    path_key: file.toLowerCase(),
    kind: 'session',
    session_uid: SESSION_ID,
    state: 'active',
    discovered_at: now,
    updated_at: now,
  });
}

export async function startRestoreStack(options: RestoreStackOptions = {}): Promise<RestoreStack> {
  const temp = makeTempDir('restore-routes-int');
  const root = temp.path;
  cleanups.push(() => {
    temp.remove();
    return Promise.resolve();
  });
  const skill = path.join(root, 'skill');
  const runtimeDir = path.join(skill, 'runtime');
  mkdirSync(path.join(skill, 'config'), { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });
  copyFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), path.join(skill, 'config', 'defaults.json'));
  writeFileSync(path.join(runtimeDir, 'defaults.json'), '{"schema_version": 1}\n');
  const env = { MCS_HOME: path.join(root, 'mcs-home'), CLAUDE_CONFIG_DIR: path.join(root, 'claude-home') };
  const userRoot = userRootOf(env);
  mkdirSync(userRoot, { recursive: true });
  const clock = new FakeClock(START);
  const { ws } = await initWorkspace({
    repo: userRoot,
    root: userRoot,
    name: 'Claude Agent Workspace',
    slug: 'user',
    kind: 'user',
    clock,
    newId: () => INSTANCE,
  });
  const folder = path.join(root, 'work');
  mkdirSync(folder);
  const logFile = path.join(root, 'runtime.log');
  const ctx = await buildInstanceContext({
    instanceDir: ws.dir,
    env,
    cli: {},
    skillDir: skill,
    runtimeDir,
    build: { runtimeVersion: RUNTIME_VERSION, codeStamp: 'abcdef0123' },
    clock,
    logger: createLogger({ file: logFile, level: 'debug', rotate: false, clock }),
  });
  cleanups.push(async () => {
    ctx.db.close();
    await ctx.logger.close();
  });
  seedSession(ctx, folder, START);
  const file = path.join(ws.dir, 'data', 'terminal-restore.json');
  if (options.plant === undefined) {
    const at = new Date(START - 60_000).toISOString();
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        schema_version: 1,
        updatedAt: at,
        running: true,
        runId: '0123456789ab',
        lastRun: null,
        entries: [{ id: ENTRY_ID, sessionId: SESSION_ID, path: folder, startedAt: at, lastSeenAt: at }],
      }),
    );
  } else {
    options.plant({ file, folder, now: START });
  }
  mkdirSync(path.join(ws.dir, 'run'), { recursive: true });
  writeFileSync(path.join(ws.dir, 'run', 'control.token'), `${CONTROL_TOKEN}\n`);

  const user = createUserServices(
    ctx,
    { ingest: { hintSession: () => undefined } },
    {
      terminal: { backend: new FakePtyBackend(), env: () => ({}), home: root },
      picker: null,
      native: null,
      folders: { daMemory: createDaMemoryReader({ dir: path.join(root, 'no-da-memory'), cacheMs: 0 }), homeDir: root },
      tree: { descendants: () => Promise.resolve(new Set<number>()) },
      exitHook: { on: () => undefined, off: () => undefined },
    },
  );
  for (const component of user.components) await component.start();
  cleanups.push(async () => {
    for (const component of [...user.components].reverse()) await component.stop(clock.now());
  });
  const access = user.accessService;
  if (access === undefined || access === null) throw new Error('a user instance has an access service');
  const terminal = createTerminalServer({
    ctx,
    ports: user.terminal ?? null,
    access,
    folders: user.folders ?? null,
    logger: ctx.logger,
  });
  const port = await allocatePort();
  const app = createApp({
    ctx,
    port: () => port,
    nudge: () => undefined,
    task: await readLegacyTask(ws.dir),
    access: createAccessVerifier(access, ctx.instanceId),
    extraModules: terminal.modules,
  });
  const server = createHttpServer(app, ctx.config.runtime.server.requestTimeoutMs);
  server.on('upgrade', terminal.upgrades.listener(app));
  await new Promise<void>((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve();
    });
  });
  cleanups.push(async () => {
    await terminal.close();
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => {
        resolve();
      });
    });
    await assertPortClosed(port);
  });
  const cookie = await mintAndExchange(port, access);
  const stack: RestoreStack = {
    port,
    cookie,
    folder,
    logFile,
    file,
    get: (headers = { Cookie: cookie }) => httpRequest(port, routes.terminalRestorable.path, { headers }),
    post: (body, o = {}) =>
      httpRequest(port, routes.terminalRestorableForget.path, {
        method: 'POST',
        headers: { ...writeHeaders(), ...(o.headers ?? { Cookie: cookie }) },
        origin: o.origin ?? pageOrigin(port),
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
  };
  return stack;
}
