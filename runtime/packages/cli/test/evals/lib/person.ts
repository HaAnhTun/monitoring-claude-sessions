// The scripted person of the agent audit (CAW-133, design G3 5.6). It does what the bar of the browser does, through the same
// session routes: it reads the proposals that wait and applies them, rejects the first one, ignores them, or changes the layout
// under the first one so that it goes stale. It never reads a file of the app.
import { layoutRoutes, routeUrl } from '@mcs/shared';
import { waitFor } from '@mcs/testkit';
import { z } from 'zod';

import type { PersonAction } from './tasks.ts';

/** The HTTP API of the app with the cookie of a session; `UserApi` of the testkit is one. */
export interface AppApi {
  get(
    urlPath: string,
    headers?: Record<string, string>,
  ): Promise<{ readonly status: number; readonly headers?: Record<string, string>; readonly json: unknown }>;
  post(urlPath: string, body?: unknown): Promise<{ readonly status: number; readonly json: unknown }>;
}

export interface PersonAct {
  readonly proposal: string;
  readonly action: 'applied' | 'rejected' | 'moved';
  readonly status: number;
}

export interface PersonBotOptions {
  readonly api: AppApi;
  readonly action: PersonAction;
  /** The person reads before deciding. */
  readonly afterMs: number;
  readonly clock: () => number;
}

const PendingSchema = z.object({
  proposals: z.array(z.object({ id: z.string(), candidateHash: z.string().nullable() })),
});
const SnapshotSchema = z.object({
  hash: z.string(),
  document: z.object({ panels: z.record(z.string(), z.unknown()) }),
});

export function createPersonBot({ api, action, afterMs, clock }: PersonBotOptions) {
  const firstSeen = new Map<string, number>();
  const handled = new Set<string>();
  const acts: PersonAct[] = [];
  let refused = false;
  let moved = false;

  const post = async (proposal: string, done: PersonAct['action'], path: string, body: unknown): Promise<void> => {
    const { status } = await api.post(path, body);
    acts.push({ proposal, action: done, status });
  };

  /** A gesture of the person on the layout the proposal was made on. */
  async function move(proposal: string): Promise<void> {
    const { json } = await api.get(routeUrl(layoutRoutes.layoutGet));
    const { hash, document } = SnapshotSchema.parse(json);
    const [panel] = Object.keys(document.panels);
    await post(proposal, 'moved', routeUrl(layoutRoutes.layoutOps), {
      baseHash: hash,
      ops: [{ op: 'set', panel, title: 'Moved by the person' }],
    });
  }

  async function decide({ id, candidateHash }: { id: string; candidateHash: string | null }): Promise<void> {
    if (action === 'move_first' && !moved) {
      moved = true;
      await move(id);
    } else if (action === 'reject_once' && !refused) {
      refused = true;
      const path = routeUrl(layoutRoutes.layoutProposalReject, { params: { pid: id } });
      await post(id, 'rejected', path, {});
    } else if (candidateHash !== null) {
      const path = routeUrl(layoutRoutes.layoutProposalApply, { params: { pid: id } });
      await post(id, 'applied', path, { candidateHash });
    }
  }

  return {
    acts: acts as readonly PersonAct[],
    async tick(): Promise<void> {
      if (action === 'ignore') return;
      const { json } = await api.get(routeUrl(layoutRoutes.layoutProposals, { query: { status: 'pending' } }));
      for (const proposal of PendingSchema.parse(json).proposals) {
        if (handled.has(proposal.id)) continue;
        const seen = firstSeen.get(proposal.id) ?? clock();
        firstSeen.set(proposal.id, seen);
        if (clock() - seen < afterMs) continue;
        handled.add(proposal.id);
        await decide(proposal);
      }
    },
  };
}

export interface Loop {
  /** Ends the loop after the look it is in; answers how many looks failed. */
  stop(): Promise<number>;
}

/** A loop outlives any suite; `stop` ends it. */
const LOOP_LIMIT_MS = 24 * 60 * 60_000;

/** Calls `tick` again and again, `intervalMs` apart. A failed look is counted and the next one is made. */
export function startLoop(tick: () => Promise<void>, intervalMs: number): Loop {
  const state = { stopped: false, failures: 0 };
  const running = waitFor(
    async () => {
      if (!state.stopped) {
        await tick().catch(() => {
          state.failures += 1;
        });
      }
      return state.stopped;
    },
    { what: 'the loop to be stopped', timeoutMs: LOOP_LIMIT_MS, intervalMs },
  );
  return {
    async stop() {
      state.stopped = true;
      await running;
      return state.failures;
    },
  };
}
