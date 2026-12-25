// The body of `caw.projects`: the project column of the Workspace. It is a column, unless the layout host says it is the
// drawer of a window below 1024 px (ADR 0126). The selection is the address, as on the page; every action goes to the session
// flows of the page. This folder and `terminal/` are the only panels that may use those flows.
import { useContext } from 'react';

import { ListDrawerContext } from '../../layout-host/drawer-context.ts';
import { useWorkspaceSessionContext } from '../../pages/workspace/WorkspaceSessionContext.tsx';
import { WorkspaceSidebar } from '../../pages/workspace/WorkspaceSidebar.tsx';

export default function ProjectsPanel() {
  const session = useWorkspaceSessionContext();
  const drawer = useContext(ListDrawerContext);
  return (
    <WorkspaceSidebar
      selected={session.selected}
      eventsOpen={session.eventsOpen}
      {...(drawer ? session.sidebar : { layoutOwnsNarrow: true })}
      {...session.projects}
    />
  );
}
