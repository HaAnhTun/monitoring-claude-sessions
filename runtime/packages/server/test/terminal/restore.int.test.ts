// The restore routes on a real instance (ADR 0113): the app, the database, the access service and the terminal side as the boot
// code builds them, over the REAL user services of the engine with a scripted pseudo terminal. A restore file of a last run and the
// monitored session it names are written before the services start, so the list is the engine's own. The security matrix of the
// two routes, the forget, and that nothing of a transcript is ever in an answer or a log line.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
import { ErrorEnvelopeSchema, RUNTIME_VERSION, routes, type ErrorCode } from '@mcs/shared';
import { CANARY, FakeClock, allocatePort, assertPortClosed, httpRequest, useTempDirs } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { createApp, createHttpServer } from '../../src/app.ts';
import { createAccessVerifier } from '../../src/http/access-guard.ts';
import { readLegacyTask } from '../../src/routes/meta.ts';
import { createTerminalServer } from '../../src/terminal/index.ts';
import { mintAndExchange, pageOrigin, writeHeaders } from './helpers/auth.ts';

type HttpReply = Awaited<ReturnType<typeof httpRequest>>;

const makeTemp = useTempDirs();
const START = Date.UTC(2026, 10, 15, 8, 0, 0);
// FIXTURE: invented data for tests
const INSTANCE = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const ENTRY_ID = 'r_0123456789ab';
const CONTROL_TOKEN = 'ab'.repeat(32);

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Stack {
  readonly port: number;
  readonly cookie: string;
  readonly folder: string;
  readonly logFile: string;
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

async function startStack(): Promise<Stack> {
  const root = makeTemp('restore-routes-int').path;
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
  const at = new Date(START - 60_000).toISOString();
  mkdirSync(path.join(ws.dir, 'data'), { recursive: true });
  writeFileSync(
    path.join(ws.dir, 'data', 'terminal-restore.json'),
    JSON.stringify({
      schema_version: 1,
      updatedAt: at,
      running: true,
      runId: '0123456789ab',
      lastRun: null,
      entries: [{ id: ENTRY_ID, sessionId: SESSION_ID, path: folder, startedAt: at, lastSeenAt: at }],
    }),
  );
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
  return { port, cookie, folder, logFile };
}

function get(s: Stack, headers: Record<string, string> = { Cookie: s.cookie }): Promise<HttpReply> {
  return httpRequest(s.port, routes.terminalRestorable.path, { headers });
}

function post(
  s: Stack,
  body: unknown,
  o: { headers?: Record<string, string>; origin?: string } = {},
): Promise<HttpReply> {
  return httpRequest(s.port, routes.terminalRestorableForget.path, {
    method: 'POST',
    headers: { ...writeHeaders(), ...(o.headers ?? { Cookie: s.cookie }) },
    origin: o.origin ?? pageOrigin(s.port),
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function codeOf(reply: HttpReply): ErrorCode | undefined {
  const parsed = ErrorEnvelopeSchema.safeParse(JSON.parse(reply.body));
  return parsed.success ? parsed.data.error.code : undefined;
}

async function listOf(s: Stack) {
  const reply = await get(s);
  expect(reply.status, reply.body).toBe(200);
  return routes.terminalRestorable.response.parse(JSON.parse(reply.body));
}

describe('the restore routes of a real instance', () => {
  it('lists what the last run had open, forgets it once or twice, and never answers or logs a prompt', async () => {
    const s = await startStack();
    const seen: string[] = [];
    const first = await get(s);
    seen.push(first.body);
    expect(first.headers['cache-control']).toBe('no-store');
    const listed = await listOf(s);
    expect(listed).toMatchObject({
      available: true,
      policy: 'ask',
      lastRun: { reason: 'unclean', terminals: 1, forced: false },
      spacingMs: 400,
      maxSessions: 8,
    });
    expect(listed.entries).toMatchObject([
      { id: ENTRY_ID, sessionId: SESSION_ID, path: s.folder, name: 'work', status: 'restorable', origin: 'previous' },
    ]);

    for (const forgotten of [1, 0]) {
      const reply = await post(s, { ids: [ENTRY_ID] });
      seen.push(reply.body);
      expect([reply.status, JSON.parse(reply.body)]).toEqual([200, { forgotten }]);
    }
    const after = await get(s);
    seen.push(after.body);
    expect((await listOf(s)).entries).toEqual([]);

    for (const body of seen) expect(body).not.toContain(CANARY.prompt);
    const log = readFileSync(s.logFile, 'utf8');
    for (const secret of [CANARY.prompt, SESSION_ID, ENTRY_ID, path.basename(path.dirname(s.folder))]) {
      expect(log.includes(secret), 'a private value is in the log').toBe(false);
    }
  });

  it('takes the session cookie only, the page origin and the same site; a refused forget changes nothing', async () => {
    const s = await startStack();
    // the token is a real one: a reader route takes it, so the refusals below are about these two routes
    const reader = await httpRequest(s.port, routes.listToolCalls.path, {
      headers: { Authorization: `Bearer ${CONTROL_TOKEN}` },
    });
    expect(reader.status).toBe(200);
    const body = { ids: [ENTRY_ID] };
    for (const headers of [{}, { Authorization: `Bearer ${CONTROL_TOKEN}` }] as Record<string, string>[]) {
      expect([(await get(s, headers)).status, codeOf(await get(s, headers))]).toEqual([401, 'access_required']);
      const refused = await post(s, body, { headers });
      expect([refused.status, codeOf(refused)]).toEqual([401, 'access_required']);
    }
    const foreign = await post(s, body, { origin: 'http://evil.example' });
    expect([foreign.status, codeOf(foreign)]).toEqual([403, 'origin_not_allowed']);
    const crossSite = await post(s, body, { headers: { Cookie: s.cookie, 'Sec-Fetch-Site': 'cross-site' } });
    expect([crossSite.status, codeOf(crossSite)]).toEqual([403, 'cross_site_request']);
    const crossSiteRead = await get(s, { Cookie: s.cookie, 'Sec-Fetch-Site': 'cross-site' });
    expect([crossSiteRead.status, codeOf(crossSiteRead)]).toEqual([403, 'cross_site_request']);
    expect((await listOf(s)).entries).toHaveLength(1);
  });

  it('refuses an extra key, a bad id, 65 ids and a body over 4 KiB, and changes nothing', async () => {
    const s = await startStack();
    const many = Array.from({ length: 65 }, (_, i) => `r_${i.toString(16).padStart(12, '0')}`);
    const cases: [string, unknown, number, ErrorCode][] = [
      ['an extra key', { ids: [ENTRY_ID], path: s.folder }, 400, 'validation_failed'],
      ['a bad id', { ids: [ENTRY_ID, '../x'] }, 400, 'validation_failed'],
      ['65 ids', { ids: many }, 400, 'validation_failed'],
      ['over 4 KiB', { ids: [ENTRY_ID], pad: 'x'.repeat(4097) }, 413, 'payload_too_large'],
    ];
    for (const [label, body, status, code] of cases) {
      const reply = await post(s, body);
      expect([reply.status, codeOf(reply)], label).toEqual([status, code]);
    }
    expect((await listOf(s)).entries).toHaveLength(1);
  });
});
