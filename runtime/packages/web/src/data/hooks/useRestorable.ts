// The restore list (ADR 0113): the conversations that were open before and can be offered for resume, and the forget of rows of
// it. Both are session routes, so nothing is asked without the cookie and a 401 locks the page. A restore itself is the resume of
// `useTerminalActions.ts`: there is no write here that starts anything.
import { routes, type TerminalRestorableResponse } from '@mcs/shared';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import type { ApiError } from '../api-errors.ts';
import { qk } from '../query-keys.ts';
import { useDataEnv } from './useInstance.ts';
import { lockOnAccessRequired, useSessionGate } from './useTerminalState.ts';

export const RESTORABLE_POLL_MS = 15_000;

export function useRestorable(): UseQueryResult<TerminalRestorableResponse> {
  const { api, iid } = useDataEnv();
  const queryClient = useQueryClient();
  const allowed = useSessionGate(true);
  return useQuery<TerminalRestorableResponse>({
    queryKey: qk.restorable(iid),
    queryFn: async ({ signal }) => {
      try {
        const route = routes.terminalRestorable;
        return await api.get('terminalRestorable', route.path, route.response, { signal });
      } catch (error) {
        lockOnAccessRequired(queryClient, iid, error);
        throw error;
      }
    },
    enabled: allowed,
    staleTime: 2000,
    refetchInterval: RESTORABLE_POLL_MS,
  });
}

/** `POST /terminal/restorable/forget`: idempotent, never retried. */
export function useForgetRestorable() {
  const { api, iid } = useDataEnv();
  const queryClient = useQueryClient();
  return useMutation<unknown, ApiError, { ids: readonly string[] }>({
    mutationFn: async ({ ids }) => {
      try {
        const route = routes.terminalRestorableForget;
        return await api.post('terminalRestorableForget', route.path, { ids }, route.response);
      } catch (error) {
        lockOnAccessRequired(queryClient, iid, error);
        throw error;
      }
    },
    retry: false,
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: qk.restorable(iid) });
    },
  });
}
