// What a person does with agent control (ADR 0116): the switch, Pause and resume, a new grant, its end and taking a session
// back. Writes never retry, the answer that carries the new view goes into the cache at once, and a 401 locks the page. A new
// grant is asked for with the client directly, never with a mutation, so that its bearer is in no cache of the page.
import { routes, type ControlCreateGrantBody, type ControlView, type ErrorCode, type GrantView } from '@mcs/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import type { MessageKey, TFunction } from '../../i18n/types.ts';
import { ApiError, describeApiError } from '../api-errors.ts';
import { pathFor } from '../endpoints.ts';
import { qk } from '../query-keys.ts';
import { useDataEnv } from './useInstance.ts';
import { lockOnAccessRequired } from './useTerminalState.ts';

const ERROR_KEYS = {
  control_disabled: 'control.error.control_disabled',
  grant_required: 'control.error.grant_required',
  grant_scope: 'control.error.grant_scope',
  control_budget: 'control.error.control_budget',
  prompt_invalid: 'control.error.prompt_invalid',
  prompt_unverified: 'control.error.prompt_unverified',
  session_busy: 'control.error.session_busy',
  session_blocked: 'control.error.session_blocked',
  not_observable: 'control.error.not_observable',
  human_active: 'control.error.human_active',
  prompt_stalled: 'control.error.prompt_stalled',
  interrupt_stalled: 'control.error.interrupt_stalled',
  session_replaced: 'control.error.session_replaced',
  taken_over: 'control.error.taken_over',
  spawn_launch_unsafe: 'control.error.spawn_launch_unsafe',
  grant_not_found: 'control.error.grant_not_found',
} as const satisfies Partial<Record<ErrorCode, MessageKey>>;

function isControlCode(code: ErrorCode): code is keyof typeof ERROR_KEYS {
  return Object.hasOwn(ERROR_KEYS, code);
}

/**
 * A failure as a sentence of the catalogue: one of its own for each code of agent control, the common words for any other. The
 * server's text is never quoted for a code of agent control.
 */
export function describeControlError(error: Error, t: TFunction): string {
  const code = error instanceof ApiError ? error.info.code : null;
  if (code !== null && isControlCode(code)) return t(ERROR_KEYS[code]);
  return describeApiError(error, t) ?? '';
}

export interface ControlActions {
  setMode: (mode: 'on' | 'off') => void;
  pause: () => void;
  resume: () => void;
  revoke: (id: string) => void;
  takeOver: (name: string) => void;
  /** The one answer that carries the bearer. It rejects with the `ApiError`; the caller shows it. */
  createScriptGrant: (body: ControlCreateGrantBody) => Promise<{ grant: GrantView; bearer: string }>;
  isPending: boolean;
  /** The failure of the last write that was not a new grant. */
  error: ApiError | null;
}

export function useControlActions(): ControlActions {
  const { api, iid } = useDataEnv();
  const queryClient = useQueryClient();

  /** A read in flight may hold an older view: it is cancelled before the newer one goes in. */
  const apply = useCallback(
    async (view: ControlView): Promise<void> => {
      await queryClient.cancelQueries({ queryKey: qk.controlState(iid) });
      queryClient.setQueryData<ControlView>(qk.controlState(iid), view);
    },
    [queryClient, iid],
  );
  const refresh = useCallback((): void => {
    void queryClient.invalidateQueries({ queryKey: qk.controlState(iid) });
  }, [queryClient, iid]);

  const { mutate, isPending, error } = useMutation<unknown, ApiError, () => Promise<unknown>>({
    mutationFn: async (write) => {
      try {
        return await write();
      } catch (failure) {
        lockOnAccessRequired(queryClient, iid, failure);
        refresh();
        throw failure;
      }
    },
  });

  return {
    setMode: (mode) => {
      const route = routes.controlSetMode;
      mutate(async () => apply(await api.post('controlSetMode', route.path, { mode }, route.response)));
    },
    pause: () => {
      const route = routes.controlPause;
      mutate(async () => apply(await api.post('controlPause', route.path, {}, route.response)));
    },
    resume: () => {
      const route = routes.controlResume;
      mutate(async () => apply(await api.post('controlResume', route.path, {}, route.response)));
    },
    revoke: (id) => {
      const route = routes.controlRevokeGrant;
      mutate(async () => {
        await api.post('controlRevokeGrant', pathFor('controlRevokeGrant', route, { id }), {}, route.response);
        refresh();
      });
    },
    takeOver: (name) => {
      const route = routes.controlTakeOver;
      mutate(async () => {
        await api.post('controlTakeOver', pathFor('controlTakeOver', route, { name }), {}, route.response);
        refresh();
      });
    },
    createScriptGrant: async (body) => {
      const route = routes.controlCreateGrant;
      try {
        return await api.post('controlCreateGrant', route.path, body, route.response);
      } catch (failure) {
        lockOnAccessRequired(queryClient, iid, failure);
        throw failure;
      } finally {
        refresh();
      }
    },
    isPending,
    error,
  };
}
