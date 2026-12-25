// The facts of `customize --json` (ADR 0128, 0129). Everything is read, nothing is written and the app is never started. A
// part that cannot be read makes the manifest say `degraded` and never fails the command: this is the entry point of an
// agent, and it must answer in the one situation where the agent needs it most.
import path from 'node:path';

import type { OpContext } from '@mcs/engine';
import { CLI_NAME, RUNTIME_VERSION } from '@mcs/shared';
import { DATA_SOURCES, registryPanels, type CustomizeManifest, type ManifestFacts } from '@mcs/shared/customize';
import { BUILTIN_LAYOUTS } from '@mcs/shared/layout';

import type { LayoutOps, LayoutState, InstanceState } from '../layout/ops-port.ts';
import { REAL_LAYOUT_OPS } from '../layout/real-ops.ts';

const NEVER_SEEN: InstanceState = {
  initialized: false,
  running: false,
  url: null,
  viewers: null,
  boundSlots: null,
};

/** Forward slashes are as good on Windows and take half the room in JSON. */
const homeText = (home: string): string => home.split(path.win32.sep).join('/');

function activeOf({ applied, layouts }: LayoutState): CustomizeManifest['active'] {
  const entry = layouts.find((layout) => layout.id === applied.id);
  return {
    layout: applied.id,
    builtin: entry === undefined ? applied.source !== 'revision' : entry.builtin && !entry.file,
    hash: applied.hash,
    appliedAt: applied.appliedAt,
  };
}

export async function gatherManifestFacts(op: OpContext, ops: LayoutOps = REAL_LAYOUT_OPS): Promise<ManifestFacts> {
  const failed = (): null => null;
  const [state, instance] = await Promise.all([ops.state(op).catch(failed), ops.instance(op).catch(failed)]);
  const seen = instance ?? NEVER_SEEN;
  const layouts = state?.layouts ?? [];
  return {
    cli: CLI_NAME,
    runtime: RUNTIME_VERSION,
    instance: { initialized: seen.initialized, running: seen.running, url: seen.url, viewers: seen.viewers },
    home: state === null ? null : homeText(state.home),
    active: state === null ? null : activeOf(state),
    pending: { proposals: state?.pending.length ?? 0, driftOnDisk: state?.driftOnDisk ?? false },
    layouts: {
      builtin: BUILTIN_LAYOUTS.length,
      user: layouts.filter((layout) => layout.file).length,
    },
    broken: state === null || instance === null || !state.load.ok,
    panels: registryPanels(),
    sources: DATA_SOURCES.list().length,
  };
}
