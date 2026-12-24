// The task board across the stack (02 7.11; 03 5.5, 9.2): synthetic transcripts and a chain log go in on one side and the
// board comes out of `GET /api/v3/work-items` of a real instance (workspace, database, runtime, HTTP server). The answers
// parse with the schemas of `@mcs/shared` that the web UI uses, so this is what the board page receives.
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';

import {
  buildInstanceContext,
  createInstanceRuntime,
  defaultSkillDir,
  initWorkspace,
  type InstanceContext,
  type InstanceRuntime,
} from '@mcs/engine';
import { RUNTIME_VERSION, routes, type WorkItem, type WorkItemBoard } from '@mcs/shared';
import {
  TranscriptBuilder,
  allocatePort,
  assertPortClosed,
  buildDemo,
  httpRequest,
  useTempDirs,
  waitFor,
  type DemoLetter,
  type DemoResult,
} from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { createApp, createHttpServer } from '../src/app.ts';
import { readLegacyTask } from '../src/routes/meta.ts';

const makeTemp = useTempDirs();
const LETTERS: readonly DemoLetter[] = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const DEMO_KEYS = [
  'attempt:A',
  'attempt:B',
  'attempt:C',
  'attempt:F',
  'label:build step D',
  'label:build step E',
  'label:build step G',
  'label:build step H',
];

interface Instance {
  readonly demo: DemoResult;
  readonly root: string;
  readonly instanceDir: string;
  ctx: InstanceContext;
  runtime: InstanceRuntime;
}

interface Running extends Instance {
  readonly port: number;
}

const live: { server: Server; run: Running }[] = [];

async function stopInstance(run: Instance): Promise<void> {
  await run.runtime.stop(Date.now() + 5000).catch(() => undefined);
  run.ctx.db.close();
  await run.ctx.logger.close();
}

afterEach(async () => {
  for (const { server, run } of live.splice(0)) {
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => {
        resolve();
      });
    });
    await stopInstance(run);
    await assertPortClosed(run.port);
  }
});

/** A context and a started runtime over the workspace at `instanceDir`, with everything on disk imported. */
async function boot(root: string, instanceDir: string, demo: DemoResult): Promise<Instance> {
  const skill = path.join(root, 'skill');
  const ctx = await buildInstanceContext({
    instanceDir,
    env: { MCS_HOME: path.join(root, 'mcs-home'), CLAUDE_CONFIG_DIR: demo.claudeHome },
    cli: {},
    skillDir: skill,
    runtimeDir: path.join(skill, 'runtime'),
    build: { runtimeVersion: RUNTIME_VERSION, codeStamp: 'abcdef0123' },
  });
  const runtime = createInstanceRuntime(ctx);
  await runtime.start();
  await runtime.ingestUntilIdle({ timeoutMs: 30_000 });
  return { demo, root, instanceDir, ctx, runtime };
}

async function prepare(): Promise<{ root: string; instanceDir: string; demo: DemoResult }> {
  const root = makeTemp('work-items-board').path;
  const skill = path.join(root, 'skill');
  mkdirSync(path.join(skill, 'config'), { recursive: true });
  mkdirSync(path.join(skill, 'runtime'), { recursive: true });
  copyFileSync(path.join(defaultSkillDir(), 'config', 'defaults.json'), path.join(skill, 'config', 'defaults.json'));
  writeFileSync(path.join(skill, 'runtime', 'defaults.json'), '{"schema_version": 1}\n');

  const demo = await buildDemo({ root: path.join(root, 'demo'), nowMs: Date.now() });
  // no child process: nothing to watch, no Docker; the demo config narrows the event window below what the runtime accepts
  const seed = {
    ...Object.fromEntries(Object.entries(demo.configJson).filter(([key]) => key !== 'limits')),
    watched_processes: [],
    docker: false,
  };
  const seedFile = path.join(root, 'seed.config.json');
  writeFileSync(seedFile, `${JSON.stringify(seed, null, 2)}\n`);
  const { ws } = await initWorkspace({ repo: demo.repo, name: 'Demo', slug: 'demo', seedConfig: seedFile });
  return { root, instanceDir: ws.dir, demo };
}

async function serve(instance: Instance): Promise<Running> {
  const port = await allocatePort();
  const app = createApp({
    ctx: instance.ctx,
    port: () => port,
    nudge: () => undefined,
    task: await readLegacyTask(instance.instanceDir),
    runtime: instance.runtime,
  });
  const server = createHttpServer(app, instance.ctx.config.runtime.server.requestTimeoutMs);
  await new Promise<void>((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve();
    });
  });
  const run: Running = { ...instance, port };
  live.push({ server, run });
  return run;
}

async function start(): Promise<Running> {
  const { root, instanceDir, demo } = await prepare();
  return serve(await boot(root, instanceDir, demo));
}

async function board(run: Running): Promise<WorkItemBoard> {
  const reply = await httpRequest(run.port, '/api/v3/work-items');
  expect(reply.status, reply.body).toBe(200);
  return routes.workItemBoard.response.parse(JSON.parse(reply.body));
}

function itemOf(reply: WorkItemBoard, key: string): WorkItem {
  const item = reply.items.find((candidate) => candidate.key === key);
  if (item === undefined) throw new Error(`no item ${key} among ${reply.items.map((i) => i.key).join(', ')}`);
  return item;
}

const keysOf = (reply: WorkItemBoard): string[] => reply.items.map((item) => item.key).sort();

function workItemChanges(run: Instance): number {
  return (
    run.ctx.db.driver.prepare<{ n: number }>("SELECT count(*) AS n FROM changes WHERE kind = 'work_item'").get()?.n ?? 0
  );
}

/** A new session of the demo project whose prompt matches the `STEP=` rule. */
function addSessionFile(demo: DemoResult, step: string): string {
  const sessionId = randomUUID();
  const builder = new TranscriptBuilder({ sessionId, cwd: demo.repo, startMs: Date.now() - 5000 });
  builder.user(`FIXTURE Run STEP=${step}: added while the monitor runs`);
  builder.assistant({ messageId: `msg_${step}`, text: 'FIXTURE done', stop: 'end_turn' });
  builder.write(path.join(demo.projectDir, `${sessionId}.jsonl`));
  return sessionId;
}

describe('the task board of a real instance (02 7.11)', () => {
  it('holds one item per attempt part and one per other label, with the member sessions', async () => {
    const run = await start();
    const reply = await board(run);
    expect(keysOf(reply)).toEqual(DEMO_KEYS);
    for (const letter of LETTERS) {
      const attempt = ['A', 'B', 'C', 'F'].includes(letter);
      const item = itemOf(reply, attempt ? `attempt:${letter}` : `label:build step ${letter}`);
      expect(item.title).toBe(`build step ${letter}`);
      expect(item.source, letter).toBe(attempt ? 'attempts' : 'label');
      expect(item.sessionIds, letter).toEqual([run.demo.sessions[letter].sessionId]);
      expect(item.sessionCount, letter).toBe(1);
      expect(item.evidence, letter).toHaveLength(1);
    }
    // board rule 1: the latest attempt of the part has ended
    expect(itemOf(reply, 'attempt:A')).toMatchObject({ state: 'completed', boardReason: '1' });
    expect(itemOf(reply, 'attempt:B')).toMatchObject({ state: 'failed', boardReason: '1' });

    const a = itemOf(reply, 'attempt:A');
    const detail = await httpRequest(run.port, `/api/v3/work-items/${String(a.id)}`);
    expect(detail.status, detail.body).toBe(200);
    const full = routes.getWorkItem.response.parse(JSON.parse(detail.body));
    expect(full.sessions.map((session) => session.id)).toEqual([run.demo.sessions.A.sessionId]);
    expect(full.sessions[0]?.workItemIds).toEqual([a.id]);
    // one change per item announced it to the open pages
    expect(workItemChanges(run)).toBeGreaterThanOrEqual(DEMO_KEYS.length);
  });

  it('follows the transcripts while it runs', async () => {
    const run = await start();
    const before = await board(run);
    const announced = workItemChanges(run);
    const sessionId = addSessionFile(run.demo, 'Z');
    await run.runtime.ingestUntilIdle({ timeoutMs: 30_000 });

    const after = await board(run);
    expect(keysOf(after)).toEqual([...DEMO_KEYS, 'label:build step Z']);
    expect(itemOf(after, 'label:build step Z').sessionIds).toEqual([sessionId]);
    expect(itemOf(after, 'attempt:A').id).toBe(itemOf(before, 'attempt:A').id);
    expect(workItemChanges(run)).toBeGreaterThan(announced);
  });

  it('follows the chain log: a new attempt part becomes an item without any transcript change', async () => {
    const run = await start();
    const log = path.join(run.demo.repo, 'logs', 'chain.log');
    const stamp = /^\S+ \S+/.exec(readFileSync(log, 'utf8'))?.[0];
    if (stamp === undefined) throw new Error('the demo chain log has no line');
    writeFileSync(log, `${readFileSync(log, 'utf8')}${stamp} STEP Q START attempt 1 model sonnet effort medium\n`);
    await run.runtime.ingestUntilIdle({ timeoutMs: 30_000 });
    // the attempts tick of `ingestUntilIdle` commits its rows itself; the board follows that commit
    await waitFor(async () => (await board(run)).items.some((item) => item.key === 'attempt:Q'), { timeoutMs: 8000 });
    const item = itemOf(await board(run), 'attempt:Q');
    expect(item).toMatchObject({ source: 'attempts', sessionCount: 0, state: 'unknown', usage: null });
  });

  it('takes the declared items of runtime.json at the next start and drops what a declaration claims', async () => {
    const { root, instanceDir, demo } = await prepare();
    const first = await boot(root, instanceDir, demo);
    await stopInstance(first);
    writeFileSync(
      path.join(instanceDir, 'runtime.json'),
      `${JSON.stringify({
        schema_version: 1,
        board: {
          items: [
            { key: 'release', title: 'FIXTURE release', match: { labels: ['build step D', 'build step E'] } },
            { key: 'later', title: 'FIXTURE later', match: { labelPrefix: 'FIXTURE nothing' } },
          ],
        },
      })}\n`,
    );
    const run = await serve(await boot(root, instanceDir, demo));

    const reply = await board(run);
    expect(keysOf(reply)).toEqual(
      ['release', 'later', ...DEMO_KEYS.filter((key) => !key.endsWith(' D') && !key.endsWith(' E'))].sort(),
    );
    expect(itemOf(reply, 'release')).toMatchObject({ source: 'declared', rule: 'W-DECL', sessionCount: 2 });
    expect(itemOf(reply, 'later')).toMatchObject({ sessionCount: 0, state: 'unknown' });
  });
});
