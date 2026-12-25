// The one object a panel learns about its host (ADR 0124), built per instance, and the context that hands it down. Of the
// workspace only `session.selected` and `folder` are passed on, copied and frozen: the session flows stay in the panels
// `terminal/` and `projects/`.
import { createContext } from 'react';

import type { PanelHost } from '../panels-registry/types.ts';
import { usePanelStateOf, type PanelStateStore } from './panel-state.ts';

/** What the renderer gives for one instance. */
export interface PanelHostParts extends Omit<PanelHost, 'usePanelState'> {
  readonly state: PanelStateStore;
}

/** A log code, so no sentence, path or name reaches a log. */
const LOG_CODE = /^[a-z][a-z0-9_.-]{0,63}$/;

export function createPanelHost({ state, size, context, log, navigate, ...parts }: PanelHostParts): PanelHost {
  const { instanceId } = parts;
  return Object.freeze({
    ...parts,
    size: Object.freeze({ ...size }),
    context: Object.freeze({
      session: Object.freeze({ selected: context.session.selected }),
      folder: context.folder,
    }),
    navigate: Object.freeze({ ...navigate }),
    usePanelState: <T>(key: string, initial: T) => usePanelStateOf(state, instanceId, key, initial),
    log: (code: string) => {
      log(LOG_CODE.test(code) ? code : 'log_code_invalid');
    },
  });
}

export const PanelHostContext = createContext<PanelHost | null>(null);
