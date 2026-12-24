// The mounted transcript viewers (04 5.4): each registers its refresh here, and the reconciler of the stream asks for the
// viewers of a session and an agent when a `transcript/append` change arrives.
import type { TranscriptRegistry } from './reconcile.ts';

export interface MountedTranscripts extends TranscriptRegistry {
  /** A viewer of one agent of a session is mounted; returns the function that takes it out again. */
  register: (sessionId: string, agentId: string, refresh: () => void) => () => void;
}

interface Viewer {
  readonly sessionId: string;
  readonly agentId: string;
  readonly refresh: () => void;
}

export function createTranscriptRegistry(): MountedTranscripts {
  const mounted = new Set<Viewer>();
  const refreshWhere = (matches: (viewer: Viewer) => boolean): void => {
    for (const viewer of mounted) if (matches(viewer)) viewer.refresh();
  };
  return {
    register: (sessionId, agentId, refresh) => {
      const viewer: Viewer = { sessionId, agentId, refresh };
      mounted.add(viewer);
      return () => {
        mounted.delete(viewer);
      };
    },
    get: (sessionId, agentId) => {
      const matches = (viewer: Viewer): boolean => viewer.sessionId === sessionId && viewer.agentId === agentId;
      if (![...mounted].some(matches)) return undefined;
      return {
        refresh: () => {
          refreshWhere(matches);
        },
      };
    },
    refreshSession: (sessionId) => {
      refreshWhere((viewer) => viewer.sessionId === sessionId);
    },
    refreshAll: () => {
      refreshWhere(() => true);
    },
  };
}
