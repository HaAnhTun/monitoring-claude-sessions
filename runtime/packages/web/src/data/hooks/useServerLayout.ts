// The layout of the Workspace page as the server serves it (ADR 0123, 0127). `GET /layout` is polled with the ETag of the
// answer the page holds: a 304 keeps the same object, so nothing renders again. The routes exist on the user instance only and
// need the session cookie in a browser; where either is missing no request is sent. While the server says that customization
// is off the page asks only once a minute.
import { layoutRoutes, type InstanceInfo } from '@mcs/shared';
import type { LayoutGetResponse, LayoutListResponse } from '@mcs/shared/layout';
import { skipToken, useQuery, useQueryClient, type QueryClient, type UseQueryResult } from '@tanstack/react-query';

import { LAYOUT_OFF_RECHECK_MS, LAYOUT_POLL_MS } from '../../layout-host/constants.ts';
import type { ApiError } from '../api-errors.ts';
import { qk } from '../query-keys.ts';
import { useDataEnv } from './useInstance.ts';
import { lockOnAccessRequired, useSessionGate } from './useTerminalState.ts';

/** The cached answer of `GET /layout`. `etag` is `null` after a write of this page: the next poll takes a full answer. */
export interface LayoutEntry {
  readonly snapshot: LayoutGetResponse;
  readonly etag: string | null;
}

/** A request the session protects: a refusal for a missing session locks the page, then the error goes on. */
export async function guardedLayout<T>(queryClient: QueryClient, iid: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    lockOnAccessRequired(queryClient, iid, error);
    throw error;
  }
}

/** Whether this instance serves the layout routes; `false` while the instance is not known. */
export function useLayoutServed(): boolean {
  const query = useQuery<InstanceInfo>({ queryKey: qk.instance(), queryFn: skipToken });
  return query.data?.kind === 'user';
}

export interface ServerLayout {
  /** The last good answer; `undefined` before the first one. */
  layout: LayoutGetResponse | undefined;
  /** Why the newest poll gave nothing: the answer broke its contract (`invalid`), or there was none (`fetch_failed`). */
  degraded: 'fetch_failed' | 'invalid' | null;
}

export function useServerLayout(options: { enabled?: boolean } = {}): ServerLayout {
  const { api, iid } = useDataEnv();
  const queryClient = useQueryClient();
  const served = useLayoutServed();
  const allowed = useSessionGate(served && (options.enabled ?? true));
  const key = qk.layout(iid);
  const query = useQuery<LayoutEntry, ApiError, LayoutGetResponse>({
    queryKey: key,
    queryFn: ({ signal }) =>
      guardedLayout(queryClient, iid, async () => {
        const held = queryClient.getQueryData<LayoutEntry>(key);
        const answer = await api.getIfChanged(
          'layoutGet',
          layoutRoutes.layoutGet.path,
          layoutRoutes.layoutGet.response,
          held?.etag ?? null,
          { signal },
        );
        if (!answer.notModified) return { snapshot: answer.data, etag: answer.etag };
        // a write may have replaced the entry while this request ran
        const kept = queryClient.getQueryData<LayoutEntry>(key) ?? held;
        if (kept === undefined) throw new TypeError('A 304 answers a request that sent a tag, and none was held');
        return kept;
      }),
    select: (entry) => entry.snapshot,
    enabled: allowed,
    staleTime: 0,
    refetchInterval: (current) =>
      current.state.data?.snapshot.enabled === false ? LAYOUT_OFF_RECHECK_MS : LAYOUT_POLL_MS,
    refetchOnWindowFocus: 'always',
  });
  const { data, error } = query;
  if (!allowed) return { layout: data, degraded: null };
  return {
    layout: data,
    degraded: error === null ? null : error.info.kind === 'contract' ? 'invalid' : 'fetch_failed',
  };
}

/** `GET /layout/layouts`: the built-in layouts and the layout files, for the switcher. */
export function useLayoutList(enabled = true): UseQueryResult<LayoutListResponse> {
  const { api, iid } = useDataEnv();
  const queryClient = useQueryClient();
  const served = useLayoutServed();
  const allowed = useSessionGate(served && enabled);
  return useQuery<LayoutListResponse>({
    queryKey: qk.layoutList(iid),
    queryFn: ({ signal }) =>
      guardedLayout(queryClient, iid, () =>
        api.get('layoutList', layoutRoutes.layoutList.path, layoutRoutes.layoutList.response, { signal }),
      ),
    enabled: allowed,
    staleTime: 0,
  });
}
