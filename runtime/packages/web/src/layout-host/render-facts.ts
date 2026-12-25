// What the drawn panels say about themselves for the render report (ADR 0122): whether the module of an instance is there,
// whether it crashed, and, for a terminal, what its view shows and how many of its sockets are open. A fact is gone when what
// said it is unmounted. Ids, states and counts only: no name, no title and no text can be put into it.
import { createContext, useContext, useLayoutEffect } from 'react';

export interface ViewFact {
  /** `empty`: the pane shows no session, so there is nothing to attach to. */
  readonly state: 'loading' | 'empty' | 'shown';
  /** The open sockets of the view. */
  readonly attached: number;
}

export interface InstanceFacts {
  readonly loaded?: true | undefined;
  readonly crashed?: true | undefined;
  readonly view?: ViewFact | undefined;
}

export interface RenderFacts {
  readonly set: <K extends keyof InstanceFacts>(id: string, key: K, value: InstanceFacts[K]) => void;
  readonly get: (id: string) => InstanceFacts | undefined;
  readonly subscribe: (listener: () => void) => () => void;
  /** Grows with every change. */
  readonly version: () => number;
}

export function createRenderFacts(): RenderFacts {
  const facts = new Map<string, InstanceFacts>();
  const listeners = new Set<() => void>();
  let version = 0;
  return {
    set: (id, key, value) => {
      const last = facts.get(id);
      if (last?.[key] === value) return;
      facts.set(id, { ...last, [key]: value });
      version += 1;
      for (const listener of [...listeners]) listener();
    },
    get: (id) => facts.get(id),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    version: () => version,
  };
}

/** `null` outside a layout host, as in the tests of one panel: nothing is told then. */
export const RenderFactsContext = createContext<RenderFacts | null>(null);

/** Says that the instance `id` is loaded, or crashed, while the caller is mounted. */
export function useRenderMark(id: string, key: 'loaded' | 'crashed'): void {
  const facts = useContext(RenderFactsContext);
  useLayoutEffect(() => {
    if (facts === null) return undefined;
    facts.set(id, key, true);
    return () => {
      facts.set(id, key, undefined);
    };
  }, [facts, id, key]);
}

/** Says what the terminal view of the instance `id` shows while the caller is mounted. */
export function useRenderView(id: string, state: ViewFact['state'], attached: number): void {
  const facts = useContext(RenderFactsContext);
  useLayoutEffect(() => {
    facts?.set(id, 'view', { state, attached });
  }, [facts, id, state, attached]);
  useLayoutEffect(
    () => () => {
      facts?.set(id, 'view', undefined);
    },
    [facts, id],
  );
}
