// Renders one data hook of the web under Node, inside the providers the app gives it, so that a test drives the hook's own
// query function (CAW-173: the panel parser and the cursor restart live in the hooks). The test imports `dom.ts` first.
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { createElement } from 'react';

import type { ApiClient } from '../../src/data/api-client.ts';
import { ApiContext, InstanceIdContext } from '../../src/data/hooks/useInstance.ts';
import { createQueryClient } from '../../src/data/query-client.ts';

export interface RenderedHook<T> {
  readonly client: QueryClient;
  /** The value the hook returned at its latest render; `undefined` before the first one. */
  current(): T | undefined;
  unmount(): void;
}

export async function renderHook<T>(hook: () => T, env: { api: ApiClient; iid: string }): Promise<RenderedHook<T>> {
  const { createRoot } = await import('react-dom/client');
  const client = createQueryClient();
  const seen: { value?: T } = {};
  function Probe(): null {
    seen.value = hook();
    return null;
  }
  const root = createRoot(document.createElement('div'));
  root.render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        ApiContext,
        { value: env.api },
        createElement(InstanceIdContext, { value: env.iid }, createElement(Probe)),
      ),
    ),
  );
  return {
    client,
    current: () => seen.value,
    unmount: () => {
      root.unmount();
      client.clear();
    },
  };
}
