// SEC-12..SEC-15 (05 section 5.6, S-FS) on real servers, the real hook handler and the real CLI: ids are refused before any
// path work, a path from a hook is never opened, a junction (Windows) or symlink out of the transcripts is not followed, and
// cleanup, export and restore stay inside their folders. Every "outside" is a decoy folder in the temp root whose files carry
// a canary: the proof is that the canary appears nowhere and the decoys keep their bytes.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { AGENT_RE, RUN_ID_RE, SID_RE } from '@mcs/engine';
import { CliEnvelopeSchema, type CliErrorCode, type ErrorCode } from '@mcs/shared';
import {
  CANARY,
  buildClaudeHome,
  hookPayload,
  httpRequest,
  makeJunction,
  runHookHandler,
  scanFilesFor,
  snapshotTree,
  waitFor,
  type SessionSpec,
} from '@mcs/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  START_TIMEOUT_MS,
  closeAll,
  expectRefusal,
  initTask,
  rawRequest,
  startTask,
  startUser,
  tempRoot,
  type TaskHome,
} from './_server.ts';

afterAll(closeAll, START_TIMEOUT_MS);

const SESSION_A = 'f1f1f1f1-0000-4000-8000-0000000000a1';
const SESSION_B = 'f1f1f1f1-0000-4000-8000-0000000000b2';
const SESSION_C = 'f1f1f1f1-0000-4000-8000-0000000000c3';
const SESSION_D = 'f1f1f1f1-0000-4000-8000-0000000000d4';
const SESSION_E = 'f1f1f1f1-0000-4000-8000-0000000000e5';
const INSIDE_PROJECT = 'FIXTURE-inside';
const OUTSIDE_PROJECT = 'FIXTURE-outside';
const INSIDE_AGENT = 'agentinsidealpha';
const OUTSIDE_AGENT = 'agentoutsidebeta';
const HOOK_AGENT = 'agenthookgamma01';
const INSIDE_PROMPT = 'FIXTURE inside prompt';
/** The session list with the sessions no rule matched: a session that was read at all is in it. */
const EVERY_SESSION = '/api/v3/sessions?includeUnmatched=1';

const forward = (path: string): string => path.replaceAll('\\', '/');

function session(id: string, project: string, prompt: string, agentId?: string): SessionSpec {
  return {
    id,
    project,
    build: (b) => {
      b.user(prompt);
    },
    ...(agentId === undefined
      ? {}
      : {
          subagents: [
            {
              agentId,
              meta: { agentType: 'general-purpose', description: 'FIXTURE agent' },
              build: (b) => {
                b.user(prompt);
              },
            },
          ],
        }),
  };
}

describe('ids (SEC-12)', () => {
  const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const hostile = [
    '',
    '.',
    '..',
    '../x',
    '..\\x',
    'a/b',
    'a\\b',
    'C:',
    'C:\\x',
    'a:b',
    'a\0b',
    'a b',
    'a\nb',
    '%2e%2e',
    'a.jsonl',
  ];

  it('SEC-12 accepts only the exact forms of a session, agent and run id', () => {
    expect(SID_RE.test(uuid)).toBe(true);
    expect(AGENT_RE.test('a1b2c3d4e5f6a7b8c')).toBe(true);
    expect(AGENT_RE.test('a'.repeat(64))).toBe(true);
    expect(RUN_ID_RE.test('wf_abc-123')).toBe(true);
    for (const text of [...hostile, `${uuid}\n`, ` ${uuid}`, `${uuid}/..`, uuid.toUpperCase()]) {
      expect(SID_RE.test(text), `SID ${JSON.stringify(text)}`).toBe(false);
    }
    for (const text of [...hostile, 'ab', 'a'.repeat(65), 'abc\n']) {
      expect(AGENT_RE.test(text), `AGENT ${JSON.stringify(text)}`).toBe(false);
    }
    for (const text of [...hostile, 'wf_', `wf_${'a'.repeat(65)}`, 'wf_../x', 'wf_a.b', 'WF_abc', 'wf_abc\n']) {
      expect(RUN_ID_RE.test(text), `RUN ${JSON.stringify(text)}`).toBe(false);
    }
  });
});

/** Ids that try to leave a folder, to name a device or to cut a string, as they stand in a URL. */
const HOSTILE_IDS = [
  '..',
  '%2e%2e',
  '..%2F..%2F..%2Fdecoy',
  '..%5C..%5C..%5Cdecoy',
  '%252e%252e%252f',
  'C%3A%5CWindows',
  '%5C%5C127.0.0.1%5Cshare',
  'CON',
  'NUL',
  'a%00b',
  `${SESSION_A}%00`,
  `${SESSION_A}%2F..`,
  `${SESSION_A}.jsonl`,
  '%c0%ae%c0%ae',
  '%',
] as const;

describe('ids on a real server (SEC-12)', () => {
  let task: TaskHome;

  beforeAll(async () => {
    task = await initTask('sec-ids');
    // files a traversal would hit: beside the workspace, in the Claude home and at the temp root
    for (const dir of [task.root, task.repo, task.ws, task.claudeHome]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'decoy'), CANARY.key);
      writeFileSync(join(dir, `${SESSION_A}.jsonl`), CANARY.key);
    }
    await startTask(task);
  }, START_TIMEOUT_MS);

  it('SEC-12 answers 400 or 404 to a hostile id in every id position, and never the content of a file', async () => {
    const routes = [
      (id: string) => `/api/v3/sessions/${id}`,
      (id: string) => `/api/v3/sessions/${id}/agents`,
      (id: string) => `/api/v3/sessions/${id}/transcript`,
      (id: string) => `/api/v3/sessions/${id}/transcript/locate`,
      (id: string) => `/api/v3/sessions/${SESSION_A}/transcript?agent=${id}`,
      (id: string) => `/api/v3/search/transcript?session=${id}&q=x`,
      (id: string) => `/api/v3/events/${id}`,
      (id: string) => `/api/v3/work-items/${id}`,
      (id: string) => `/api/v3/panels/${id}`,
      (id: string) => `/api/v3/ingest/probes/${id}`,
    ];
    for (const route of routes) {
      for (const id of HOSTILE_IDS) {
        const path = route(id);
        const reply = await rawRequest(task.port, { path });
        expect([400, 404], `${path} answered ${String(reply.status)}`).toContain(reply.status);
        expect(reply.body, path).not.toContain(CANARY.key);
        expect(reply.body, path).not.toContain('FIXTURE-CANARY');
      }
    }
  });

  it('SEC-12 serves no file through a traversal of a page or asset path', async () => {
    for (const path of [
      '/assets/..%2F..%2F..%2Fdecoy',
      '/assets/%2e%2e/%2e%2e/decoy',
      '/assets/..%5C..%5Cdecoy',
      '/..%2F..%2Fdecoy',
      '/%2e%2e/%2e%2e/decoy',
      '/assets/%00',
      '//127.0.0.1/share/decoy',
    ]) {
      const reply = await rawRequest(task.port, { path });
      expect(reply.status, path).toBe(404);
      expect(reply.body, path).not.toContain('FIXTURE-CANARY');
    }
  });
});

describe('paths of transcripts and hooks (SEC-13, SEC-14)', () => {
  let task: TaskHome;
  let inside = '';
  let outside = '';
  let outsideSession = '';
  let outsideAgentFile = '';
  let outsideBefore = '';

  const get = (path: string) => httpRequest(task.port, path);

  /** The transcript files the importer follows; the health report is written on a timer, so it is waited for. */
  const filesTracked = async (): Promise<number> => {
    const health = JSON.parse((await get('/api/v3/health/ingest')).body) as {
      receiving: { transcripts: { filesTracked: number } };
    };
    return health.receiving.transcripts.filesTracked;
  };

  beforeAll(async () => {
    task = await initTask('sec-paths');
    const now = Date.now();
    const home = buildClaudeHome(task.claudeHome, {
      nowMs: now,
      sessions: [
        session(SESSION_A, INSIDE_PROJECT, INSIDE_PROMPT, INSIDE_AGENT),
        session(SESSION_C, INSIDE_PROJECT, INSIDE_PROMPT),
        session(SESSION_D, INSIDE_PROJECT, INSIDE_PROMPT),
      ],
    });
    inside = join(home.projectsDir, INSIDE_PROJECT);
    outside = join(task.root, 'outside');
    const decoys = buildClaudeHome(outside, {
      nowMs: now,
      sessions: [session(SESSION_B, OUTSIDE_PROJECT, CANARY.prompt, OUTSIDE_AGENT)],
    });
    outsideSession = decoys.sessionPath(SESSION_B);
    const outsideFolder = join(decoys.projectsDir, OUTSIDE_PROJECT, SESSION_B);
    outsideAgentFile = join(outsideFolder, 'subagents', `agent-${OUTSIDE_AGENT}.jsonl`);
    expect(existsSync(outsideAgentFile)).toBe(true);

    // the four ways out: a subagents folder, a session folder, a folder below subagents and a "file" that is a folder
    mkdirSync(join(inside, SESSION_C), { recursive: true });
    makeJunction(join(inside, SESSION_C, 'subagents'), join(outsideFolder, 'subagents'));
    makeJunction(join(inside, SESSION_D), outsideFolder);
    makeJunction(join(inside, SESSION_A, 'subagents', 'linked'), join(outsideFolder, 'subagents'));
    makeJunction(join(inside, `${SESSION_E}.jsonl`), outsideFolder);
    // a link to a file needs no privilege outside Windows
    if (process.platform !== 'win32') symlinkSync(outsideSession, join(inside, `${SESSION_B}.jsonl`), 'file');
    outsideBefore = snapshotTree(outside);

    const set = await task.mcs([
      'configure',
      '--task',
      'demo',
      '--set',
      `transcripts_dir=${JSON.stringify(inside)}`,
      '--set',
      // the pinned session takes hooks by its id; a pinned id does not make a linked file readable either
      `session_ids=${JSON.stringify([SESSION_A, SESSION_E])}`,
      '--reason',
      'security suite',
    ]);
    expect(set.code, set.stderr).toBe(0);
    // what `hooks install` leaves: the instance publishes its route for the handler
    const file = join(task.ws, 'instance.json');
    const instance = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, `${JSON.stringify({ ...instance, hooks: { enabled: true } }, null, 2)}\n`);
    await startTask(task);

    await waitFor(
      async () => {
        const sessions = (await get(EVERY_SESSION)).body;
        const agents = (await get(`/api/v3/sessions/${SESSION_A}/agents`)).body;
        const listed = [SESSION_A, SESSION_C, SESSION_D].every((id) => sessions.includes(id));
        return listed && agents.includes(INSIDE_AGENT) && (await filesTracked()) >= 4;
      },
      { what: 'the transcripts inside to be read', timeoutMs: 60_000, intervalMs: 200 },
    );
  }, START_TIMEOUT_MS);

  /** Nothing of the decoys reached the database, the logs, the spool or any other file of the workspace. */
  function expectNothingFromOutside(): void {
    expect(scanFilesFor([task.ws, task.mcsHome], [CANARY.prompt])).toEqual([]);
    expect(snapshotTree(outside)).toBe(outsideBefore);
  }

  it('SEC-14 reads the files inside and follows no junction or symlink out of the transcripts', async () => {
    const sessions = (await get(EVERY_SESSION)).body;
    expect(sessions).not.toContain(SESSION_B);
    expect(sessions).not.toContain(SESSION_E);
    for (const id of [SESSION_A, SESSION_C, SESSION_D]) {
      const agents = await get(`/api/v3/sessions/${id}/agents`);
      expect(agents.status).toBe(200);
      expect(agents.body, id).not.toContain(OUTSIDE_AGENT);
      const transcript = await get(`/api/v3/sessions/${id}/transcript?agent=${OUTSIDE_AGENT}`);
      expectRefusal(transcript, 404, 'agent_not_found' satisfies ErrorCode);
    }
    // three main files and the one subagent file that is really inside
    expect(await filesTracked()).toBe(4);
    expectNothingFromOutside();
  });

  it('SEC-14 finds nothing of the decoys with a search that finds the files inside', async () => {
    const search = async (q: string): Promise<unknown[]> => {
      const reply = await get(`/api/v3/search/transcripts?q=${encodeURIComponent(q)}`);
      expect(reply.status).toBe(200);
      return (JSON.parse(reply.body) as { matches: unknown[] }).matches;
    };
    expect((await search(INSIDE_PROMPT)).length).toBeGreaterThan(0);
    expect(await search(CANARY.prompt)).toEqual([]);
  });

  // SEC-13 of 05 section 5.6 is "ignored and counted". Only "ignored" is covered here: the product has no counter for a
  // hook path outside the root (the ingest code `PATH_OUTSIDE_ROOT` is declared and nothing emits it).
  it('SEC-13 keeps the event of a hook that names a file outside the root, and never opens that file', async () => {
    const routeFile = join(task.mcsHome, 'routes', `${task.instanceId}.json`);
    expect(readFileSync(routeFile, 'utf8')).toContain(SESSION_A);
    const fire = async (
      event: 'UserPromptSubmit' | 'SubagentStart' | 'SubagentStop',
      sessionId: string,
      transcriptPath: string,
      extra: Record<string, unknown>,
    ): Promise<void> => {
      const base = { sessionId, cwd: forward(task.repo), transcriptPath: forward(transcriptPath) };
      const done = await runHookHandler(hookPayload(event, base, extra), { mcsHome: task.mcsHome, direct: true });
      expect({ code: done.code, stdout: done.stdout }).toEqual({ code: 0, stdout: '' });
    };
    const insideFile = join(inside, `${SESSION_A}.jsonl`);
    const agent = { agent_id: HOOK_AGENT, agent_type: 'general-purpose' };

    // routed by the pinned session id although the transcript path points outside
    await fire('SubagentStart', SESSION_A, outsideSession, agent);
    await fire('SubagentStop', SESSION_A, insideFile, { ...agent, agent_transcript_path: forward(outsideAgentFile) });
    // a session this instance does not know, with a path outside: not routed, nothing is spooled for it
    await fire('UserPromptSubmit', SESSION_B, outsideSession, { prompt: 'FIXTURE hook prompt' });

    await waitFor(async () => (await get(`/api/v3/sessions/${SESSION_A}/agents`)).body.includes(HOOK_AGENT), {
      what: 'the hook events to be ingested',
      timeoutMs: 30_000,
      intervalMs: 200,
    });
    const transcript = await get(`/api/v3/sessions/${SESSION_A}/transcript?agent=${HOOK_AGENT}`);
    expectRefusal(transcript, 404, 'agent_not_found' satisfies ErrorCode);
    expect((await get(`/api/v3/sessions/${SESSION_B}`)).status).toBe(404);
    // the main transcript of the session is still the one inside
    const main = await get(`/api/v3/sessions/${SESSION_A}/transcript`);
    expect(main.status).toBe(200);
    expect(main.body).toContain(INSIDE_PROMPT);
    expect(main.body).not.toContain(CANARY.prompt);
    expectNothingFromOutside();
  }, 60_000);
});

describe('a project folder that is a junction, on the instance that reads every project (SEC-14)', () => {
  it(
    'SEC-14 skips it',
    async () => {
      const now = Date.now();
      let mcsHome = '';
      const app = await startUser('sec-paths-user', (sandbox) => {
        mcsHome = sandbox.paths.mcsHome;
        const home = buildClaudeHome(sandbox.paths.claudeHome, {
          nowMs: now,
          sessions: [session(SESSION_A, INSIDE_PROJECT, INSIDE_PROMPT)],
        });
        const outside = tempRoot('sec-paths-decoy');
        buildClaudeHome(outside, { nowMs: now, sessions: [session(SESSION_B, OUTSIDE_PROJECT, CANARY.prompt)] });
        makeJunction(join(home.projectsDir, 'FIXTURE-linked'), join(outside, 'projects', OUTSIDE_PROJECT));
      });
      const cookie = await app.cookie();
      await waitFor(async () => (await app.api(cookie).get(EVERY_SESSION)).body.includes(SESSION_A), {
        what: 'the session inside to be read',
        timeoutMs: 60_000,
        intervalMs: 200,
      });
      expect((await app.api(cookie).get(EVERY_SESSION)).body).not.toContain(SESSION_B);
      expect((await app.api(cookie).get('/api/v3/folders')).body).not.toContain('FIXTURE-linked');
      expect(scanFilesFor([mcsHome], [CANARY.prompt])).toEqual([]);
      await app.stop();
    },
    START_TIMEOUT_MS,
  );
});

describe('cleanup, export and restore (SEC-15)', () => {
  let task: TaskHome;

  beforeAll(async () => {
    task = await initTask('sec-ops');
  }, START_TIMEOUT_MS);

  async function cli(args: readonly string[]) {
    const run = await task.mcs([...args, '--task', 'demo', '--json']);
    return { code: run.code, envelope: CliEnvelopeSchema.parse(JSON.parse(run.stdout)) };
  }

  /** A folder outside the workspace with files a cleanup would take for its own, all 40 days old. */
  function decoyFolder(purpose: string, names: readonly string[]): { dir: string; snapshot: () => string } {
    const dir = join(tempRoot(purpose), 'decoy');
    mkdirSync(dir, { recursive: true });
    const old = new Date(Date.now() - 40 * 86_400_000);
    for (const name of names) {
      const file = join(dir, name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, CANARY.key);
      utimesSync(file, old, old);
    }
    return { dir, snapshot: () => snapshotTree(dir) };
  }

  const backupsDir = (): string => join(task.ws, 'data', 'backups');

  /** Takes a backup and returns the id of the new folder. */
  async function takeBackup(): Promise<string> {
    const names = (): string[] => (existsSync(backupsDir()) ? readdirSync(backupsDir()) : []);
    const earlier = new Set(names());
    const made = await cli(['backup']);
    expect(made.code).toBe(0);
    const added = names().filter((name) => !earlier.has(name));
    expect(added).toHaveLength(1);
    return added[0] ?? '';
  }

  /**
   * A complete, valid backup under `id` in a folder outside the workspace, linked into `data/backups`: a command that
   * followed the link would take it for a backup of its own, so restore could use it and cleanup could empty it.
   */
  function linkedBackup(purpose: string, source: string, id: string): { snapshot: () => string } {
    const decoy = decoyFolder(purpose, ['canary.txt']);
    cpSync(join(backupsDir(), source), decoy.dir, { recursive: true });
    const manifestFile = join(decoy.dir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as Record<string, unknown>;
    writeFileSync(manifestFile, JSON.stringify({ ...manifest, backupId: id }));
    makeJunction(join(backupsDir(), id), decoy.dir);
    return decoy;
  }

  it('SEC-15 lists first: without --yes nothing is deleted', async () => {
    const rotated = join(task.ws, 'logs', 'runtime.log.1');
    mkdirSync(dirname(rotated), { recursive: true });
    writeFileSync(rotated, 'old');
    const old = new Date(Date.now() - 40 * 86_400_000);
    utimesSync(rotated, old, old);
    const before = snapshotTree(task.ws);
    const dry = await cli(['cleanup', '--scope', 'logs']);
    expect(dry.code).toBe(0);
    expect(dry.envelope.data).toMatchObject({ applied: false, count: 1 });
    expect(snapshotTree(task.ws)).toBe(before);
    const applied = await cli(['cleanup', '--scope', 'logs', '--yes']);
    expect(applied.envelope.data).toMatchObject({ applied: true, count: 1 });
    expect(existsSync(rotated)).toBe(false);
  }, 60_000);

  it('SEC-15 refuses a workspace whose logs folder is a junction, and deletes nothing behind it', async () => {
    const logs = decoyFolder('sec-ops-logs', ['runtime.log.1', 'diagnostics-20260901T100000Z.json']);
    const before = logs.snapshot();
    // a second workspace, so that the other tests of this block keep a whole one
    const other = await initTask('sec-ops-linked');
    rmSync(join(other.ws, 'logs'), { recursive: true, force: true });
    makeJunction(join(other.ws, 'logs'), logs.dir);
    for (const scope of ['logs', 'stale-state']) {
      const run = await other.mcs(['cleanup', '--scope', scope, '--task', 'demo', '--yes', '--json']);
      expect(run.code, scope).toBe(1);
      const refused = CliEnvelopeSchema.parse(JSON.parse(run.stdout));
      expect(refused.error?.code, scope).toBe('WORKSPACE_SYMLINK' satisfies CliErrorCode);
    }
    expect(logs.snapshot()).toBe(before);
  }, 90_000);

  it('SEC-15 does not follow a junction inside a workspace folder', async () => {
    const temps = decoyFolder('sec-ops-temps', ['a.tmp', 'deep/b.tmp', 'runtime.log.7']);
    const before = temps.snapshot();
    mkdirSync(join(task.ws, 'logs'), { recursive: true });
    mkdirSync(join(task.ws, 'data'), { recursive: true });
    // the control: one old file of each scope that really is inside, so that a run that deletes nothing fails
    const inside = { 'stale-state': 'data/old.tmp', logs: 'logs/runtime.log.2' } as const;
    const old = new Date(Date.now() - 40 * 86_400_000);
    for (const rel of Object.values(inside)) {
      writeFileSync(join(task.ws, rel), 'old');
      utimesSync(join(task.ws, rel), old, old);
    }
    makeJunction(join(task.ws, 'linked'), temps.dir);
    makeJunction(join(task.ws, 'data', 'linked.tmp'), temps.dir);
    // named like a rotated log, so that the logs scope looks at it
    makeJunction(join(task.ws, 'logs', 'runtime.log.9'), temps.dir);
    for (const scope of ['stale-state', 'logs'] as const) {
      const run = await cli(['cleanup', '--scope', scope, '--yes']);
      expect(run.code, scope).toBe(0);
      expect(run.envelope.data, scope).toMatchObject({
        applied: true,
        count: 1,
        targets: [{ path: inside[scope] }],
        remaining: [],
      });
      expect(existsSync(join(task.ws, inside[scope])), scope).toBe(false);
    }
    expect(temps.snapshot()).toBe(before);
  }, 90_000);

  it('SEC-15 export refuses the Claude home and another workspace, also through a junction', async () => {
    const other = join(task.repo, '.claude', 'monitor', 'tasks', 'other');
    mkdirSync(join(other, 'logs'), { recursive: true });
    mkdirSync(join(task.claudeHome, 'projects'), { recursive: true });
    const aliases = tempRoot('sec-ops-alias');
    makeJunction(join(aliases, 'to-claude'), task.claudeHome);
    makeJunction(join(aliases, 'to-other'), join(other, 'logs'));
    const before = [snapshotTree(task.claudeHome), snapshotTree(other)];
    for (const out of [
      join(task.claudeHome, 'x.ndjson'),
      join(task.claudeHome, 'projects', 'x.ndjson'),
      join(other, 'logs', 'x.ndjson'),
      join(aliases, 'to-claude', 'x.ndjson'),
      join(aliases, 'to-claude', 'projects', 'x.ndjson'),
      join(aliases, 'to-other', 'x.ndjson'),
      join(task.ws, 'logs', '..', '..', 'other', 'logs', 'x.ndjson'),
    ]) {
      const run = await cli(['export', '--out', out]);
      expect(run.code, out).toBe(1);
      expect(run.envelope.error?.code, out).toBe('OUTPUT_PATH_FORBIDDEN' satisfies CliErrorCode);
    }
    expect([snapshotTree(task.claudeHome), snapshotTree(other)]).toEqual(before);
  }, 120_000);

  it('SEC-15 restore refuses an id with separators, a .partial folder and a backup folder that is a junction', async () => {
    const real = await takeBackup();
    const backups = backupsDir();
    const partial = '20200101T000000Z-manual.partial';
    mkdirSync(join(backups, partial), { recursive: true });
    // a second name for the real backup, and a valid backup outside linked in under an id of its own
    const alias = '20200101T000000Z-manual';
    makeJunction(join(backups, alias), join(backups, real));
    const linked = '20200102T000000Z-manual';
    const decoy = linkedBackup('sec-ops-restore', real, linked);
    const before = [snapshotTree(task.ws), decoy.snapshot()];
    for (const id of [
      `../backups/${real}`,
      `..\\backups\\${real}`,
      `${real}/.`,
      `${real}/../${real}`,
      join(backups, real),
      partial,
      alias,
      linked,
      `${real}.`,
      `${real} `,
      'CON',
    ]) {
      const run = await cli(['backup', 'restore', '--id', id, '--yes']);
      expect(run.code, id).toBe(1);
      const refusals: readonly CliErrorCode[] = ['BACKUP_NOT_FOUND', 'WORKSPACE_SYMLINK'];
      expect(refusals, id).toContain(run.envelope.error?.code);
    }
    expect([snapshotTree(task.ws), decoy.snapshot()]).toEqual(before);
  }, 180_000);

  it('SEC-15 cleanup of backups leaves what a linked backup folder points at', async () => {
    const real = await takeBackup();
    const linked = '20200103T000000Z-manual';
    const decoy = linkedBackup('sec-ops-cleanup', real, linked);
    const partial = '20200104T000000Z-manual.partial';
    mkdirSync(join(backupsDir(), partial), { recursive: true });
    const before = decoy.snapshot();
    const run = await cli(['cleanup', '--scope', 'backups', '--keep', '0', '--yes']);
    expect(run.code).toBe(0);
    const data = run.envelope.data as { applied: boolean; count: number; targets: { path: string }[] };
    expect(data.applied).toBe(true);
    expect(data.count).toBeGreaterThanOrEqual(1);
    const targets = data.targets.map((target) => target.path);
    expect(targets).toContain(`data/backups/${real}`);
    expect(targets).not.toContain(`data/backups/${linked}`);
    // the real backup is gone; the link, what it points at and the unfinished folder stay
    expect(existsSync(join(backupsDir(), real))).toBe(false);
    expect(readdirSync(backupsDir())).toEqual(expect.arrayContaining([partial, linked]));
    expect(decoy.snapshot()).toBe(before);
  }, 90_000);
});
