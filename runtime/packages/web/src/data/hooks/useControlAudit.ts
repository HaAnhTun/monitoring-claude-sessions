// The newest lines of the audit of agent control (ADR 0118): metadata only. Asked only while somebody looks at them.
import { routes, type ControlAuditResponseSchema } from '@mcs/shared';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import { qk } from '../query-keys.ts';
import { useDataEnv } from './useInstance.ts';
import { lockOnAccessRequired, useSessionGate } from './useTerminalState.ts';

/** The most lines one read may carry (`CONTROL_LIMITS.auditTailMax`). */
export const AUDIT_LIMIT = 200;

export type ControlAudit = ReturnType<typeof ControlAuditResponseSchema.parse>;

export function useControlAudit(wanted: boolean): UseQueryResult<ControlAudit> {
  const { api, iid } = useDataEnv();
  const queryClient = useQueryClient();
  const allowed = useSessionGate(wanted);
  return useQuery<ControlAudit>({
    queryKey: qk.controlAudit(iid),
    queryFn: async ({ signal }) => {
      try {
        const route = routes.controlAudit;
        return await api.get('controlAudit', route.path, route.response, { signal, query: { limit: AUDIT_LIMIT } });
      } catch (error) {
        lockOnAccessRequired(queryClient, iid, error);
        throw error;
      }
    },
    enabled: allowed,
    staleTime: 0,
  });
}
