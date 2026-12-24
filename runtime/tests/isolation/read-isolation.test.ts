// Reads stay inside their instance (01 3.5, brief 4): T-ISO-03 (the API and the event stream) and T-ISO-04 (the CLI). Two real
// instances read two transcripts folders below one Claude home and share their rule labels, so only the scope keeps them apart.
// Every word that exists for B alone carries one marker; the expectation is that A never says it, with the same requests
// showing it on B.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { routes } from '@mcs/shared';
import { readSse, type TranscriptBuilder } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import {
  MAY_REFUSE,
  answer,
  found,
  getJson,
  headSeq,
  pathsOfKind,
  routePlan,
  settled,
  startOnFreePort,
  watchOwnFolder,
  writeSession,
  writeSubagent,
  type RouteIds,
} from './_data.ts';
import { twoWorkspaces, type RunningInstance } from './_setup.ts';

const A1 = 'a1a1a1a1-0000-4000-8000-0000000000a1';
const A2 = 'a2a2a2a2-0000-4000-8000-0000000000a2';
const B1 = 'b1b1b1b1-0000-4000-8000-0000000000b1';
const B2 = 'b2b2b2b2-0000-4000-8000-0000000000b2';
const AGENT_A = 'aaaaaaaaaaaaaaaaa';
const AGENT_B = 'bbbbbbbbbbbbbbbbb';
const A_MARK = 'AMARK7c1e';
const B_MARK = 'BMARK9d2f';

interface Side {
  readonly dir: string;
  /** The builder of the first session, to append to it while the instance runs. */
  readonly first: TranscriptBuilder;
}

function fixtures(dir: string, ids: readonly [string, string], agentId: string, mark: string): Side {
  const [one, two] = ids;
  const first = writeSession(dir, one, (b) => {
    b.user(`JOB=alpha FIXTURE ${mark} prompt`);
    b.raw({ type: 'custom-title', sessionId: one, customTitle: `FIXTURE ${mark} title` });
    const call = b.toolUse('Bash', { command: `echo ${mark}-command` }, { messageId: `msg_${one.slice(0, 8)}_tool` });
    b.toolResult(call, { content: `FIXTURE ${mark} tool output`, isError: true });
    answer(b, `msg_${one.slice(0, 8)}_1`, `FIXTURE ${mark} reply`);
    // a line that is not JSON: the ingestion errors of the instance name it
    b.invalidLine(`${mark} is not a record`);
  });
  writeSubagent(dir, one, agentId, (b) => {
    b.user(`FIXTURE ${mark} agent prompt`);
    answer(b, `msg_${one.slice(0, 8)}_agent`, `FIXTURE ${mark} agent reply`);
  });
  writeSession(dir, two, (b) => {
    b.user('JOB=beta FIXTURE prompt');
    answer(b, `msg_${two.slice(0, 8)}_1`, `FIXTURE ${mark} second reply`);
  });
  return { dir, first };
}

interface Pair {
  readonly a: RunningInstance;
  readonly b: RunningInstance;
  readonly sideA: Side;
  readonly sideB: Side;
}

async function startedPair(): Promise<Pair> {
  const { a, b } = await twoWorkspaces();
  const sideA = fixtures(await watchOwnFolder(a), [A1, A2], AGENT_A, A_MARK);
  const sideB = fixtures(await watchOwnFolder(b), [B1, B2], AGENT_B, B_MARK);
  const running = { a: await startOnFreePort(a), b: await startOnFreePort(b) };
  await settled(running.a.port, [A1, A2]);
  await settled(running.b.port, [B1, B2]);
  return { ...running, sideA, sideB };
}

/** Everything that only B has: its ids, its marker words, its folder and its instance id. */
function needlesOfB(b: RunningInstance): string[] {
  return [B1, B2, AGENT_B, B_MARK, 'FIXTURE-project-b', b.instanceId];
}

/** The ids of A that the routes with a path parameter need. */
async function idsOf(port: number, sessionId: string, agentId: string): Promise<RouteIds> {
  const events = routes.listEvents.response.parse((await getJson(port, '/api/v3/events?limit=1')).body);
  const board = routes.workItemBoard.response.parse((await getJson(port, '/api/v3/work-items')).body);
  const eventId = events.items[0]?.id;
  // a task with no declared work item has an empty board: the detail route then answers 404 for any id
  const workItemId = board.items[0]?.id ?? 1;
  if (eventId === undefined) throw new Error('A has no event');
  return { sessionId, agentId, eventId, workItemId };
}

function errorCodeOf(body: unknown): unknown {
  return typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'object'
    ? (body.error as { code?: unknown } | null)?.code
    : undefined;
}

describe('read isolation (T-ISO-03, T-ISO-04)', () => {
  it("T-ISO-03 no route and no stream frame of A carries an id or a word of B; B's ids are unknown on A", async () => {
    const { a, b, sideA, sideB } = await startedPair();
    expect(a.instanceId).not.toBe(b.instanceId);
    const ids = await idsOf(a.port, A1, AGENT_A);
    const needles = needlesOfB(b);

    const plan = routePlan(ids);
    for (const { route, path } of [...pathsOfKind(plan, 'metadata'), ...pathsOfKind(plan, 'text')]) {
      const reply = await getJson(a.port, path);
      // a silent refusal would carry nothing of anybody: every route of A's own ids must really answer
      if (!MAY_REFUSE.has(route)) expect(reply.status, `${route} ${path}`).toBe(200);
      expect(found(reply.text, needles), `${route} ${path}`).toEqual([]);
    }
    for (const { route, path } of pathsOfKind(plan, 'user')) {
      expect((await getJson(a.port, path)).status, `${route} is not mounted on a task`).toBe(404);
    }

    // the same requests do carry B's words on B, so their absence on A is not an empty answer
    const listOnB = await getJson(b.port, '/api/v3/sessions?limit=200&range=all');
    expect(found(listOnB.text, [B1, B2])).toEqual([B1, B2]);
    // B's words are in its metadata (tool summaries) and in its transcript
    const toolsOnB = await getJson(b.port, `/api/v3/sessions/${B1}/tool-calls`);
    expect(toolsOnB.text).toContain(`${B_MARK}-command`);
    const transcriptOnB = await getJson(b.port, `/api/v3/sessions/${B1}/transcript`);
    expect(transcriptOnB.text).toContain(`${B_MARK} reply`);

    // B's session and agent on A
    const foreign = routePlan({ ...ids, sessionId: B1 });
    const scoped = [...pathsOfKind(foreign, 'metadata'), ...pathsOfKind(foreign, 'text')].filter(({ path }) =>
      path.includes(B1),
    );
    expect(scoped.length).toBeGreaterThanOrEqual(10);
    for (const { route, path } of scoped) {
      const reply = await getJson(a.port, path);
      if (route === 'listToolCalls') {
        // here the session is a list filter, not a resource: the answer is an empty page
        expect(reply.status, route).toBe(200);
        expect(routes.listToolCalls.response.parse(reply.body).items, route).toEqual([]);
        continue;
      }
      expect(reply.status, `${route} ${path}`).toBe(404);
      expect(errorCodeOf(reply.body), `${route} ${path}`).toBe(
        route === 'explainCompletion' ? 'completion_target_not_found' : 'session_not_found',
      );
      // the answer may repeat the id that was asked for, never anything that was read
      expect(found(reply.text, [B_MARK, 'FIXTURE-project-b', b.instanceId]), route).toEqual([]);
    }
    const agent = await getJson(a.port, `/api/v3/sessions/${A1}/transcript?agent=${AGENT_B}`);
    expect([agent.status, errorCodeOf(agent.body)]).toEqual([404, 'agent_not_found']);

    // the stream: both instances record new changes, A replays only its own
    const since = await headSeq(a.port);
    const sinceB = await headSeq(b.port);
    for (const side of [sideA, sideB]) {
      const written = side.first.lines().length;
      side.first.user('FIXTURE one more prompt');
      answer(side.first, `msg_more_${side === sideA ? 'a' : 'b'}`, 'FIXTURE one more reply');
      side.first.appendTo(join(side.dir, `${side === sideA ? A1 : B1}.jsonl`), written);
    }
    await settled(a.port, [A1, A2]);
    await settled(b.port, [B1, B2]);
    const framesA = await readSse(a.port, `/api/v3/stream?since=${String(since)}`, {
      maxEvents: 500,
      timeoutMs: 3000,
    });
    const framesB = await readSse(b.port, `/api/v3/stream?since=${String(sinceB)}`, {
      maxEvents: 500,
      timeoutMs: 3000,
    });
    const textA = JSON.stringify(framesA);
    expect(textA).toContain(A1);
    expect(JSON.stringify(framesB)).toContain(B1);
    expect(found(textA, needles)).toEqual([]);
  }, 300_000);

  it('T-ISO-04 no command of task a prints or writes an id or a word of b, and a session of b is unknown to it', async () => {
    const { a, b } = await startedPair();
    const needles = needlesOfB(b);
    const out = join(a.repo, '..', 'out');
    const exported = `${out}-export.ndjson`;
    const diagnostics = `${out}-diagnostics.json`;
    const commands: readonly (readonly string[])[] = [
      ['inspect', '--task', 'a'],
      ['inspect', '--task', 'a', '--json'],
      ['status', '--task', 'a', '--json'],
      ['sessions', 'list', '--task', 'a', '--all', '--limit', '200'],
      ['sessions', 'list', '--task', 'a', '--all', '--json'],
      ['sessions', 'show', '--task', 'a', '--session', A1, '--include-text', '--events', '50', '--json'],
      ['usage', '--task', 'a', '--by', 'session', '--since', 'all', '--json'],
      ['usage', '--task', 'a', '--by', 'tool', '--since', 'all'],
      ['errors', '--task', 'a', '--json'],
      ['export', '--task', 'a', '--out', exported, '--include-content'],
      ['diagnostics', '--task', 'a', '--out', diagnostics],
    ];
    const printed: string[] = [];
    for (const args of commands) {
      const run = await a.mcs(args);
      expect(run.code, `${args.join(' ')}: ${run.stderr}`).toBe(0);
      const text = `${run.stdout}\n${run.stderr}`;
      expect(found(text, needles), args.join(' ')).toEqual([]);
      printed.push(text);
    }
    // the commands did read A
    expect(printed.join('\n')).toContain(A_MARK);
    const file = readFileSync(exported, 'utf8');
    expect(file).toContain(`${A_MARK} reply`);
    expect(found(file, needles), 'export').toEqual([]);
    expect(found(readFileSync(diagnostics, 'utf8'), needles), 'diagnostics').toEqual([]);

    const onB = await b.mcs(['sessions', 'show', '--task', 'b', '--session', B1, '--include-text', '--events', '50']);
    expect(found(onB.stdout, [B1, B_MARK])).toEqual([B1, B_MARK]);

    const foreign = await a.mcs(['sessions', 'show', '--task', 'a', '--session', B1, '--json']);
    expect(foreign.code).toBe(1);
    expect(foreign.stdout).toContain('"NOT_FOUND"');
    expect(found(`${foreign.stdout}${foreign.stderr}`, [B_MARK, 'FIXTURE-project-b'])).toEqual([]);
  }, 300_000);
});
