// `layout verify` (ADR 0129): reads what the browsers rendered until the answer can no longer change or the wait is over. The
// verdict itself is `verdictOf` of `@mcs/shared/customize`.
import type { OpContext } from '@mcs/engine';
import { CLI_NAME, McsError } from '@mcs/shared';
import { verdictOf, type Verdict } from '@mcs/shared/customize';
import { matchHash, tabGroupsOf, type ClientReport } from '@mcs/shared/layout';

import type { Timing } from './approval-wait.ts';
import { PANEL_TYPES, type LayoutOps } from './ops-port.ts';

export const VERIFY_POLL_MS = 1_000;
export const VERIFY_MAX_SECONDS = 120;

export interface Verified extends Verdict {
  /** The hash that was asked for, or the applied one. */
  readonly expect: string;
  readonly clients: readonly ClientReport[];
  /** The wait passed and the answer could still have changed. */
  readonly timedOut: boolean;
  readonly waitedMs: number;
}

/**
 * The tab groups of the applied layout, for the panels behind a tab. The store is read only when a panel waits unmounted,
 * and its groups are used only when it holds the layout that is judged.
 */
async function tabGroupsFor(
  ops: Pick<LayoutOps, 'state'>,
  ctx: OpContext,
  expected: string,
  clients: readonly ClientReport[],
): Promise<string[][]> {
  const waits = clients.some(({ panels }) =>
    panels.some((panel) => panel.status === 'suspended' && panel.error === undefined),
  );
  if (!waits) return [];
  const { applied } = await ops.state(ctx);
  return matchHash(applied.hash, expected) ? tabGroupsOf(applied.document.root) : [];
}

export async function verifyLayout(
  ops: Pick<LayoutOps, 'reports' | 'state'>,
  ctx: OpContext,
  options: { readonly expect?: string | undefined; readonly waitMs: number },
  timing: Timing,
): Promise<Verified> {
  const { expect, waitMs } = options;
  const started = timing.clock.now();
  for (;;) {
    const read = await ops.reports(ctx);
    if (!read.running) {
      throw new McsError('INSTANCE_NOT_RUNNING', 'the app is not running, so no browser can have rendered the layout', {
        hint: `run \`${CLI_NAME} open\``,
      });
    }
    const { hash, clients } = read;
    const tabGroups = await tabGroupsFor(ops, ctx, expect ?? hash, clients);
    const verdict = verdictOf({ activeHash: hash, expect, clients, catalogue: PANEL_TYPES, tabGroups });
    const waitedMs = timing.clock.now() - started;
    if (verdict.settled || waitedMs >= waitMs) {
      const timedOut = waitMs > 0 && !verdict.settled && verdict.verdict !== 'no_client';
      return { ...verdict, expect: expect ?? hash, clients, timedOut, waitedMs };
    }
    await timing.sleep(Math.min(VERIFY_POLL_MS, waitMs - waitedMs));
  }
}
