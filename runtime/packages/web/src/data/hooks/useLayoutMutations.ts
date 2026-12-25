// The changes of the layout that a person makes (ADR 0123, 0127): apply or reject a proposal, a resize, switch, undo, reset and
// the switch of customization itself. No write is retried. The snapshot a write answers goes into the cache at once, after the
// poll in flight is cancelled, so the person sees the change without waiting and no older answer brings the old layout back.
// A refused write reads the layout again. Panels must not import this module (ADR 0124).
import { layoutRoutes } from '@mcs/shared';
import type { LayoutGetResponse, LayoutOpsBody, MutationResponse, SnapshotResponse } from '@mcs/shared/layout';
import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query';

import type { ApiClient } from '../api-client.ts';
import type { ApiError } from '../api-errors.ts';
import { pathFor } from '../endpoints.ts';
import { qk } from '../query-keys.ts';
import { useDataEnv } from './useInstance.ts';
import { guardedLayout, type LayoutEntry } from './useServerLayout.ts';

type Write<Input, Answer> = UseMutationResult<Answer, ApiError, Input>;

function useLayoutWrite<Input, Answer extends { snapshot: LayoutGetResponse }>(
  send: (api: ApiClient, input: Input) => Promise<Answer>,
): Write<Input, Answer> {
  const { api, iid } = useDataEnv();
  const queryClient = useQueryClient();
  return useMutation<Answer, ApiError, Input>({
    mutationFn: (input) => guardedLayout(queryClient, iid, () => send(api, input)),
    retry: false,
    onSuccess: async ({ snapshot }) => {
      const key = qk.layout(iid);
      await queryClient.cancelQueries({ queryKey: key, exact: true });
      queryClient.setQueryData<LayoutEntry>(key, { snapshot, etag: null });
      void queryClient.invalidateQueries({ queryKey: qk.layoutList(iid) });
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: qk.layout(iid) });
    },
  });
}

export interface LayoutMutations {
  /** `candidateHash`: of the document the person saw, so what is applied is what was shown. */
  apply: Write<{ pid: string; candidateHash: string }, MutationResponse>;
  /** `restoreFile`: an edited layout file gets the applied layout back. */
  reject: Write<{ pid: string; restoreFile?: boolean }, SnapshotResponse>;
  ops: Write<LayoutOpsBody, MutationResponse>;
  switchTo: Write<{ id: string }, MutationResponse>;
  /** Without `to`: the revision before the applied one. `baseHash`: refused when the layout changed since. */
  undo: Write<{ to?: number; baseHash?: string }, MutationResponse>;
  reset: Write<{ id: string }, MutationResponse>;
  setEnabled: Write<{ enabled: boolean }, SnapshotResponse>;
}

export function useLayoutMutations(): LayoutMutations {
  const apply = useLayoutWrite((api, { pid, candidateHash }: { pid: string; candidateHash: string }) =>
    api.post(
      'layoutProposalApply',
      pathFor('layoutProposalApply', layoutRoutes.layoutProposalApply, { pid }),
      { candidateHash },
      layoutRoutes.layoutProposalApply.response,
    ),
  );
  const reject = useLayoutWrite((api, { pid, restoreFile }: { pid: string; restoreFile?: boolean }) =>
    api.post(
      'layoutProposalReject',
      pathFor('layoutProposalReject', layoutRoutes.layoutProposalReject, { pid }),
      { restoreFile },
      layoutRoutes.layoutProposalReject.response,
    ),
  );
  const ops = useLayoutWrite((api, body: LayoutOpsBody) =>
    api.post('layoutOps', layoutRoutes.layoutOps.path, body, layoutRoutes.layoutOps.response, {
      maxBodyBytes: layoutRoutes.layoutOps.maxBodyBytes,
    }),
  );
  const switchTo = useLayoutWrite((api, body: { id: string }) =>
    api.post('layoutSwitch', layoutRoutes.layoutSwitch.path, body, layoutRoutes.layoutSwitch.response),
  );
  const undo = useLayoutWrite((api, body: { to?: number; baseHash?: string }) =>
    api.post('layoutUndo', layoutRoutes.layoutUndo.path, body, layoutRoutes.layoutUndo.response),
  );
  const reset = useLayoutWrite((api, body: { id: string }) =>
    api.post('layoutReset', layoutRoutes.layoutReset.path, body, layoutRoutes.layoutReset.response),
  );
  const setEnabled = useLayoutWrite((api, body: { enabled: boolean }) =>
    api.post('layoutSettings', layoutRoutes.layoutSettings.path, body, layoutRoutes.layoutSettings.response),
  );
  return { apply, reject, ops, switchTo, undo, reset, setEnabled };
}
