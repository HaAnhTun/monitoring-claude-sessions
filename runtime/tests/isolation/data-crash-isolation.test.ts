// A crash of one instance never touches another (03 19.8, brief 4): DA-T-E-6. A ignores its control channel
// (`MCS_TEST_IGNORE_CONTROL`), so `mcs stop --task a` takes the forced path: it verifies the runtime marker of the process and
// kills it while A's transcript keeps growing. B keeps its process, its health, its rows and its totals, its database passes the
// integrity check, and A comes back from its cursors with every turn counted once. The expected totals come from the turns that
// were written.
import { openSqlite, pidAlive, waitForExit } from '@mcs/engine';
import { allocatePort, assertPortClosed, spawnTracked, waitFor } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import { startOnFreePort, takeOnlyThePortGiven } from './_data.ts';
import {
  GrowingTranscript,
  forward,
  tokenTotals,
  transcriptsFolder,
  watchTranscriptsIn,
  type TokenFour,
} from './_hooks.ts';
import { serverEntryPath, twoWorkspaces, type IsolatedWorkspace } from './_setup.ts';

const SESSION_A = 'a0a0a0a0-0000-4000-8000-00000000000a';
const SESSION_B = 'b0b0b0b0-0000-4000-8000-00000000000b';

/** A transcript of `turns` turns in a watched folder of `ws`. */
async function watched(ws: IsolatedWorkspace, sessionId: string, turns: number): Promise<GrowingTranscript> {
  const dir = transcriptsFolder(ws.env, ws.slug);
  await watchTranscriptsIn(ws, dir);
  await takeOnlyThePortGiven(ws);
  const transcript = new GrowingTranscript(dir, sessionId, forward(dir), Date.now() - 30 * 60_000);
  for (let i = 0; i < turns; i += 1) transcript.turn();
  return transcript;
}

function untilTotals(port: number, expected: TokenFour, what: string): Promise<true> {
  return waitFor(async () => (await tokenTotals(port)).output === expected.output, {
    what,
    timeoutMs: 90_000,
    intervalMs: 200,
  }).then(() => true as const);
}

interface DbState {
  readonly check: string;
  /** What ingestion wrote, row by row; the columns that the passage of time changes are left out. */
  readonly rows: unknown;
  readonly output: number;
}

/** The database file of `ws` as it is on disk, read only (the server may hold it open). */
function databaseOf(ws: Pick<IsolatedWorkspace, 'dbPath'>): DbState {
  const db = openSqlite(ws.dbPath, { readonly: true, fileMustExist: true, timeoutMs: 5000 });
  try {
    const all = (sql: string): unknown[] => db.prepare(sql).all();
    return {
      check: db.prepare<{ quick_check: string }>('PRAGMA quick_check').get()?.quick_check ?? '',
      rows: {
        sessions: all('SELECT session_uid, label, started_at, last_activity_at FROM sessions ORDER BY session_uid'),
        events: all('SELECT id, session_id, kind, ts, byte_offset, byte_length FROM events ORDER BY id'),
        usage: all(
          `SELECT message_key, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens FROM usage
            ORDER BY message_key`,
        ),
        files: all('SELECT path, tail_offset, line_count FROM transcript_files ORDER BY path'),
      },
      output: db.prepare<{ n: number }>('SELECT coalesce(sum(output_tokens), 0) AS n FROM usage').get()?.n ?? -1,
    };
  } finally {
    db.close();
  }
}

describe('crash isolation (DA-T-E-6)', () => {
  it('DA-T-E-6 a forced stop of A during ingestion leaves B as it was, and A recovers with exact totals', async () => {
    const { a, b } = await twoWorkspaces();
    const grownA = await watched(a, SESSION_A, 3);
    const grownB = await watched(b, SESSION_B, 4);
    const runningB = await startOnFreePort(b);
    const portA = await allocatePort();
    // `start` would wait for the control channel that A is told to ignore: the server is run by hand, marker included
    const serverA = spawnTracked(
      process.execPath,
      [
        serverEntryPath(),
        'serve',
        `--mcs-instance=${a.instanceId}`,
        `--instance-dir=${a.dir}`,
        `--port=${String(portA)}`,
      ],
      { env: { ...a.env, MCS_TEST_IGNORE_CONTROL: '1' } },
    );
    await waitFor(async () => (await a.health(portA)).instanceId === a.instanceId && a.readState() !== null, {
      what: 'the server of A to serve',
      timeoutMs: 60_000,
      intervalMs: 100,
    });
    await untilTotals(portA, grownA.expected(), 'the first turns of A');
    await untilTotals(runningB.port, grownB.expected(), 'the turns of B');

    const before = {
      database: databaseOf(b),
      state: b.stateBytes(),
      totals: await tokenTotals(runningB.port),
    };
    expect(before.totals).toEqual(grownB.expected());
    const writtenBeforeStop = grownA.expected().output;

    const stop = { done: false };
    const stopping = a.mcs(['stop', '--task', 'a', '--timeout-ms', '2000']).finally(() => {
      stop.done = true;
    });
    // A keeps reading new turns until it is gone
    await waitFor(
      () => {
        if (stop.done) return true;
        grownA.turn();
        return false;
      },
      { what: 'the forced stop of A', timeoutMs: 120_000, intervalMs: 100 },
    );
    const stopped = await stopping;
    expect(stopped.code, stopped.stderr).toBe(0);
    expect(stopped.stdout.trim()).toMatch(
      new RegExp(`^stopped runtime pid ${String(serverA.pid)} \\(.+\\) \\(forced: .+\\)$`),
    );
    expect(await waitForExit(serverA.pid, 15_000)).toBe(true);
    await assertPortClosed(portA);

    const killed = databaseOf(a);
    expect(killed.check).toBe('ok');
    // the kill fell into the ingestion: turns written after the stop began were already stored
    expect(killed.output).toBeGreaterThan(writtenBeforeStop);

    const expectBAsBefore = async (): Promise<void> => {
      expect(pidAlive(runningB.pid)).toBe(true);
      expect(b.stateBytes()).toEqual(before.state);
      expect(await b.health(runningB.port)).toEqual({ status: 200, instanceId: b.instanceId });
      expect(await tokenTotals(runningB.port)).toEqual(before.totals);
      expect(databaseOf(b)).toEqual(before.database);
    };
    await expectBAsBefore();

    // two turns while A is dead: they are read at the next start
    grownA.turn();
    grownA.turn();
    const restarted = await startOnFreePort(a);
    await untilTotals(restarted.port, grownA.expected(), 'every turn of A after the restart');
    expect(await tokenTotals(restarted.port)).toEqual(grownA.expected());
    await expectBAsBefore();

    const stoppedA = await a.stopRaw();
    expect(stoppedA.code, stoppedA.stderr).toBe(0);
    await runningB.handle.stop();
    for (const [ws, transcript] of [
      [a, grownA],
      [b, grownB],
    ] as const) {
      const state = databaseOf(ws);
      expect(state.check, ws.slug).toBe('ok');
      expect(state.output, ws.slug).toBe(transcript.expected().output);
    }
  }, 420_000);
});
