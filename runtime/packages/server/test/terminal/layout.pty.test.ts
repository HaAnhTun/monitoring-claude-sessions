// Invariant I1 on real processes (CAW-116; project `pty`, Windows only): one real app in a hermetic temp root
// (`startUserInstance`), the fake claude on a real pseudo console, one viewer on it. Fifty different layouts are written as the
// files an agent would write and applied through the real routes while that session runs. The layout never reaches it: the
// process is the same, nothing was typed into it or resized (its log has no new line), a new viewer is replayed the same
// bytes, the viewer count is what it was and the slot still holds the session.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { pidAlive } from '@mcs/engine';
import { TerminalStateSchema, buildPath, layoutRoutes, routes, type TerminalSessionInfo } from '@mcs/shared';
import { formatLayout, layoutHashInput, validateLayout, type LayoutDocument } from '@mcs/shared/layout';
import {
  TAG,
  describePtyTests,
  killAllTracked,
  parseReady,
  scaled,
  startUserInstance,
  stripAnsi,
  waitFor,
  type UserInstance,
} from '@mcs/testkit';
import { FUZZ_CATALOGUE, randomLayout } from '@mcs/testkit/layout-fuzz';
import { afterEach, expect, it } from 'vitest';

afterEach(killAllTracked);

const OUTPUT_WAIT_MS = scaled(30_000);
const LAYOUTS = 50;
/** More seeds than fifty sound layouts need; the generator also makes layouts the validator refuses. */
const MAX_SEED = 10_000;

/** The first `count` different layouts of the seeded generator that the validator accepts. */
function soundLayouts(count: number): LayoutDocument[] {
  const found = new Map<string, LayoutDocument>();
  for (let seed = 1; seed <= MAX_SEED && found.size < count; seed += 1) {
    const layout = randomLayout(seed);
    if (validateLayout(layout, FUZZ_CATALOGUE).some((finding) => finding.severity === 'error')) continue;
    found.set(layoutHashInput(layout), layout);
  }
  return [...found.values()];
}

async function rowOf(app: UserInstance, name: string): Promise<TerminalSessionInfo> {
  const state = await app.api(await app.cookie()).get(routes.terminalState.path);
  const row = TerminalStateSchema.parse(state.json).sessions.find((session) => session.name === name);
  if (row === undefined) throw new Error('the session is gone');
  return row;
}

const viewersBack = (app: UserInstance, name: string, viewers: number) =>
  waitFor(async () => (await rowOf(app, name)).viewers === viewers, {
    what: `the viewer count to be ${String(viewers)} again`,
    timeoutMs: OUTPUT_WAIT_MS,
    intervalMs: 100,
  });

/** What a viewer that attaches now is replayed; it is gone again when this returns. */
async function replayOf(app: UserInstance, name: string): Promise<Buffer> {
  const { client, replay } = await app.ws(name);
  await client.close();
  await viewersBack(app, name, 1);
  return replay;
}

describePtyTests('a layout and the terminal that runs beside it', () => {
  it(
    'LAY-L2e: 50 layouts applied through the real routes leave the process, its replay and its viewers as they were (I1)',
    async () => {
      const layouts = soundLayouts(LAYOUTS);
      expect(layouts).toHaveLength(LAYOUTS);

      const app = await startUserInstance({ purpose: 'layout-pty' });
      const api = app.api(await app.cookie());
      const { name } = await app.createSession(app.project('layout'));
      const { client, replay } = await app.ws(name);
      const seen = (): string => stripAnsi(Buffer.concat([replay, client.collected()]));
      const ready = await waitFor(() => parseReady(seen()), {
        what: 'the READY line of the fake claude',
        timeoutMs: OUTPUT_WAIT_MS,
      });
      /** The pid the process itself answers. */
      const askPid = async (): Promise<number> => {
        const from = seen().length;
        client.sendBinary(Buffer.from('/pid\r'));
        const answer = await waitFor(() => new RegExp(`${TAG.pid}(\\d+)`).exec(seen().slice(from)), {
          what: 'the answer of /pid',
          timeoutMs: OUTPUT_WAIT_MS,
        });
        return Number(answer[1]);
      };
      expect(await askPid()).toBe(ready.pid);

      const enabled = await api.post(layoutRoutes.layoutSettings.path, { enabled: true });
      expect(enabled.status, enabled.body).toBe(200);
      const bound = await api.post(buildPath(layoutRoutes.layoutSlotBind, { slot: 'a' }), { session: name });
      expect(bound.status, bound.body).toBe(200);

      // the output of the last answer may still be on its way: two viewers in a row have to be replayed the same
      let last = await replayOf(app, name);
      const before = await waitFor(
        async () => {
          const next = await replayOf(app, name);
          const settled = next.equals(last);
          last = next;
          return settled ? next : null;
        },
        { what: 'the replay to settle', timeoutMs: OUTPUT_WAIT_MS, intervalMs: 250 },
      );
      // the comparisons below compare something
      expect(before.length).toBeGreaterThan(0);
      const row = await rowOf(app, name);
      const logged = app.fakeLog().entries.length;
      const received = client.collected().length;

      const folder = path.join(app.paths.instanceDir, 'customize', 'layouts');
      mkdirSync(folder, { recursive: true });
      for (const [index, layout] of layouts.entries()) {
        // the two ids take turns, so the file that is written is never that of the applied layout
        const id = index % 2 === 0 ? 'fuzz-a' : 'fuzz-b';
        writeFileSync(path.join(folder, `${id}.json`), formatLayout({ ...layout, id }));
        const reply = await api.post(layoutRoutes.layoutSwitch.path, { id });
        expect(reply.status, reply.body).toBe(200);
        const answer = layoutRoutes.layoutSwitch.response.parse(reply.json);
        expect(answer).toMatchObject({ applied: true, snapshot: { seq: index + 1 } });
        expect(answer.snapshot.document.id).toBe(id);
      }

      const slots = layoutRoutes.layoutSlots.response.parse((await api.get(layoutRoutes.layoutSlots.path)).json);
      expect(slots.slots['a']?.session).toBe(name);
      const after = await rowOf(app, name);
      expect(after).toMatchObject({
        name,
        createdAt: row.createdAt,
        cols: row.cols,
        rows: row.rows,
        viewers: row.viewers,
      });
      expect(row.viewers).toBe(1);
      expect(app.fakeLog().entries).toHaveLength(logged);
      expect(client.collected()).toHaveLength(received);
      expect((await replayOf(app, name)).equals(before)).toBe(true);
      expect(pidAlive(ready.pid)).toBe(true);
      expect(await askPid()).toBe(ready.pid);
      expect(app.fakeLog().count('start')).toBe(1);

      await client.close();
      await app.stop({ force: true });
    },
    scaled(180_000),
  );
});
