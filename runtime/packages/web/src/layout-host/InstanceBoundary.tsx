// The boundary of one panel instance: an exception in it ends at its card and touches no other panel, the terminal included.
import { useState, type ReactNode } from 'react';

import { ErrorBoundary } from '../app/ErrorBoundary.tsx';
import { CrashCard } from './CrashCard.tsx';
import type { CrashLedger } from './crash-ledger.ts';

export interface InstanceBoundaryProps {
  instanceId: string;
  ledger: CrashLedger;
  children: ReactNode;
}

function Guard({ instanceId, ledger, children }: InstanceBoundaryProps) {
  // read at the mount only: the card of the crash that trips the breaker stays, with its error
  const [wasOff] = useState(() => ledger.isOff(instanceId));
  if (wasOff) return <CrashCard instanceId={instanceId} ledger={ledger} />;
  return (
    <ErrorBoundary
      resetKeys={[]}
      fallback={({ error, reset }) => (
        <CrashCard instanceId={instanceId} ledger={ledger} error={error} onRetry={reset} />
      )}
    >
      {children}
    </ErrorBoundary>
  );
}

export function InstanceBoundary(props: InstanceBoundaryProps) {
  return <Guard key={props.instanceId} {...props} />;
}
