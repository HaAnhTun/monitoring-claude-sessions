// The run-time slots (ADR 0122): which live session each slot of the layout shows. The names come from the session-tier
// route, never from the layout document (invariant I2). Binding and clearing are the person's own clicks; neither starts nor
// stops a process. Only the terminal panel reads this among the panels (ADR 0124).
import { layoutRoutes } from '@mcs/shared';
import type { SlotsResponse } from '@mcs/shared/layout';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { pathFor } from '../data/endpoints.ts';
import { useDataEnv } from '../data/hooks/useInstance.ts';
import { guardedLayout, useLayoutServed, useServerLayout } from '../data/hooks/useServerLayout.ts';
import { useSessionGate } from '../data/hooks/useTerminalState.ts';
import { qk } from '../data/query-keys.ts';

export interface SlotBindings {
  /** `off`: this instance serves no layout, or customization is off. */
  status: 'off' | 'loading' | 'ready';
  sessionOf: (slot: string) => string | undefined;
  /** The sessions some slot holds. */
  taken: ReadonlySet<string>;
  bind: (slot: string, session: string) => void;
  clear: (slot: string) => void;
  /** The last bind or clear did not happen. */
  failed: boolean;
}

export function useSlotBindings(): SlotBindings {
  const { api, iid } = useDataEnv();
  const queryClient = useQueryClient();
  const served = useLayoutServed();
  const { layout } = useServerLayout();
  const on = served && layout?.enabled === true;
  const allowed = useSessionGate(on);
  const revision = layout?.revision ?? 0;
  const key = qk.layoutSlots(iid, revision);
  const query = useQuery<SlotsResponse>({
    queryKey: key,
    queryFn: ({ signal }) =>
      guardedLayout(queryClient, iid, () =>
        api.get('layoutSlots', layoutRoutes.layoutSlots.path, layoutRoutes.layoutSlots.response, { signal }),
      ),
    enabled: allowed,
    staleTime: 0,
    placeholderData: keepPreviousData,
  });

  // the answer goes into the cache at once; the layout is read again because its revision moved
  const written = (slots: SlotsResponse['slots']) => {
    queryClient.setQueryData<SlotsResponse>(key, { slots });
    void queryClient.invalidateQueries({ queryKey: qk.layout(iid), exact: true });
  };
  const refused = () => {
    void queryClient.invalidateQueries({ queryKey: qk.layout(iid) });
  };
  const bind = useMutation({
    mutationFn: ({ slot, session }: { slot: string; session: string }) =>
      guardedLayout(queryClient, iid, () =>
        api.post(
          'layoutSlotBind',
          pathFor('layoutSlotBind', layoutRoutes.layoutSlotBind, { slot }),
          { session },
          layoutRoutes.layoutSlotBind.response,
        ),
      ),
    retry: false,
    onSuccess: ({ slots }) => {
      written(slots);
    },
    onError: refused,
  });
  const clear = useMutation({
    mutationFn: (slot: string) =>
      guardedLayout(queryClient, iid, () =>
        api.post(
          'layoutSlotClear',
          pathFor('layoutSlotClear', layoutRoutes.layoutSlotClear, { slot }),
          {},
          layoutRoutes.layoutSlotClear.response,
        ),
      ),
    retry: false,
    onSuccess: ({ slots }) => {
      written(slots);
    },
    onError: refused,
  });

  const slots = on ? query.data?.slots : undefined;
  return {
    status: !served || layout?.enabled === false ? 'off' : slots === undefined ? 'loading' : 'ready',
    sessionOf: (slot) => slots?.[slot]?.session,
    taken: new Set(Object.values(slots ?? {}).map((binding) => binding.session)),
    bind: (slot, session) => {
      clear.reset();
      bind.mutate({ slot, session });
    },
    clear: (slot) => {
      bind.reset();
      clear.mutate(slot);
    },
    failed: bind.isError || clear.isError,
  };
}
