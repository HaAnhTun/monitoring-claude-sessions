// The view of agent control (ADR 0116): the mode, the grants without any secret, what they control and when a sign-in link was
// last made. The shell reads it on every page, so it polls by itself; the `control` frame of the terminal events feed patches the
// same cache entry while the Workspace page is open (`useTerminalEvents`).
import { routes, type ControlView } from '@mcs/shared';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import { qk } from '../query-keys.ts';
import { useDataEnv, useInstance } from './useInstance.ts';
import { lockOnAccessRequired, useSessionGate } from './useTerminalState.ts';

/** While the switch is off nothing happens by itself: a slow poll is enough to see that another window turned it on. */
export const CONTROL_POLL_OFF_MS = 60_000;
/** While it is on (or paused) a person watches what scripts do. */
export const CONTROL_POLL_ON_MS = 5000;

/** `GET /terminal/control/state`, only on a user instance whose browser holds the session; a 401 locks the page. */
export function useControlState(): UseQueryResult<ControlView> {
  const { api, iid } = useDataEnv();
  const queryClient = useQueryClient();
  const user = useInstance().data?.kind === 'user';
  const allowed = useSessionGate(user);
  return useQuery<ControlView>({
    queryKey: qk.controlState(iid),
    queryFn: async ({ signal }) => {
      try {
        const route = routes.controlState;
        return await api.get('controlState', route.path, route.response, { signal });
      } catch (error) {
        lockOnAccessRequired(queryClient, iid, error);
        throw error;
      }
    },
    enabled: allowed,
    staleTime: 2000,
    refetchInterval: (query) =>
      (query.state.data?.mode ?? 'off') === 'off' ? CONTROL_POLL_OFF_MS : CONTROL_POLL_ON_MS,
  });
}
