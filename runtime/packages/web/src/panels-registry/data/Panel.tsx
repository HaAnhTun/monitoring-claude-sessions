// The body of `caw.data` (ADR 0131, 0132): asks its one source while it is visible and draws the answer as the view of its
// config, under the frame of the host. The first line is fixed text, so a title of the config never passes a data panel off
// as a panel of the monitor. It only reads.
import type { DataPanelConfig } from '@mcs/shared/layout';
import { useEffect, useMemo } from 'react';

import { Button } from '../../components/Button.tsx';
import { ErrorState } from '../../components/ErrorState.tsx';
import { Skeleton } from '../../components/Skeleton.tsx';
import { useI18n } from '../../i18n/context.ts';
import { ListView } from '../../layout-host/data/ListView.tsx';
import { StatsView } from '../../layout-host/data/StatsView.tsx';
import { ScrollRegion, TableView } from '../../layout-host/data/TableView.tsx';
import { Unavailable } from '../../layout-host/data/Unavailable.tsx';
import { useDataSource } from '../../layout-host/data/use-data-source.ts';
import { buildViewModel, type ViewModel } from '../../layout-host/data/view-model.ts';
import { useScopedT } from '../../layout-host/scoped-i18n.ts';
import type { PanelProps } from '../types.ts';
import { messages } from './i18n.ts';

const SKELETON_ROWS = 3;

function Loading({ config }: { config: DataPanelConfig }) {
  const t = useScopedT(messages);
  const { view } = config;
  if (view.kind === 'table') {
    return <Skeleton variant="table" rows={SKELETON_ROWS} columns={view.columns.length} label={t('loading')} />;
  }
  if (view.kind === 'list') return <Skeleton variant="list" rows={SKELETON_ROWS} label={t('loading')} />;
  return <Skeleton variant="tiles" rows={view.tiles.length} label={t('loading')} />;
}

interface ViewProps {
  readonly model: ViewModel;
  readonly caption: string;
  readonly compact: boolean;
  readonly onOpen: (id: string) => void;
}

function View({ model, caption, compact, onOpen }: ViewProps) {
  const t = useScopedT(messages);
  if (model.empty) {
    return (
      <p className="dp-empty muted">
        {model.emptyText === null || model.emptyText === '' ? t('empty') : <bdi>{model.emptyText}</bdi>}
      </p>
    );
  }
  return (
    <>
      {model.kind === 'table' ? (
        <TableView model={model} caption={caption} compact={compact} onOpen={onOpen} />
      ) : (
        <ScrollRegion label={caption}>
          {model.kind === 'list' ? (
            <ListView model={model} label={caption} onOpen={onOpen} />
          ) : (
            <StatsView model={model} onOpen={onOpen} />
          )}
        </ScrollRegion>
      )}
      {model.truncated ? (
        <p className="dp-note muted">
          {model.kind === 'stats' ? t('truncated.stats') : t('truncated', { count: model.rows.length })}
        </p>
      ) : null}
    </>
  );
}

export default function DataPanel({ instanceId, config, host }: PanelProps<DataPanelConfig>) {
  const t = useScopedT(messages);
  const { t: words, locale } = useI18n();
  const { data, status, error, retry } = useDataSource({
    source: config.source,
    query: config.query,
    refreshSeconds: config.refreshSeconds,
    visible: host.visible,
  });

  const { setStatus } = host;
  useEffect(() => {
    // the frame says that it failed in the language of the page; the reason is under it, from the catalogue too
    setStatus(status.kind === 'error' ? { ...status, message: { key: 'panels.status.loadFailed' } } : status);
  }, [setStatus, status]);

  const model = useMemo(
    () => (data === undefined ? null : buildViewModel(config, data, locale)),
    [config, data, locale],
  );

  const body = () => {
    // an error without a failed request: the query was refused and nothing was asked
    if (status.kind === 'error' && error === null) return <Unavailable reason="refused" />;
    if (error?.info.code === 'route_not_found') return <Unavailable reason="route" />;
    if (model === null) {
      if (error === null) return <Loading config={config} />;
      return <ErrorState kind={error.info.kind === 'contract' ? 'contract' : 'load'} error={error} onRetry={retry} />;
    }
    return (
      <>
        <View
          model={model}
          caption={t(`${model.kind}.caption`, { source: config.source, id: instanceId })}
          compact={host.size.compact}
          onOpen={host.navigate.toSession}
        />
        {error === null ? null : (
          <div>
            <Button icon="refresh" onClick={retry}>
              {words('common.retryNow')}
            </Button>
          </div>
        )}
      </>
    );
  };

  return (
    <div className="dp">
      <p className="dp-note muted">{t('provenance', { source: config.source })}</p>
      {body()}
    </div>
  );
}
