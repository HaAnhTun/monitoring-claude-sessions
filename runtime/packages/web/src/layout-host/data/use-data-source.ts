// The one read of a data panel (ADR 0132): panels with the same source and query share one request and one cache entry, a
// hidden panel asks nothing, at most two requests are in flight, and the last good answer is kept while a refresh fails.
import { routes } from '@mcs/shared';
import { DATA_LIMITS, type DataSourceId } from '@mcs/shared/layout';
import { skipToken, useQuery } from '@tanstack/react-query';

import type { ApiError } from '../../data/api-errors.ts';
import { useDataEnv } from '../../data/hooks/useInstance.ts';
import { qk } from '../../data/query-keys.ts';
import type { PanelViewStatus } from '../../lib/panel-status.ts';
import { resolveSourceRequest } from './resolve-query.ts';
import { sourceLimiter } from './source-limiter.ts';
import { toSourceStatus } from './status.ts';

export interface UseDataSourceOptions {
  readonly source: DataSourceId;
  /** The `query` of the panel config. */
  readonly query: Readonly<Record<string, unknown>>;
  readonly refreshSeconds: number;
  /** `host.visible`. */
  readonly visible: boolean;
}

export interface DataSourceResult {
  /** The last good answer of the route, for `buildViewModel`; `undefined` before the first. */
  readonly data: unknown;
  readonly status: PanelViewStatus;
  /** The failure of the last request, for the words of the page (`describeApiError`). */
  readonly error: ApiError | null;
  readonly retry: () => void;
}

const MS_PER_SECOND = 1000;

export function useDataSource({ source, query, refreshSeconds, visible }: UseDataSourceOptions): DataSourceResult {
  const { api, iid } = useDataEnv();
  const request = resolveSourceRequest(source, query);
  const interval = Math.max(DATA_LIMITS.refreshMinSeconds, refreshSeconds) * MS_PER_SECOND;
  const result = useQuery({
    // no route id is empty, so a refused query never reads the entry of a real one
    queryKey: qk.dataSource(iid, request?.routeId ?? '', request?.queryText ?? ''),
    queryFn:
      request === null
        ? skipToken
        : ({ signal }): Promise<unknown> =>
            sourceLimiter.run<unknown>(
              () =>
                api.get<unknown>(request.endpoint, request.path, routes[request.routeId].response, {
                  query: request.query,
                  signal,
                }),
              signal,
            ),
    enabled: visible,
    // fresh for one interval, so a panel that mounts beside another reads the entry instead of asking again
    staleTime: interval,
    // every update of a shared query restarts the timer of each of its panels, so together they ask once per interval
    refetchInterval: interval,
    refetchIntervalInBackground: false,
  });
  const { data, error, failureCount, dataUpdatedAt, refetch } = result;
  const invalid = request === null;
  return {
    data,
    error,
    status: toSourceStatus({ invalid, hasData: data !== undefined, error, failureCount, dataUpdatedAt }),
    retry: () => {
      if (!invalid) void refetch();
    },
  };
}
