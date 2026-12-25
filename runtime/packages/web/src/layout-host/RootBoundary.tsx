// The boundary around the whole drawn layout (ADR 0126): an exception outside every panel boundary, such as one of the
// splitter library, is reported once to the host, which then draws the last layout that worked. It draws nothing itself.
import { useLayoutEffect, type ReactNode } from 'react';

import { ErrorBoundary } from '../app/ErrorBoundary.tsx';

function Crashed({ onCrash }: { onCrash: () => void }) {
  useLayoutEffect(() => {
    onCrash();
  }, [onCrash]);
  return null;
}

export function RootBoundary({ onCrash, children }: { onCrash: () => void; children: ReactNode }) {
  return (
    <ErrorBoundary resetKeys={[]} fallback={() => <Crashed onCrash={onCrash} />}>
      {children}
    </ErrorBoundary>
  );
}
