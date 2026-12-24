// The restore list on real processes (ADR 0113; project `pty`, Windows only): one real app in a hermetic temp root
// (`startUserInstance`) and the fake claude on real pseudo consoles. Everything is asked over HTTP and the CLI, as the page and a
// person would ask it:
//   - a hard kill of the server tree leaves the run open in the file, so the next start offers the three conversations as
//     `unclean`, three resumes in sequence continue them, and nothing is left to offer;
//   - `stop --force` records the reason, the force flag and the number of terminals, and `status` shows them;
//   - a kill through the route removes the entry.
// A missing terminal addon FAILS the run under `QA_PTY_REQUIRED=1`.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { ResumeResponseSchema, TerminalStateSchema, routes, type TerminalRestorableResponse } from '@mcs/shared';
import {
  TAG,
  describePtyTests,
  fakeSessionId,
  killAllTracked,
  parseReady,
  scaled,
  startUserInstance,
  stripAnsi,
  waitFor,
  type UserInstance,
} from '@mcs/testkit';
import { afterEach, expect, it } from 'vitest';

afterEach(killAllTracked);

const OUTPUT_WAIT_MS = scaled(30_000);
/** The link and the import follow the files of the fake: the registry poll, the transcript tail, one ingest pass. */
const LINK_WAIT_MS = scaled(60_000);
// FIXTURE: invented session ids for the other terminals (every fake would start with the same seeded id)
const SESSIONS = [
  fakeSessionId(),
  'bbbb2222-2222-4222-8222-22222222bbbb',
  'cccc3333-3333-4333-8333-33333333cccc',
] as const;

interface Terminal {
  readonly name: string;
  /** Types a line and waits for an answer that matches `answer` in the output that follows. */
  run(line: string, answer: RegExp): Promise<void>;
  /** The arguments the process was started with, as its READY line says them. */
  readonly args: string;
}

async function attach(app: UserInstance, name: string): Promise<Terminal> {
  const { client, replay } = await app.ws(name);
  const seen = (): string => stripAnsi(Buffer.concat([replay, client.collected()]));
  await waitFor(() => parseReady(seen()), { what: 'the READY line of the fake claude', timeoutMs: OUTPUT_WAIT_MS });
  return {
    name,
    args: /args=(\[[^\]]*\])/.exec(seen())?.[1] ?? '',
    run: async (line, answer) => {
      const from = seen().length;
      client.sendBinary(Buffer.from(`${line}\r`));
      await waitFor(() => answer.exec(seen().slice(from)), {
        what: `the answer of ${line.split(' ')[0] ?? 'the line'}`,
        timeoutMs: OUTPUT_WAIT_MS,
      });
    },
  };
}

/** A terminal in its own folder whose conversation is `sessionId`, linked to it and with a transcript. */
async function conversation(app: UserInstance, folder: string, sessionId: string): Promise<Terminal> {
  const terminal = await attach(app, (await app.createSession(app.project(folder))).name);
  if (sessionId !== fakeSessionId()) {
    await terminal.run(`/rewrite-id ${sessionId}`, new RegExp(`^${TAG.rewrote}${sessionId}`, 'm'));
  }
  await terminal.run('/transcript 1', new RegExp(`^${TAG.transcript}${sessionId}`, 'm'));
  await waitFor(
    async () => {
      const state = await app.api(await app.cookie()).get(routes.terminalState.path);
      const link = TerminalStateSchema.parse(state.json).sessions.find((s) => s.name === terminal.name)?.link;
      return link?.status === 'linked' && link.transcript === 'tracked' && link.sessionId === sessionId;
    },
    { what: 'the terminal to link to its session', timeoutMs: LINK_WAIT_MS, intervalMs: 250 },
  );
  return terminal;
}

/** The session ids of the restore file as it is on disk. */
function recorded(app: UserInstance): string[] {
  try {
    const file = path.join(app.paths.instanceDir, 'data', 'terminal-restore.json');
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { entries: { sessionId: string }[] };
    return parsed.entries.map((entry) => entry.sessionId).sort();
  } catch {
    return [];
  }
}

function recordedWhen(app: UserInstance, sessionIds: readonly string[]): Promise<boolean> {
  const expected = [...sessionIds].sort().join();
  return waitFor(() => recorded(app).join() === expected, {
    what: `the restore file to hold ${String(sessionIds.length)} entries`,
    timeoutMs: LINK_WAIT_MS,
    intervalMs: 100,
  });
}

async function restorable(app: UserInstance): Promise<TerminalRestorableResponse> {
  const reply = await app.api(await app.cookie()).get(routes.terminalRestorable.path);
  expect(reply.status).toBe(200);
  return routes.terminalRestorable.response.parse(reply.json);
}

/** The number of records in the transcript of a session, wherever its project folder is. */
function transcriptLength(app: UserInstance, sessionId: string): number {
  const projects = path.join(app.paths.claudeHome, 'projects');
  const file = readdirSync(projects, { recursive: true, encoding: 'utf8' }).find((name) =>
    name.endsWith(`${sessionId}.jsonl`),
  );
  if (file === undefined) return 0;
  return readFileSync(path.join(projects, file), 'utf8').split('\n').filter(Boolean).length;
}

describePtyTests('the restore list of a real app', () => {
  it(
    'TC-RST-01: a hard kill of the server tree leaves three conversations, offered as unclean at the next start and resumed one after another',
    async () => {
      const app = await startUserInstance({ purpose: 'restore-crash' });
      for (const [index, sessionId] of SESSIONS.entries()) {
        await conversation(app, `rst-${String(index + 1)}`, sessionId);
      }
      await recordedWhen(app, SESSIONS);
      expect((await restorable(app)).entries).toEqual([]);

      // only the process tree of the app this test started
      execFileSync('taskkill', ['/PID', String(app.pid), '/F', '/T'], { stdio: 'ignore', windowsHide: true });
      await waitFor(async () => (await app.processes()).length === 0, {
        what: 'every process of the root to exit',
        timeoutMs: scaled(30_000),
        intervalMs: 250,
      });
      const next = await app.start();

      const offered = await waitFor(
        async () => {
          const list = await restorable(next);
          return list.entries.every((entry) => entry.status === 'restorable') ? list : null;
        },
        { what: 'the entries to be restorable', timeoutMs: LINK_WAIT_MS, intervalMs: 250 },
      );
      expect(offered.available).toBe(true);
      expect(offered.lastRun).toMatchObject({ reason: 'unclean', forced: false, terminals: 3 });
      expect(offered.entries.map((entry) => entry.sessionId).sort()).toEqual([...SESSIONS].sort());

      for (const entry of offered.entries) {
        const before = transcriptLength(next, entry.sessionId);
        const reply = await next.api(await next.cookie()).post(routes.terminalResume.path, {
          sessionId: entry.sessionId,
        });
        expect(reply.status).toBe(200);
        const terminal = await attach(next, ResumeResponseSchema.parse(reply.json).session.name);
        expect(terminal.args).toBe(JSON.stringify(['--resume', entry.sessionId]));
        await terminal.run('/transcript 1', new RegExp(`^${TAG.transcript}${entry.sessionId}`, 'm'));
        expect(transcriptLength(next, entry.sessionId)).toBeGreaterThan(before);
      }
      expect((await restorable(next)).entries).toEqual([]);
      expect(recorded(next)).toEqual([...SESSIONS].sort());
    },
    scaled(360_000),
  );

  it(
    'TC-RST-02: stop --force records the reason, the force flag and the terminals, and status shows them',
    async () => {
      const app = await startUserInstance({ purpose: 'restore-stop' });
      for (const [index, sessionId] of SESSIONS.entries()) {
        await conversation(app, `rst-${String(index + 1)}`, sessionId);
      }
      await recordedWhen(app, SESSIONS);
      await app.stop({ force: true, keepFiles: true });

      expect(recorded(app)).toEqual([...SESSIONS].sort());
      const status = await app.runJson(['status', '--user', '--json']);
      // `status` exits 0 only while the app runs; the report of a stopped one is still complete
      expect(status.code).toBe(1);
      expect(status.envelope.data).toMatchObject({
        running: false,
        restore: { entries: 3, lastRun: { reason: 'stop', forced: true, terminals: 3 } },
      });
      await app.destroy();
    },
    scaled(300_000),
  );

  it(
    'TC-RST-03: the kill route removes the entry of the terminal it ends',
    async () => {
      const app = await startUserInstance({ purpose: 'restore-kill' });
      const terminal = await conversation(app, 'rst-1', SESSIONS[0]);
      await recordedWhen(app, [SESSIONS[0]]);
      await app.killSession(terminal.name);
      await recordedWhen(app, []);
      expect((await restorable(app)).entries).toEqual([]);
      await app.stop();
    },
    scaled(240_000),
  );
});
