// The body of `caw.tokens.usage`: the four charts of the Analytics page over the range of the instance. It draws its own
// heading (`bare`): the charts bring theirs, and every state without charts gets the same one.
import { toQuery } from '@mcs/shared';
import type { FIELD_RANGES } from '@mcs/shared/layout';
import { useEffect, useId, useMemo, type ReactNode } from 'react';

import { Skeleton } from '../../components/Skeleton.tsx';
import { toAnalyticsSeriesFilter } from '../../data/endpoints.ts';
import { useAnalytics } from '../../data/hooks/useAnalytics.ts';
import { useInstance } from '../../data/hooks/useInstance.ts';
import { useScopedT } from '../../layout-host/scoped-i18n.ts';
import { analyticsSpec, parseUrlState } from '../../lib/url-state.ts';
import { UsageTrend } from '../../pages/analytics/UsageOverTime.tsx';
import type { PanelHost, PanelProps } from '../types.ts';
import { messages } from './i18n.ts';

const SKELETON_ROWS = 4;

export interface TokensUsageConfig {
  readonly range: (typeof FIELD_RANGES)[number];
}

/** The section of a state that has no chart, under the heading the charts would have. */
function Untitled({ children }: { children: ReactNode }) {
  const t = useScopedT(messages);
  const titleId = useId();
  return (
    <section className="trend" aria-labelledby={titleId}>
      <div className="trend__head">
        <h2 id={titleId}>{t('title')}</h2>
      </div>
      {children}
    </section>
  );
}

function Trend({ range, host }: { range: TokensUsageConfig['range']; host: PanelHost }) {
  // the query of the Analytics page; one day in day buckets would be one column, so it is asked by hour
  const query = useMemo(() => {
    const defaults = parseUrlState(analyticsSpec, new URLSearchParams()).value;
    const filter = toAnalyticsSeriesFilter({
      ...defaults,
      range: { kind: 'preset', preset: range },
      bucket: range === '24h' ? 'hour' : 'day',
    });
    // minutes east of UTC in the zone of the browser, to which the server aligns the buckets
    return toQuery({ ...filter, tzOffsetMinutes: -new Date().getTimezoneOffset() || 0 });
  }, [range]);

  // the same query as the charts, read here for the status line and to know whether they have drawn their heading
  const series = useAnalytics('series', query);
  const { setStatus } = host;
  const asOf = series.dataUpdatedAt;
  const refreshFailing = series.isError;
  useEffect(() => {
    if (asOf === 0) return;
    setStatus(
      refreshFailing
        ? { kind: 'error', message: { key: 'panels.status.loadFailed' }, lastGoodAt: asOf }
        : { kind: 'ok', asOf },
    );
  }, [setStatus, asOf, refreshFailing]);

  const charts = <UsageTrend query={query} />;
  return series.data === undefined ? <Untitled>{charts}</Untitled> : charts;
}

export default function TokensUsagePanel({ config, host }: PanelProps<TokensUsageConfig>) {
  const t = useScopedT(messages);
  const features = useInstance().data?.features;
  if (features?.usageTrend === true) return <Trend range={config.range} host={host} />;
  return (
    <Untitled>
      {features === undefined ? (
        <Skeleton variant="tiles" rows={SKELETON_ROWS} label={t('title')} />
      ) : (
        <p className="muted">{t('off')}</p>
      )}
    </Untitled>
  );
}
