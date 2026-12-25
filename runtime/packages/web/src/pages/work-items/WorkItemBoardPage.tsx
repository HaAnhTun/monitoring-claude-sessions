import { useContext } from 'react';

import { usePageChrome } from '../../app/usePageChrome.ts';
import { useUrlState } from '../../components/FilterBar.tsx';
import { ApiContext, InstanceIdContext } from '../../data/hooks/useInstance.ts';
import { useT } from '../../i18n/context.ts';
import { tasksSpec } from '../../lib/url-state.ts';
import { BoardView } from './BoardView.tsx';

/** The board with its filters in the address. */
function BoardBody() {
  const [state, setState, ignored] = useUrlState(tasksSpec);
  return <BoardView state={state} onState={setState} ignoredKeys={ignored} searchShortcut />;
}

function BoardUnavailable() {
  const t = useT();
  return <p className="muted">{t('tasks.waiting')}</p>;
}

/** `/tasks`: the work items in six columns with the evidence behind each placement (04 4.4.5). */
export function WorkItemBoardPage() {
  const t = useT();
  const title = t('route.tasks.title');
  const headingRef = usePageChrome(title);
  const api = useContext(ApiContext);
  const instanceId = useContext(InstanceIdContext);
  return (
    <section className="page tasks">
      <h1 ref={headingRef} tabIndex={-1}>
        {title}
      </h1>
      {api === null || instanceId === null ? <BoardUnavailable /> : <BoardBody />}
    </section>
  );
}
