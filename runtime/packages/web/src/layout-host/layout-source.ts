// Which layout the host draws (ADR 0126): the applied one of the server while customization is on, else the built-in default.
// Customization is off until the person turns it on; while it is off, and while the server gives no answer, the page is the
// built-in default, and `useServerLayout` asks again every `LAYOUT_OFF_RECHECK_MS`.
import { DEFAULT_LAYOUT, type LayoutDocument, type LayoutGetResponse } from '@mcs/shared/layout';
import { useMemo } from 'react';

import { useServerLayout } from '../data/hooks/useServerLayout.ts';
import type { ServerAvailability } from './resolve-instances.ts';

export interface LayoutCandidate {
  readonly document: LayoutDocument;
  /** `embedded`: compiled into the page and not checked again. `server`: checked before it is drawn. */
  readonly origin: 'embedded' | 'server';
  /** What the server says about each instance; absent for the built-in layout. */
  readonly availability?: ServerAvailability | undefined;
}

export const EMBEDDED_LAYOUT: LayoutCandidate = Object.freeze({ document: DEFAULT_LAYOUT, origin: 'embedded' });

/** The layout an answer of `GET /layout` asks for; `undefined` is no answer yet. */
export function candidateOf(answer: LayoutGetResponse | undefined): LayoutCandidate {
  if (answer?.enabled !== true) return EMBEDDED_LAYOUT;
  return { document: answer.document, origin: 'server', availability: answer.panels };
}

export function useActiveLayout(): LayoutCandidate {
  const { layout } = useServerLayout();
  return useMemo(() => candidateOf(layout), [layout]);
}
