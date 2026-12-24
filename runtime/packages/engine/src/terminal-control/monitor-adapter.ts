// The two ways the control plane looks outside itself (design 5.12, ADR 0116). The monitor port over the query layer and the
// commit hook: a row that cannot be read is no evidence. And the Claude registry read fresh for the process of one terminal,
// which is what decides whether something may be typed right now: anything doubtful answers null, which is never `idle`.
import type { RepoContext } from '../db/open.ts';
import type { RegistryEntry, RegistrySnapshot } from '../external/registry.ts';
import type { TerminalLinker } from '../link/types.ts';
import type { InstanceContext } from '../runtime/context.ts';
import { TranscriptError } from '../transcript/window.ts';
import type { MonitorPort } from './monitor-port.ts';

export function createMonitorAdapter(o: {
  readonly queries: Pick<InstanceContext['queries'], 'getSession' | 'window'>;
  readonly scope: RepoContext;
  /** `onCommitted` of the database. */
  readonly onCommit: (listener: () => void) => () => void;
}): MonitorPort {
  return {
    session(sessionId) {
      try {
        return o.queries.getSession(o.scope, sessionId);
      } catch {
        return null;
      }
    },
    async window(query, signal) {
      try {
        return await o.queries.window(o.scope, query, signal);
      } catch (error) {
        if (error instanceof TranscriptError) return null;
        throw error;
      }
    },
    onChange: o.onCommit,
  };
}

/** The registry word of the session in one terminal, read now. */
export type RegistryStatusProbe = (name: string) => Promise<RegistryEntry['status']>;

/** `registry` should not share a memo of its reads: the word decides whether a CR may follow. */
export function createRegistryStatusProbe(o: {
  readonly linker: Pick<TerminalLinker, 'link'>;
  readonly registry: Pick<RegistrySnapshot, 'read'>;
}): RegistryStatusProbe {
  return async (name) => {
    const link = o.linker.link(name);
    if (typeof link?.claudePid !== 'number') return null;
    const { entries } = await o.registry.read();
    const entry = entries.find((candidate) => candidate.pid === link.claudePid);
    // Another session under the pid (`/clear`, `/resume`) is not the one that was observed as ready.
    return entry?.alive && entry.sessionId === link.sessionId ? entry.status : null;
  };
}
