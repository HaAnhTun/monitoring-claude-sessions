// The body of `caw.activity`: the compact activity feed of the Overview, with the filter and the number of rows of the
// instance.
import { toQuery } from '@mcs/shared';
import { useEffect, useMemo } from 'react';

import { toEventFilter, type EventFilter } from '../../data/endpoints.ts';
import { useActivity } from '../../data/hooks/useActivity.ts';
import { activitySpec, parseUrlState } from '../../lib/url-state.ts';
import { ActivityFeed } from '../../pages/activity/ActivityFeed.tsx';
import type { PanelProps } from '../types.ts';

export interface ActivityConfig {
  readonly onlyErrors: boolean;
  readonly limit: number;
}

export default function ActivityPanel({ config, host }: PanelProps<ActivityConfig>) {
  // without `onlyErrors` the filter is that of the Overview, so both read one cached answer
  const filter = useMemo<EventFilter>(() => {
    const unfiltered = toEventFilter(parseUrlState(activitySpec, new URLSearchParams()).value);
    return config.onlyErrors ? { ...unfiltered, severity: ['error'] } : unfiltered;
  }, [config.onlyErrors]);
  // the same query as the feed, read here only for the status line of the frame
  const list = useActivity(useMemo(() => toQuery(filter), [filter])).query;

  const { setStatus } = host;
  const asOf = list.dataUpdatedAt;
  const refreshFailing = list.isError;
  useEffect(() => {
    if (asOf === 0) return;
    setStatus(
      refreshFailing
        ? { kind: 'error', message: { key: 'panels.status.loadFailed' }, lastGoodAt: asOf }
        : { kind: 'ok', asOf },
    );
  }, [setStatus, asOf, refreshFailing]);

  return <ActivityFeed filter={filter} mode="compact" limit={config.limit} />;
}
