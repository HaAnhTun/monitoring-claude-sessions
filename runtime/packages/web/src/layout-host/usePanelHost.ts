// The hooks of the host: the host object of the panel around the caller, and the status a panel reports to its frame.
import { useCallback, useContext, useState } from 'react';

import type { PanelViewStatus } from '../lib/panel-status.ts';
import type { PanelHost } from '../panels-registry/types.ts';
import { PanelHostContext } from './host-context.ts';

export function usePanelHost(): PanelHost {
  const host = useContext(PanelHostContext);
  if (host === null) throw new Error('usePanelHost: no panel host around');
  return host;
}

/**
 * The status of one instance for its frame and for `host.setStatus`: `null` while the panel has reported none. A report that
 * says the same as the last one changes nothing, so a panel may report from an effect that runs on every render.
 */
export function useInstanceStatus(): readonly [PanelViewStatus | null, (status: PanelViewStatus) => void] {
  const [status, setStatus] = useState<PanelViewStatus | null>(null);
  const report = useCallback((next: PanelViewStatus) => {
    setStatus((last) => (JSON.stringify(last) === JSON.stringify(next) ? last : next));
  }, []);
  return [status, report];
}
