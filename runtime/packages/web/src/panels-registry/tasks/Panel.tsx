// The body of `caw.tasks`: the board of the Tasks page with the columns of the instance. Its filters live in the state of the
// instance, not in the address, and the host draws the card and the heading (`frame`).
import { BOARD_STATES, type BoardState } from '@mcs/shared';
import { useCallback, useEffect, useId, useMemo } from 'react';

import { useWorkItems } from '../../data/hooks/useWorkItems.ts';
import type { TasksUrlState } from '../../lib/url-state.ts';
import { BoardView } from '../../pages/work-items/BoardView.tsx';
import type { PanelProps } from '../types.ts';

export interface TasksConfig {
  readonly states: readonly BoardState[];
}

const NONE: readonly BoardState[] = [];

export default function TasksPanel({ config, host }: PanelProps<TasksConfig>) {
  const idPrefix = useId();
  const [q, setQ] = host.usePanelState('q', '');
  const [picked, setPicked] = host.usePanelState('state', NONE);

  // in the order of the board; a board without any column would say nothing, so no choice means all of them
  const columns = useMemo(() => {
    const chosen = BOARD_STATES.filter((state) => config.states.includes(state));
    return chosen.length === 0 ? BOARD_STATES : chosen;
  }, [config.states]);
  // a state picked earlier whose column is no longer shown must not hide every task
  const filters = useMemo<TasksUrlState>(
    () => ({ q, state: picked.filter((state) => columns.includes(state)) }),
    [q, picked, columns],
  );
  const onState = useCallback(
    (patch: Partial<TasksUrlState>) => {
      if (patch.q !== undefined) setQ(patch.q);
      if (patch.state !== undefined) setPicked(patch.state);
    },
    [setQ, setPicked],
  );

  // the same query as the board, read here only for the status line of the frame
  const board = useWorkItems();
  const { setStatus } = host;
  const asOf = board.dataUpdatedAt;
  const refreshFailing = board.isError;
  useEffect(() => {
    if (asOf === 0) return;
    setStatus(
      refreshFailing
        ? { kind: 'error', message: { key: 'panels.status.loadFailed' }, lastGoodAt: asOf }
        : { kind: 'ok', asOf },
    );
  }, [setStatus, asOf, refreshFailing]);

  // one level under the title the frame draws, which is the page heading when the panel owns the page
  const headingLevel = host.headingLevel === 1 ? 2 : 3;
  return (
    <BoardView state={filters} onState={onState} columns={columns} idPrefix={idPrefix} headingLevel={headingLevel} />
  );
}
