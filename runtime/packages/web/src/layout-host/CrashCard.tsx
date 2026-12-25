// What stands where a panel threw: the name and the message of the error (never a stack, never data) and, until the breaker
// trips, a way to try again. One card is mounted per caught crash, and it is the card that counts it.
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import { Button } from '../components/Button.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import type { CrashLedger } from './crash-ledger.ts';
import { messages } from './i18n.ts';
import { useRenderMark } from './render-facts.ts';
import { useScopedT } from './scoped-i18n.ts';

export interface CrashCardProps {
  instanceId: string;
  ledger: CrashLedger;
  /** Absent for a panel that was already off when it was to be mounted: nothing crashed now. */
  error?: Error;
  onRetry?: () => void;
}

export function CrashCard({ instanceId, ledger, error, onRetry }: CrashCardProps) {
  const t = useScopedT(messages);
  useRenderMark(instanceId, 'crashed');
  const off = useSyncExternalStore(ledger.subscribe, () => ledger.isOff(instanceId));
  // an alert for a new crash only: one that repeats, and a panel that is found switched off, are told politely
  const [first] = useState(() => error !== undefined && ledger.count(instanceId) === 0);
  const counted = useRef(false);
  // a layout effect, so the card of the last crash is never painted with a button; the ref keeps StrictMode to one count
  useLayoutEffect(() => {
    if (error === undefined || counted.current) return;
    counted.current = true;
    ledger.record(instanceId);
  }, [error, instanceId, ledger]);
  return (
    <div role={first ? 'alert' : 'status'}>
      <EmptyState
        headingLevel={2}
        icon="alert"
        title={t('crash.title')}
        announce={false}
        secondary={off || onRetry === undefined ? undefined : <Button onClick={onRetry}>{t('crash.retry')}</Button>}
      >
        {off ? <p>{t('crash.off')}</p> : null}
        {error === undefined ? null : <code>{`${error.name}: ${error.message}`}</code>}
      </EmptyState>
    </div>
  );
}
