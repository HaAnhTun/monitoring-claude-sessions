// The body of `caw.activity`: the compact activity feed of the Overview, with the filter and the number of rows of the
// instance.
import { toQuery } from '@mcs/shared';
import { useEffect, useMemo } from 'react';

import { toEventFilter, type EventFilter } from '../../data/endpoints.ts';
import { useActivity } from '../../data/hooks/useActivity.ts';
import { useStreamLive } from '../../data/hooks/useInstance.ts';
import { useScopedT } from '../../layout-host/scoped-i18n.ts';
import { activitySpec, parseUrlState } from '../../lib/url-state.ts';
import { ActivityFeed } from '../../pages/activity/ActivityFeed.tsx';
import { useStreamSnapshot } from '../../stream/StreamProvider.tsx';
import type { PanelProps } from '../types.ts';
import { messages } from './i18n.ts';

export interface ActivityConfig {
  readonly onlyErrors: boolean;
  readonly limit: number;
}

export default function ActivityPanel({ config, host }: PanelProps<ActivityConfig>) {
  const t = useScopedT(messages);
  // without `onlyErrors` the filter is that of the Overview, so both read one cached answer
  const filter = useMemo<EventFilter>(() => {
    const unfiltered = toEventFilter(parseUrlState(activitySpec, new URLSearchParams()).value);
    return config.onlyErrors ? { ...unfiltered, severity: ['error'] } : unfiltered;
  }, [config.onlyErrors]);
  // the same query as the feed, read here only for the status line of the frame
  const list = useActivity(useMemo(() => toQuery(filter), [filter])).query;

  // the live rows reach the feed past the query, so while the stream is live the data is as new as its last sync
  const live = useStreamLive();
  const { inSyncAt } = useStreamSnapshot();
  const { setStatus } = host;
  const loadedAt = list.dataUpdatedAt;
  const refreshFailing = list.isError;
  const asOf = live && !refreshFailing ? Math.max(loadedAt, inSyncAt ?? 0) : loadedAt;
  useEffect(() => {
    if (loadedAt === 0) return;
    setStatus(
      refreshFailing
        ? { kind: 'error', message: { key: 'panels.status.loadFailed' }, lastGoodAt: asOf }
        : { kind: 'ok', asOf },
    );
  }, [setStatus, loadedAt, asOf, refreshFailing]);

  return (
    <ActivityFeed
      filter={filter}
      mode="compact"
      limit={config.limit}
      emptyText={config.onlyErrors ? t('noErrors') : undefined}
    />
  );
}
