// The body of `caw.health`: the cards of the Health section of Settings. The host draws the card and the heading (`frame`).
import { useEffect } from 'react';

import { useHealth } from '../../data/hooks/useHealth.ts';
import { HealthPanel } from '../../pages/settings/HealthPanel.tsx';
import type { PanelProps } from '../types.ts';

export default function HealthBody({ host }: PanelProps) {
  // the same query as the cards, read here only for the status line of the frame
  const health = useHealth();
  const { setStatus } = host;
  const asOf = health.dataUpdatedAt;
  const refreshFailing = health.isError;
  useEffect(() => {
    if (asOf === 0) return;
    setStatus(
      refreshFailing
        ? { kind: 'error', message: { key: 'panels.status.loadFailed' }, lastGoodAt: asOf }
        : { kind: 'ok', asOf },
    );
  }, [setStatus, asOf, refreshFailing]);

  return <HealthPanel />;
}
