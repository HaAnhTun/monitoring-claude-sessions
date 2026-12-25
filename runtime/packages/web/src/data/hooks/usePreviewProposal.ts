// One proposed change with its document, its changes and its findings (ADR 0123, 0127): what a preview renders and what the
// proposal bar reads the assumptions from. A read; a preview writes nothing.
import { layoutRoutes } from '@mcs/shared';
import type { Proposal, ProposalResponse } from '@mcs/shared/layout';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import type { ApiError } from '../api-errors.ts';
import { pathFor } from '../endpoints.ts';
import { qk } from '../query-keys.ts';
import { useDataEnv } from './useInstance.ts';
import { guardedLayout, useLayoutServed } from './useServerLayout.ts';
import { useSessionGate } from './useTerminalState.ts';

/** `pid`: `null` while there is nothing to read. A text that is no proposal id is a not-found answer without a request. */
export function usePreviewProposal(pid: string | null): UseQueryResult<Proposal> {
  const { api, iid } = useDataEnv();
  const queryClient = useQueryClient();
  const served = useLayoutServed();
  const allowed = useSessionGate(served && pid !== null);
  return useQuery<ProposalResponse, ApiError, Proposal>({
    queryKey: qk.layoutProposal(iid, pid ?? ''),
    queryFn: ({ signal }) =>
      guardedLayout(queryClient, iid, () =>
        api.get(
          'layoutProposalGet',
          pathFor('layoutProposalGet', layoutRoutes.layoutProposalGet, { pid: pid ?? '' }),
          layoutRoutes.layoutProposalGet.response,
          { signal },
        ),
      ),
    select: (response) => response.proposal,
    enabled: allowed,
    staleTime: 0,
  });
}
