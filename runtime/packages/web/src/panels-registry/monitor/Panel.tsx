// The body of `caw.monitor`: "Running now" of the Overview, with the states and the number of rows of the instance. It draws
// its own card and heading (`bare`).
import { toQuery, type LifecycleState } from '@mcs/shared';
import { useEffect, useId, useMemo } from 'react';

import { ErrorState } from '../../components/ErrorState.tsx';
import { ApiError } from '../../data/api-errors.ts';
import { toSessionFilter } from '../../data/endpoints.ts';
import { useInstance } from '../../data/hooks/useInstance.ts';
import { useSessions } from '../../data/hooks/useSessions.ts';
import { useScopedT } from '../../layout-host/scoped-i18n.ts';
import { parseUrlState, sessionsSpec } from '../../lib/url-state.ts';
import { isActiveStates, RunningSessions } from '../../pages/overview/RunningSessions.tsx';
import type { PanelProps } from '../types.ts';
import { messages } from './i18n.ts';

const DEFAULT_WINDOW_HOURS = 24;

export interface MonitorConfig {
  readonly states: readonly LifecycleState[];
  readonly limit: number;
}

export default function MonitorPanel({ config, host }: PanelProps<MonitorConfig>) {
  const t = useScopedT(messages);
  const titleId = useId();
  const windowHours = useInstance().data?.windowHours ?? DEFAULT_WINDOW_HOURS;
  const active = isActiveStates(config.states);
  // The default states ask the query of the Overview, so both share one cached answer. Any other choice is filtered by the
  // server: the first page of all sessions could hold none of them.
  const query = useMemo(() => {
    const unfiltered = toSessionFilter(parseUrlState(sessionsSpec(windowHours), new URLSearchParams()).value);
    return toQuery({ ...unfiltered, ...(active ? {} : { state: [...config.states] }), includeTotal: true });
  }, [windowHours, active, config.states]);
  const sessions = useSessions(query);
  const list = sessions.query;

  const { setStatus } = host;
  const asOf = list.dataUpdatedAt;
  const refreshFailing = list.isError && !list.isFetchNextPageError;
  useEffect(() => {
    if (asOf === 0) return;
    setStatus(
      refreshFailing
        ? { kind: 'error', message: { key: 'panels.status.loadFailed' }, lastGoodAt: asOf }
        : { kind: 'ok', asOf },
    );
  }, [setStatus, asOf, refreshFailing]);

  if (list.data === undefined && list.isError) {
    return (
      <section className="card overview-section" aria-labelledby={titleId}>
        <header className="overview-section__head">
          <h2 id={titleId}>{t(active ? 'title' : 'otherTitle')}</h2>
        </header>
        <div className="overview-section__body">
          <ErrorState
            kind={list.error instanceof ApiError && list.error.info.kind === 'contract' ? 'contract' : 'load'}
            subjectKey="error.subject.sessions"
            error={list.error}
            onRetry={() => {
              void list.refetch();
            }}
          />
        </div>
      </section>
    );
  }
  return (
    <RunningSessions
      sessions={sessions.items}
      complete={list.data !== undefined && !list.hasNextPage}
      loading={list.data === undefined}
      states={config.states}
      cap={config.limit}
      words={
        active
          ? undefined
          : {
              title: t('otherTitle'),
              loading: t('otherLoading'),
              empty: t('otherEmpty'),
              caption: t('otherCaption'),
              viewAll: t('otherViewAll'),
            }
      }
    />
  );
}
