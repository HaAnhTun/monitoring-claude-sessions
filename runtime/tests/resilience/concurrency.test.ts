// Writers and readers at the same time (05 4.9), against a served instance: eight hook handler processes append to the spool
// while the server drains it, and the CLI and a read-only database connection read while the server writes. No line is lost
// or torn, and every answer is one consistent state.
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setImmediate as yieldToLoop } from 'node:timers/promises';

import { openSqlite } from '@mcs/engine';
import { CliEnvelopeSchema, StateFileSchema } from '@mcs/shared';
import { allocatePort, httpRequest, runCli, waitFor } from '@mcs/testkit';
import { afterEach, describe, expect, it } from 'vitest';

import { SLUG, createRig, fire, session, spoolLines, transcriptPath, turn, type Rig } from './_rig.ts';

const SESSION = 'a0000000-0000-4000-8000-000000000008';
const HANDLERS = 8;
const ROUNDS = 5;

/** `mcs stop` of every server a test started: registered before the start, so a failing test leaves none behind. */
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/**
 * A served instance and the port it really listens on. Test runs of other worktrees share the port range, and `start` moves
 * to the next port when the one it was given has just been taken, so the port is the one of `state.json` (the testkit's
 * `startInstance` asks the given port, which may then be another run's server).
 */
async function serve(purpose: string): Promise<{ rig: Rig; port: number; stop: () => Promise<void> }> {
  const wanted = await allocatePort();
  const rig = await createRig(purpose, { port: wanted, hooks: true });
  const mcs = async (args: readonly string[]): Promise<void> => {
    const run = await runCli([...args, '--task', SLUG, '--repo', rig.repo], {
      mcsHome: rig.mcsHome,
      env: rig.env,
      cwd: rig.root,
    });
    expect(run.code, run.stderr).toBe(0);
  };
  const stop = (): Promise<void> => mcs(['stop']);
  stops.push(stop);
  await mcs(['start', '--port', String(wanted)]);
  const { port } = StateFileSchema.parse(JSON.parse(readFileSync(path.join(rig.dir, 'state.json'), 'utf8')));
  return { rig, port, stop };
}

function query<T>(rig: Rig, sql: string): T[] {
  const db = openSqlite(rig.dbPath, { readonly: true, fileMustExist: true, timeoutMs: 5000 });
  try {
    return db.prepare<T>(sql).all();
  } finally {
    db.close();
  }
}

const countOf = (rig: Rig, sql: string): number => query<{ n: number }>(rig, sql)[0]?.n ?? -1;

describe('eight hook handlers appending while the server drains', () => {
  it('lose no line and tear none', async () => {
    const { rig, stop } = await serve('concurrency-append');
    const sent = HANDLERS * ROUNDS;
    for (let round = 0; round < ROUNDS; round += 1) {
      await Promise.all(
        Array.from({ length: HANDLERS }, (_, i) =>
          fire(rig, SESSION, ['Notification', { message: `FIXTURE note ${String(round)}-${String(i)}` }]),
        ),
      );
    }
    await waitFor(() => countOf(rig, 'SELECT count(*) AS n FROM events WHERE event_uid IS NOT NULL') === sent, {
      what: `${String(sent)} events`,
      timeoutMs: 60_000,
      intervalMs: 200,
    });
    const lines = spoolLines(rig);
    expect(lines).toHaveLength(sent);
    expect(new Set(lines.map((line) => (JSON.parse(line) as { event_uid: string }).event_uid)).size).toBe(sent);
    expect(countOf(rig, 'SELECT count(DISTINCT event_uid) AS n FROM events WHERE event_uid IS NOT NULL')).toBe(sent);
    expect(countOf(rig, "SELECT count(*) AS n FROM ingest_errors WHERE source = 'spool'")).toBe(0);
    await stop();
  }, 180_000);
});

/** A field is null while nothing has been counted. */
interface Usage {
  readonly input: number | null;
  readonly output: number | null;
  readonly cacheRead: number | null;
  readonly cacheCreation: number | null;
}

/** `mcs usage --json`: the totals and the sum of the rows of one answer. */
async function cliUsage(rig: Rig): Promise<{ totals: Usage; rows: Usage[] }> {
  const run = await runCli(['usage', '--task', SLUG, '--repo', rig.repo, '--by', 'session', '--json'], {
    mcsHome: rig.mcsHome,
    env: rig.env,
    cwd: rig.root,
  });
  expect(run.code, run.stderr).toBe(0);
  const data = CliEnvelopeSchema.parse(JSON.parse(run.stdout)).data as {
    report: { totals: { usage: Usage }; rows: { usage: Usage }[] };
  };
  return { totals: data.report.totals.usage, rows: data.report.rows.map((row) => row.usage) };
}

const TURNS = 1500;
const BATCH = 5;

describe('readers while the server writes', () => {
  it('a read-only CLI call and a read-only connection answer one consistent state each time', async () => {
    const { rig, port, stop } = await serve('concurrency-read');
    const b = session(rig, SESSION, { startMs: Date.now() - (TURNS * 2 + 60) * 1000 });
    for (let n = 0; n < TURNS; n += 1) turn(b, `msg_fixture_${String(n)}`);
    const lines = b.lines().map((line) => `${line}\n`);
    const file = transcriptPath(rig, SESSION);
    let written = 0;
    const grow = (turnsMore: number): void => {
      const next = lines.slice(written, written + 2 * turnsMore);
      appendFileSync(file, next.join(''));
      written += next.length;
    };
    grow(50);
    await waitFor(async () => ((await cliUsage(rig)).totals.input ?? 0) > 0, {
      what: 'the server to have counted the first turns',
      timeoutMs: 60_000,
      intervalMs: 100,
    });

    const seen: number[] = [];
    for (let round = 0; round < 4; round += 1) {
      const call = { answered: false };
      const reading = cliUsage(rig).finally(() => {
        call.answered = true;
      });
      // a failure of the loop below must be the failure of the test, not an unhandled rejection of this call
      reading.catch(() => undefined);
      // the file grows while the call runs; an HTTP round trip paces the writer
      while (!call.answered) {
        grow(BATCH);
        await httpRequest(port, '/api/v3/health');
        const [now] = query<{ messages: number; rollup: number }>(
          rig,
          `SELECT (SELECT coalesce(sum(input_tokens), 0) FROM usage) AS messages,
                  (SELECT coalesce(sum(tok_input), 0) FROM sessions) AS rollup`,
        );
        expect(now?.rollup).toBe(now?.messages);
        await yieldToLoop();
      }
      const { totals, rows } = await reading;
      const messages = (totals.input ?? 0) / 10;
      expect(Number.isInteger(messages)).toBe(true);
      expect(totals).toMatchObject({ output: 20 * messages, cacheRead: 100 * messages, cacheCreation: 5 * messages });
      expect(rows.reduce((sum, row) => sum + (row.input ?? 0), 0)).toBe(totals.input ?? 0);
      seen.push(messages);
    }
    expect(seen).toEqual([...seen].sort((a, c) => a - c));

    grow(TURNS);
    await waitFor(async () => (await cliUsage(rig)).totals.input === 10 * TURNS, {
      what: 'every turn counted',
      timeoutMs: 90_000,
      intervalMs: 250,
    });
    await stop();
  }, 240_000);
});
