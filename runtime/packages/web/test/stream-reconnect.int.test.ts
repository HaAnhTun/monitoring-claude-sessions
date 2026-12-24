// The stream client of the web against `/api/v3/stream` of a real instance (CAW-173, 04 5.6, 03 9.2): every seq once, a cut
// connection resumed with `since` and the epoch, a restarted server, a burst above the client's queue and a cursor that is
// too old. The client runs on a `fetch` event source (`helpers/node-event-source.ts`) and on timers the test fires itself:
// a flush window ends when the test says so, and nothing here waits for a delay.
import { join } from 'node:path';

import { routes, type InstanceInfo, type StreamChange } from '@mcs/shared';
import { TranscriptBuilder, killAllTracked, waitFor } from '@mcs/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  DEFAULT_MAX_QUEUE,
  FLUSH_MS,
  createStreamClient,
  type EpochInfo,
  type ResyncReason,
  type StreamClient,
} from '../src/stream/stream-client.ts';
import { startDemoInstance, type DemoInstance } from './helpers/instance.ts';
import { createNodeEventSource, type NodeEventSource } from './helpers/node-event-source.ts';

const WAIT_MS = 60_000;
/** More than the server replays (`maxReplay` of 03 9.2), so that an old cursor is too old afterwards. */
const BEYOND_REPLAY = 2000;
const SESSIONS_PER_BURST = 400;

let task: DemoInstance;
const started: DemoInstance[] = [];
const clients: StreamClient[] = [];
let written = 0;

beforeAll(async () => {
  task = await startDemoInstance();
  started.push(task);
}, 180_000);

afterEach(() => {
  for (const client of clients.splice(0)) client.stop();
});

afterAll(async () => {
  try {
    for (const instance of started.splice(0)) await instance.stop();
  } finally {
    await killAllTracked();
  }
}, 120_000);

const instanceInfo = (): Promise<InstanceInfo> =>
  task.api.get('instance', routes.instance.path, routes.instance.response);

/** The timers of one client: none fires by itself. `flush()` ends the open flush window, when there is one. */
function manualTimers() {
  let next = 0;
  const pending = new Map<number, { fn: () => void; ms: number }>();
  return {
    setTimer: (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
      next += 1;
      pending.set(next, { fn, ms });
      return next as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (handle: ReturnType<typeof setTimeout>): void => {
      pending.delete(handle as unknown as number);
    },
    flush: (): void => {
      for (const [handle, timer] of [...pending]) {
        if (timer.ms !== FLUSH_MS) continue;
        pending.delete(handle);
        timer.fn();
      }
    },
  };
}

async function connect(start?: { readonly seq: number }) {
  const info = await instanceInfo();
  const sources: NodeEventSource[] = [];
  const changes: StreamChange[] = [];
  const resyncs: ResyncReason[] = [];
  const epochs: EpochInfo[] = [];
  const timers = manualTimers();
  const client = createStreamClient({
    url: `${task.baseUrl}${routes.stream.path}`,
    expectedInstanceId: info.instanceId,
    expectedEpoch: info.epoch,
    startSeq: start?.seq ?? info.headSeq,
    heartbeatMs: info.heartbeatMs,
    esFactory: (url) => {
      const source = createNodeEventSource(url);
      sources.push(source);
      return source;
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    requestFrame: null,
    cancelFrame: null,
    windowTarget: null,
    onBatch: (batch) => changes.push(...batch),
    onResync: (reason) => resyncs.push(reason),
    onInstanceChanged: () => {
      throw new Error('the instance id changed');
    },
    onEpochChanged: (change) => epochs.push(change),
  });
  clients.push(client);
  client.start();
  await waitFor(() => client.snapshot().instanceId !== null, { what: 'the hello frame', timeoutMs: WAIT_MS });

  const source = (index: number): NodeEventSource => {
    const found = sources[index];
    if (found === undefined) throw new Error(`there is no connection number ${String(index)}`);
    return found;
  };
  /** Waits for a condition, ending every flush window meanwhile. */
  const until = async (what: string, done: () => boolean): Promise<void> => {
    await waitFor(
      () => {
        timers.flush();
        return done();
      },
      { what, timeoutMs: WAIT_MS },
    );
  };
  return { info, client, sources, source, changes, resyncs, epochs, timers, until };
}

/** The seqs of the change frames of the connections, in the order of the wire. */
const wireSeqs = (sources: readonly NodeEventSource[]): number[] =>
  sources.flatMap((s) => s.frames.filter((frame) => frame.event === 'change').map((frame) => Number(frame.id)));

const consecutive = (from: number, count: number): number[] => Array.from({ length: count }, (_, i) => from + i);

/** Appends one finished turn to the demo session D, as Claude Code would. */
function appendTurn(tag: string): void {
  const builder = new TranscriptBuilder({
    sessionId: task.demo.sessions.D.sessionId,
    cwd: task.demo.repo,
    startMs: Date.now() - 5_000,
    uuidSeed: `fixture-stream-${tag}`,
  });
  builder.user(`FIXTURE stream ${tag}`);
  builder.assistant({ messageId: `msg_fixture_stream_${tag}`, text: 'FIXTURE answer' });
  builder.turnEnd();
  builder.appendTo(task.demo.sessions.D.transcriptPath, 0);
}

/** Writes new one-turn sessions into the watched folder. */
function writeSessions(count: number): void {
  for (let i = 0; i < count; i += 1) {
    written += 1;
    const sessionId = `f2f2f2f2-0000-4000-8000-${written.toString(16).padStart(12, '0')}`;
    const builder = new TranscriptBuilder({
      sessionId,
      cwd: task.demo.repo,
      startMs: Date.now() - 5_000,
      uuidSeed: `fixture-burst-${String(written)}`,
    });
    builder.user('FIXTURE burst');
    builder.assistant({ messageId: `msg_fixture_burst_${String(written)}`, text: 'FIXTURE answer' });
    builder.turnEnd();
    builder.write(join(task.demo.projectDir, `${sessionId}.jsonl`));
  }
}

const sessionChanged = (changes: readonly StreamChange[], sessionId: string): boolean =>
  changes.some((change) => change.kind === 'session' && change.sessionId === sessionId);

describe('the web stream client against a real instance', { timeout: 240_000 }, () => {
  it('receives each seq once, and resumes with since and the epoch after the connection is cut', async () => {
    const live = await connect();
    const session = task.demo.sessions.D.sessionId;

    appendTurn('first');
    await live.until('the changes of the first turn', () => sessionChanged(live.changes, session));
    live.source(0).cut();
    expect(live.client.snapshot().status).toBe('backoff');
    const before = live.client.snapshot().lastSeq ?? 0;

    appendTurn('second');
    await waitFor(async () => (await instanceInfo()).headSeq > before, {
      what: 'the second turn committed while the client is away',
      timeoutMs: WAIT_MS,
      intervalMs: 100,
    });
    const delivered = live.changes.length;
    live.client.retryNow();
    await live.until('the changes of the second turn', () => sessionChanged(live.changes.slice(delivered), session));

    expect(live.sources).toHaveLength(2);
    const query = new URL(live.source(1).url).searchParams;
    expect(query.get('since')).toBe(String(before));
    expect(query.get('epoch')).toBe(live.info.epoch);
    const seqs = wireSeqs(live.sources);
    expect(seqs).toEqual(consecutive(live.info.headSeq + 1, seqs.length));
    expect(live.client.snapshot().counters).toMatchObject({ duplicates: 0, invalid: 0, resyncs: 0, reconnects: 1 });
    expect(live.resyncs).toEqual([]);
  });

  it('resyncs exactly once after a restart of the server, and reports the new epoch', async () => {
    const live = await connect();

    await task.halt();
    await live.until('the lost connection', () => live.client.snapshot().status === 'backoff');
    await task.resume();
    const restarted = await instanceInfo();
    expect(restarted.epoch).not.toBe(live.info.epoch);
    live.client.retryNow();
    await waitFor(() => live.sources.at(-1)?.frames.some((frame) => frame.event === 'reset'), {
      what: 'the reset frame of the new server',
      timeoutMs: WAIT_MS,
    });
    live.timers.flush();

    expect(new URL(live.source(1).url).searchParams.get('epoch')).toBe(live.info.epoch);
    expect(live.resyncs).toEqual(['epoch']);
    expect(live.epochs.map((change) => change.epoch)).toEqual([restarted.epoch]);
    expect(live.client.snapshot()).toMatchObject({ epoch: restarted.epoch, lastResetReason: 'epoch_changed' });

    // in step with the new server: the next change arrives without another resync
    const delivered = live.changes.length;
    appendTurn('third');
    await live.until('a change of the new server', () =>
      sessionChanged(live.changes.slice(delivered), task.demo.sessions.D.sessionId),
    );
    expect(live.resyncs).toEqual(['epoch']);
    expect(live.epochs).toHaveLength(1);
  });

  it('resyncs after a burst above its queue, and an old cursor is then too old', async () => {
    const live = await connect();

    // the flush window stays open: every frame of the burst is queued
    const received = (): number => live.client.snapshot().counters.messages;
    const head = async (): Promise<number> => (await instanceInfo()).headSeq;
    let now = await head();
    for (let round = 0; round < 5 && now - live.info.headSeq <= BEYOND_REPLAY; round += 1) {
      const previous = now;
      writeSessions(SESSIONS_PER_BURST);
      await waitFor(
        async () => {
          now = await head();
          return now >= previous + SESSIONS_PER_BURST;
        },
        { what: 'the burst sessions committed', timeoutMs: WAIT_MS, intervalMs: 500 },
      );
    }
    expect(now - live.info.headSeq).toBeGreaterThan(BEYOND_REPLAY);
    await waitFor(() => received() > DEFAULT_MAX_QUEUE + 1, {
      what: 'more frames than the queue holds',
      timeoutMs: WAIT_MS,
    });
    expect(live.changes).toEqual([]);
    expect(live.resyncs).toEqual([]);
    live.timers.flush();
    expect(live.resyncs).toEqual(['overflow']);
    expect(live.changes).toEqual([]);

    const old = await connect({ seq: live.info.headSeq });
    await old.until('the reset of the old cursor', () => old.resyncs.length > 0);
    expect(old.resyncs).toEqual(['reset']);
    expect(old.client.snapshot().lastResetReason).toBe('cursor_too_old');
  });
});
