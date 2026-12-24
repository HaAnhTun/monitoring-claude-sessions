// Search stays inside its instance (01 3.5, brief 4): T-ISO-11 (a word only B can read has no hit on A, and the coverage of A
// counts A's files alone) and T-ISO-12 (a session that exists on disk outside the scope is unknown: resolution goes by the
// instance's own sessions, never by a path). Both instances read folders of one Claude home; a third folder belongs to nobody.
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { routes } from '@mcs/shared';
import { describe, expect, it } from 'vitest';

import { answer, getJson, settled, startOnFreePort, watchOwnFolder, writeSession, writeSubagent } from './_data.ts';
import { transcriptsFolder } from './_hooks.ts';
import { twoWorkspaces, type RunningInstance } from './_setup.ts';

const A1 = 'a1a1a1a1-0000-4000-8000-0000000000a1';
const A2 = 'a2a2a2a2-0000-4000-8000-0000000000a2';
const B1 = 'b1b1b1b1-0000-4000-8000-0000000000b1';
const NOBODY = 'f0f0f0f0-0000-4000-8000-0000000000f1';
const A_MARK = 'AMARK7c1e';
const B_MARK = 'BMARK9d2f';
const NOBODY_MARK = 'OMARK4a8b';

interface Pair {
  readonly a: RunningInstance;
  readonly b: RunningInstance;
  /** The transcript files of A, as written. */
  readonly filesOfA: readonly string[];
}

function session(dir: string, id: string, mark: string): string {
  writeSession(dir, id, (b) => {
    b.user('JOB=alpha FIXTURE prompt');
    answer(b, `msg_${id.slice(0, 8)}_1`, `FIXTURE ${mark} reply`);
  });
  return join(dir, `${id}.jsonl`);
}

async function startedPair(): Promise<Pair> {
  const { a, b } = await twoWorkspaces();
  const dirA = await watchOwnFolder(a);
  const dirB = await watchOwnFolder(b);
  const nobody = transcriptsFolder(a.env, 'other');
  mkdirSync(nobody, { recursive: true });
  const filesOfA = [session(dirA, A1, A_MARK), session(dirA, A2, A_MARK)];
  writeSubagent(dirA, A1, 'aaaaaaaaaaaaaaaaa', (s) => {
    s.user('FIXTURE agent prompt');
    answer(s, 'msg_a1_agent', `FIXTURE ${A_MARK} agent reply`);
  });
  filesOfA.push(join(dirA, A1, 'subagents', 'agent-aaaaaaaaaaaaaaaaa.jsonl'));
  session(dirB, B1, B_MARK);
  session(nobody, NOBODY, NOBODY_MARK);
  const running = { a: await startOnFreePort(a), b: await startOnFreePort(b), filesOfA };
  await settled(running.a.port, [A1, A2]);
  await settled(running.b.port, [B1]);
  return running;
}

async function search(port: number, query: string) {
  const reply = await getJson(port, `/api/v3/search/transcripts?range=all&${query}`);
  expect(reply.status, query).toBe(200);
  return routes.searchTranscripts.response.parse(reply.body);
}

describe('search isolation (T-ISO-11, T-ISO-12)', () => {
  it('T-ISO-11 a word only B can read has no hit on A, and the coverage of A counts the files of A alone', async () => {
    const { a, b, filesOfA } = await startedPair();
    const bytesOfA = filesOfA.reduce((total, file) => total + statSync(file).size, 0);

    const foreign = await search(a.port, `q=${B_MARK}`);
    expect(foreign.matches).toEqual([]);
    expect(foreign.coverage).toMatchObject({
      filesInScope: filesOfA.length,
      filesScanned: filesOfA.length,
      bytesInScope: bytesOfA,
      filesMissing: 0,
      filesUnreadable: 0,
      complete: true,
    });
    expect((await search(a.port, `q=${NOBODY_MARK}`)).matches).toEqual([]);
    expect((await search(b.port, `q=${NOBODY_MARK}`)).matches).toEqual([]);

    // both searches do find what their own instance holds
    const ownA = await search(a.port, `q=${A_MARK}`);
    expect(new Set(ownA.matches.map((match) => match.sessionId))).toEqual(new Set([A1, A2]));
    const ownB = await search(b.port, `q=${B_MARK}`);
    expect(ownB.matches.map((match) => match.sessionId)).toEqual([B1]);
    // a word every transcript of the Claude home has: A answers with its own sessions only
    const common = await search(a.port, 'q=FIXTURE');
    expect(common.matches.length).toBeGreaterThan(0);
    expect(common.matches.filter((match) => match.sessionId !== A1 && match.sessionId !== A2)).toEqual([]);
  }, 300_000);

  it('T-ISO-12 a session id that exists on disk outside the scope is unknown to every text route of A and to its CLI', async () => {
    const { a, filesOfA } = await startedPair();
    for (const id of [B1, NOBODY]) {
      for (const path of [
        `/api/v3/sessions/${id}`,
        `/api/v3/sessions/${id}/transcript`,
        `/api/v3/sessions/${id}/transcript/locate?i=0`,
        `/api/v3/sessions/${id}/timeline`,
        `/api/v3/search/transcript?session=${id}&q=FIXTURE`,
      ]) {
        const reply = await getJson(a.port, path);
        expect(reply.status, path).toBe(404);
        expect(reply.text, path).toContain('session_not_found');
      }
      const narrowed = await search(a.port, `q=FIXTURE&session=${id}`);
      expect(narrowed.matches, id).toEqual([]);
      expect(narrowed.coverage.filesInScope, id).toBe(0);

      const shown = await a.mcs(['sessions', 'show', '--task', 'a', '--session', id, '--include-text', '--json']);
      expect(shown.code, id).toBe(1);
      expect(shown.stdout, id).toContain('"NOT_FOUND"');
    }
    // an id is an id: a path in its place names no file
    for (const path of [
      `/api/v3/sessions/..%2FFIXTURE-project-b%2F${B1}/transcript`,
      `/api/v3/search/transcript?session=..%2FFIXTURE-project-b%2F${B1}&q=FIXTURE`,
    ]) {
      const reply = await getJson(a.port, path);
      expect([400, 404], path).toContain(reply.status);
      expect(reply.text, path).not.toContain(B_MARK);
    }
    expect((await search(a.port, 'q=FIXTURE')).coverage.filesInScope).toBe(filesOfA.length);
  }, 300_000);
});
