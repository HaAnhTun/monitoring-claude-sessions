// The body of `caw.errors`: "Recent errors" of the Overview, with the number of rows of the instance. It draws its own card
// and heading (`bare`).
import { useEffect, useId } from 'react';

import { ErrorState } from '../../components/ErrorState.tsx';
import { Skeleton } from '../../components/Skeleton.tsx';
import { ApiError } from '../../data/api-errors.ts';
import { useOverview } from '../../data/hooks/useOverview.ts';
import { useScopedT } from '../../layout-host/scoped-i18n.ts';
import { RecentErrors } from '../../pages/overview/RecentErrors.tsx';
import type { PanelProps } from '../types.ts';
import { messages } from './i18n.ts';

const SKELETON_ROWS = 3;

export interface ErrorsConfig {
  readonly limit: number;
}

export default function ErrorsPanel({ config, host }: PanelProps<ErrorsConfig>) {
  const t = useScopedT(messages);
  const titleId = useId();
  const overview = useOverview();

  const { setStatus } = host;
  const asOf = overview.dataUpdatedAt;
  const refreshFailing = overview.isError;
  useEffect(() => {
    if (asOf === 0) return;
    setStatus(
      refreshFailing
        ? { kind: 'error', message: { key: 'panels.status.loadFailed' }, lastGoodAt: asOf }
        : { kind: 'ok', asOf },
    );
  }, [setStatus, asOf, refreshFailing]);

  if (overview.data !== undefined) {
    return <RecentErrors events={overview.data.recentErrors} limit={config.limit} />;
  }
  return (
    <section className="card overview-section" aria-labelledby={titleId}>
      <header className="overview-section__head">
        <h2 id={titleId}>{t('title')}</h2>
      </header>
      <div className="overview-section__body">
        {overview.isError ? (
          <ErrorState
            kind={overview.error instanceof ApiError && overview.error.info.kind === 'contract' ? 'contract' : 'load'}
            subjectKey="error.subject.overview"
            error={overview.error}
            onRetry={() => {
              void overview.refetch();
            }}
          />
        ) : (
          <Skeleton variant="list" rows={SKELETON_ROWS} label={t('loading')} />
        )}
      </div>
    </section>
  );
}
