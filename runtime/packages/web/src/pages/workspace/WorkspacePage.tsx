// The Workspace (design 04 2.2, 6 and 8): the project column and the terminal pane on `/`, with the dialogs that start, stop and
// resume terminals. What the page does is `useWorkspaceSession`; the layout host draws it (ADR 0126), and this file holds the
// dialogs around it. A task instance has no terminals, so the page sends it to the Overview.
import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';

import { useInstance } from '../../data/hooks/useInstance.ts';
import { LayoutHost } from '../../layout-host/LayoutHost.tsx';
import { parseHash } from '../../lib/prefs.ts';
import { FolderPathDialog, NewSessionDialog, ResumeDialog, StopSessionDialog } from './ActionDialogs.tsx';
import { RestoreProvider } from './RestoreProvider.tsx';
import { useWorkspaceSession } from './useWorkspaceSession.ts';
import { WorkspaceSessionContext } from './WorkspaceSessionContext.tsx';

/** The route component of `/`. */
export function WorkspacePage() {
  const instance = useInstance().data;
  const { hash } = useLocation();
  // A task instance has no terminals: a bookmark of `/` still lands on the page it always had. A link of the old page
  // (`/#sid=...`) is for `LegacyHashRedirect` to answer; moving to the Overview here would drop the hash before it does.
  if (instance?.kind === 'task') return parseHash(hash).sid === '' ? <Navigate to="/overview" replace /> : null;
  return <WorkspaceScreen />;
}

function WorkspaceScreen(): ReactNode {
  const session = useWorkspaceSession();
  return (
    <div className="workspace" data-list={session.listState}>
      <WorkspaceSessionContext value={session}>
        <RestoreProvider selected={session.selected} {...session.restore}>
          <LayoutHost context={{ session: session.selected, folder: session.folder }} />
        </RestoreProvider>
      </WorkspaceSessionContext>
      <NewSessionDialog {...session.dialogs.newSession} />
      <StopSessionDialog {...session.dialogs.stop} />
      <ResumeDialog {...session.dialogs.resume} />
      <FolderPathDialog {...session.dialogs.folderPath} />
    </div>
  );
}
