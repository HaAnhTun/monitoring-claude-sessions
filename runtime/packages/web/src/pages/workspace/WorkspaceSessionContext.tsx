// The session of the Workspace for the two panels that are the session flows and the terminal themselves (`panels-registry/`
// `terminal/` and `projects/`, ADR 0124). No other panel may import this module: lint and `boundary.test.ts` say so.
import { createContext, useContext } from 'react';

import type { WorkspaceSession } from './useWorkspaceSession.ts';

export const WorkspaceSessionContext = createContext<WorkspaceSession | null>(null);

export function useWorkspaceSessionContext(): WorkspaceSession {
  const session = useContext(WorkspaceSessionContext);
  if (session === null) throw new Error('useWorkspaceSessionContext: no Workspace session around');
  return session;
}
