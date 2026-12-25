// The body of `caw.projects`: the project column of the Workspace, always as a column (the layout host decides what happens in
// a narrow window). The selection is the address, as on the page; every action goes to the session flows of the page. This
// folder and `terminal/` are the only panels that may use those flows.
import { useWorkspaceSessionContext } from '../../pages/workspace/WorkspaceSessionContext.tsx';
import { WorkspaceSidebar } from '../../pages/workspace/WorkspaceSidebar.tsx';

export default function ProjectsPanel() {
  const session = useWorkspaceSessionContext();
  return (
    <WorkspaceSidebar
      selected={session.selected}
      eventsOpen={session.eventsOpen}
      layoutOwnsNarrow
      {...session.projects}
    />
  );
}
