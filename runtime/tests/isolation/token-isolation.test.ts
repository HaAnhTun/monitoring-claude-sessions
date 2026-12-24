// Token totals stay inside their instance (01 3.5, brief 4): T-ISO-09 (the API and the CLI of two running instances) and
// T-ISO-10 (the database of each). A reads the sessions X and Z, B reads Y and Z, each from a folder of its own below one
// Claude home; Z was resumed, so a second file of both folders repeats its messages. Every message has a usage of its own, so a
// foreign or a repeated message changes the totals. The expected totals come from the builders, never from the monitor.
import { openSqlite } from '@mcs/engine';
import { ROUTE_IDS, UsageResultSchema, routes } from '@mcs/shared';
import type { TranscriptBuilder } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { answer, expectedUsage, getJson, settled, startOnFreePort, watchOwnFolder, writeSession } from './_data.ts';
import { tokenTotals, type TokenFour } from './_hooks.ts';
import { twoWorkspaces, type RunningInstance } from './_setup.ts';

const X = 'c0c0c0c0-0000-4000-8000-0000000000c1';
const Y = 'd0d0d0d0-0000-4000-8000-0000000000d1';
const Z = 'e0e0e0e0-0000-4000-8000-0000000000e1';
const Z_RESUMED = 'e0e0e0e0-0000-4000-8000-0000000000e2';

/** A usage that no sum of other usages of this file repeats. */
function usage(n: number): {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
} {
  return {
    input_tokens: n,
    output_tokens: n * 3,
    cache_read_input_tokens: n * 7,
    cache_creation_input_tokens: n * 11,
  };
}

function own(dir: string, id: string, base: number): TranscriptBuilder {
  return writeSession(dir, id, (b) => {
    b.user('JOB=alpha FIXTURE prompt');
    answer(b, `msg_${id.slice(0, 8)}_1`, 'FIXTURE reply', usage(base));
    answer(b, `msg_${id.slice(0, 8)}_2`, 'FIXTURE reply', usage(base * 2));
  });
}

/** The session both folders hold, and its resumed copy: the copied messages keep their ids, one message is new. */
function shared(dir: string): readonly [TranscriptBuilder, TranscriptBuilder] {
  const history = (b: TranscriptBuilder): void => {
    b.user('JOB=shared FIXTURE prompt');
    answer(b, 'msg_shared_1', 'FIXTURE reply', usage(10_000));
    answer(b, 'msg_shared_2', 'FIXTURE reply', usage(20_000));
  };
  const original = writeSession(dir, Z, history);
  const resumed = writeSession(dir, Z_RESUMED, (b) => {
    history(b);
    b.user('FIXTURE resumed prompt');
    answer(b, 'msg_shared_resumed', 'FIXTURE reply', usage(40_000));
  });
  return [original, resumed];
}

interface Side {
  readonly instance: RunningInstance;
  readonly sessions: readonly string[];
  readonly foreign: string;
  readonly expected: TokenFour;
}

async function startedPair(): Promise<readonly [Side, Side]> {
  const { a, b } = await twoWorkspaces();
  const dirA = await watchOwnFolder(a);
  const dirB = await watchOwnFolder(b);
  const x = own(dirA, X, 100);
  const y = own(dirB, Y, 1_000_000);
  const expectedA = expectedUsage(x, ...shared(dirA));
  const expectedB = expectedUsage(y, ...shared(dirB));
  const sideA = { sessions: [X, Z, Z_RESUMED], foreign: Y, expected: expectedA };
  const sideB = { sessions: [Y, Z, Z_RESUMED], foreign: X, expected: expectedB };
  const runningA = await startOnFreePort(a);
  const runningB = await startOnFreePort(b);
  await settled(runningA.port, sideA.sessions);
  await settled(runningB.port, sideB.sessions);
  return [
    { instance: runningA, ...sideA },
    { instance: runningB, ...sideB },
  ];
}

const sum = (rows: readonly TokenFour[]): TokenFour =>
  rows.reduce(
    (total, row) => ({
      input: total.input + row.input,
      output: total.output + row.output,
      cacheRead: total.cacheRead + row.cacheRead,
      cacheCreation: total.cacheCreation + row.cacheCreation,
    }),
    { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
  );

function fourOf(value: {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheCreation: number | null;
}): TokenFour {
  return {
    input: value.input ?? 0,
    output: value.output ?? 0,
    cacheRead: value.cacheRead ?? 0,
    cacheCreation: value.cacheCreation ?? 0,
  };
}

async function usageReport(port: number, query: string) {
  const reply = await getJson(port, `/api/v3/analytics/usage?range=all&${query}`);
  expect(reply.status, query).toBe(200);
  return routes.analyticsUsage.response.parse(reply.body);
}

describe('token isolation (T-ISO-09, T-ISO-10)', () => {
  it("T-ISO-09 the usage of A is exactly that of A's sessions and B's that of B's; a resumed copy counts once in each", async () => {
    const [a, b] = await startedPair();
    expect(a.expected).not.toEqual(b.expected);
    for (const side of [a, b]) {
      const { port, slug } = side.instance;
      expect(await tokenTotals(port), slug).toEqual(side.expected);

      const bySession = await usageReport(port, 'groupBy=session&limit=500');
      expect(
        bySession.rows.every((row) => side.sessions.includes(row.key)),
        slug,
      ).toBe(true);
      expect(sum(bySession.rows.map((row) => fourOf(row.usage))), slug).toEqual(side.expected);
      for (const by of ['model', 'project', 'agent']) {
        const report = await usageReport(port, `groupBy=${by}&limit=500`);
        expect(fourOf(report.totals.usage), `${slug} by ${by}`).toEqual(side.expected);
      }
      const series = routes.analyticsSeries.response.parse(
        (await getJson(port, '/api/v3/analytics/series?range=all')).body,
      );
      expect(sum(series.points), `${slug} series`).toEqual(side.expected);

      // the other instance's session is no part of this one, even when it is asked for by id
      const foreign = await usageReport(port, `groupBy=session&session=${side.foreign}`);
      expect(foreign.rows, slug).toEqual([]);
      expect(fourOf(foreign.totals.usage), slug).toEqual(sum([]));

      const cli = await side.instance.mcs(['usage', '--task', slug, '--by', 'model', '--since', 'all', '--json']);
      expect(cli.code, cli.stderr).toBe(0);
      const data = UsageResultSchema.parse((JSON.parse(cli.stdout) as { data: unknown }).data);
      if (data.by !== 'model') throw new Error('usage --by model answered another grouping');
      expect(fourOf(data.report.totals.usage), `${slug} cli`).toEqual(side.expected);
    }

    // no route adds instances together, and none takes another instance as a parameter
    expect(ROUTE_IDS.filter((id) => routes[id].path.includes('instances'))).toEqual([]);
    expect((await getJson(a.instance.port, '/api/v3/instances')).status).toBe(404);
    const named = await getJson(
      a.instance.port,
      `/api/v3/analytics/usage?range=all&instanceId=${b.instance.instanceId}`,
    );
    expect(named.status).toBe(400);
  }, 300_000);

  it("T-ISO-10 the database of each instance holds the usage of its own sessions and of no other instance's", async () => {
    const sides = await startedPair();
    for (const side of sides) await side.instance.handle.stop();
    for (const side of sides) {
      const db = openSqlite(side.instance.dbPath, { readonly: true, fileMustExist: true, timeoutMs: 5000 });
      try {
        const rows = db
          .prepare<{ uid: string } & TokenFour>(
            `SELECT s.session_uid AS uid, u.input_tokens AS input, u.output_tokens AS output,
                    u.cache_read_tokens AS cacheRead, u.cache_creation_tokens AS cacheCreation
               FROM usage u JOIN sessions s ON s.id = u.session_id`,
          )
          .all();
        expect(
          rows.every((row) => side.sessions.includes(row.uid)),
          side.instance.slug,
        ).toBe(true);
        expect(sum(rows), side.instance.slug).toEqual(side.expected);
        const known = db.prepare<{ uid: string }>('SELECT session_uid AS uid FROM sessions').all();
        expect(known.map((row) => row.uid).sort(), side.instance.slug).toEqual([...side.sessions].sort());
      } finally {
        db.close();
      }
    }
  }, 300_000);
});
