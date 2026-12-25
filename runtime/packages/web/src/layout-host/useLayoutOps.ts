// Persisting a resize (ADR 0120, 0127): the person's own gesture on a splitter is its own consent, so it is written as
// resize operations without a proposal. The events of one split are coalesced, at most one request is in flight, and each one
// names the hash of the layout the gesture was made on: a layout that changed elsewhere wins and the size is not saved.
// Panels must not import this module (ADR 0124).
import type { LayoutGetResponse, SplitNode } from '@mcs/shared/layout';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiError } from '../data/api-errors.ts';
import { useIid } from '../data/hooks/useInstance.ts';
import { useLayoutMutations } from '../data/hooks/useLayoutMutations.ts';
import type { LayoutEntry } from '../data/hooks/useServerLayout.ts';
import { qk } from '../data/query-keys.ts';
import { RESIZE_DEBOUNCE_MS } from './constants.ts';
import { addressesOf, planResize, type ChildAddress, type ChildSize } from './resize-ops.ts';

/** A key of the host catalogue: why the last size was not saved. */
export type ResizeNote = 'resize.stale' | 'resize.notSaved';

export interface LayoutOpsWriter {
  /** What a renderer calls on every layout change of a split; only a change the person made is written. */
  resize: (split: SplitNode, sizes: readonly ChildSize[], meta: { readonly isUserInteraction: boolean }) => void;
  /** `null` while the last write was fine. */
  note: ResizeNote | null;
}

interface Gesture {
  readonly addresses: readonly ChildAddress[];
  readonly sizes: readonly ChildSize[];
  /** The hash of the layout the gesture was made on. */
  base: string;
  /** `null` once it waited long enough. */
  timer: ReturnType<typeof setTimeout> | null;
}

export function useLayoutOps(): LayoutOpsWriter {
  const iid = useIid();
  const queryClient = useQueryClient();
  const write = useLayoutMutations().ops.mutateAsync;
  const [note, setNote] = useState<ResizeNote | null>(null);
  const gestures = useRef(new Map<string, Gesture>());
  const sending = useRef(false);

  const served = useCallback(
    (): LayoutGetResponse | undefined => queryClient.getQueryData<LayoutEntry>(qk.layout(iid))?.snapshot,
    [queryClient, iid],
  );

  const send = useCallback(
    async (gesture: Gesture): Promise<void> => {
      const layout = served();
      const plan = layout?.hash === gesture.base ? planResize(layout.document, gesture.addresses, gesture.sizes) : null;
      if (plan === null || plan.status === 'gone') {
        setNote('resize.stale');
        await queryClient.invalidateQueries({ queryKey: qk.layout(iid), exact: true });
        return;
      }
      if (plan.status === 'inexact') setNote('resize.notSaved');
      if (plan.status !== 'ops') return;
      try {
        const { snapshot } = await write({ baseHash: gesture.base, ops: plan.ops });
        // what was dragged while this request ran was dragged on the layout it produced
        for (const waiting of gestures.current.values()) {
          if (waiting.base === gesture.base) waiting.base = snapshot.hash;
        }
        setNote(null);
      } catch (error) {
        const stale = error instanceof ApiError && error.info.code === 'layout_stale';
        setNote(stale ? 'resize.stale' : 'resize.notSaved');
      }
    },
    [served, write, queryClient, iid],
  );

  const drain = useCallback(async (): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    try {
      for (;;) {
        const due = [...gestures.current].find(([, gesture]) => gesture.timer === null);
        if (due === undefined) return;
        gestures.current.delete(due[0]);
        await send(due[1]);
      }
    } finally {
      sending.current = false;
    }
  }, [send]);

  // the timers run the newest `drain`, not the one of the render that started them
  const latest = useRef(drain);
  useEffect(() => {
    latest.current = drain;
  }, [drain]);

  useEffect(() => {
    const waiting = gestures.current;
    return () => {
      for (const { timer } of waiting.values()) if (timer !== null) clearTimeout(timer);
      waiting.clear();
    };
  }, []);

  const resize = useCallback<LayoutOpsWriter['resize']>(
    (split, sizes, meta) => {
      if (!meta.isUserInteraction) return;
      const layout = served();
      if (layout?.enabled !== true) return;
      const addresses = addressesOf(split);
      const key = JSON.stringify(addresses);
      const earlier = gestures.current.get(key);
      if (earlier !== undefined && earlier.timer !== null) clearTimeout(earlier.timer);
      const gesture: Gesture = { addresses, sizes, base: layout.hash, timer: null };
      gesture.timer = setTimeout(() => {
        gesture.timer = null;
        void latest.current();
      }, RESIZE_DEBOUNCE_MS);
      gestures.current.set(key, gesture);
    },
    [served],
  );

  return { resize, note };
}
