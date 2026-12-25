// The state of the panel instances (`host.usePanelState`). It lives beside the components, so a value survives a tab switch and
// a move (a hidden panel is unmounted) and is gone on reload.
import { useCallback, useState, useSyncExternalStore } from 'react';

export interface PanelStateStore {
  /** The value of the key, or `initial` while none was written. One key holds one type: that is the caller's contract. */
  readonly read: <T>(instanceId: string, key: string, initial: T) => T;
  readonly write: (instanceId: string, key: string, value: unknown) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

type Values = ReadonlyMap<string, unknown>;

// The overload carries the contract of `read` to the type system without an assertion.
function valueOf<T>(values: Values | undefined, key: string, initial: T): T;
function valueOf(values: Values | undefined, key: string, initial: unknown): unknown {
  return values?.has(key) === true ? values.get(key) : initial;
}

export function createPanelStateStore(): PanelStateStore {
  const instances = new Map<string, Map<string, unknown>>();
  const listeners = new Set<() => void>();
  return {
    read: (instanceId, key, initial) => valueOf(instances.get(instanceId), key, initial),
    write: (instanceId, key, value) => {
      const values = instances.get(instanceId) ?? new Map<string, unknown>();
      if (values.has(key) && Object.is(values.get(key), value)) return;
      instances.set(instanceId, values.set(key, value));
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** `useState` over the store. The `initial` of the first render stays, so a fresh object in each render is harmless. */
export function usePanelStateOf<T>(
  store: PanelStateStore,
  instanceId: string,
  key: string,
  initial: T,
): readonly [T, (next: T) => void] {
  const [first] = useState(() => initial);
  const value = useSyncExternalStore(store.subscribe, () => store.read(instanceId, key, first));
  const set = useCallback(
    (next: T) => {
      store.write(instanceId, key, next);
    },
    [store, instanceId, key],
  );
  return [value, set];
}
