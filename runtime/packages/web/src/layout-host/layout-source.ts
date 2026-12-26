// Which layout the host draws (ADR 0126, 0127): the applied one of the server while customization is on, else the built-in
// default; while a proposal is previewed, its candidate. Customization is off until the person turns it on; while it is off, and
// while the server gives no answer, the page is the built-in default, and `useServerLayout` asks again every
// `LAYOUT_OFF_RECHECK_MS`.
import { DEFAULT_LAYOUT, type LayoutDocument, type LayoutGetResponse, type Proposal } from '@mcs/shared/layout';
import { useMemo } from 'react';

import { useAuthSession } from '../data/hooks/useAuth.ts';
import { usePreviewProposal } from '../data/hooks/usePreviewProposal.ts';
import { useLayoutServed, useServerLayout } from '../data/hooks/useServerLayout.ts';
import type { ServerAvailability } from './resolve-instances.ts';

export interface LayoutCandidate {
  readonly document: LayoutDocument;
  /** `embedded`: compiled into the page and not checked again. The others are checked before they are drawn. */
  readonly origin: 'embedded' | 'server' | 'preview';
  /** What the server says about each instance of the applied layout; absent for the others. */
  readonly availability?: ServerAvailability | undefined;
}

export const EMBEDDED_LAYOUT: LayoutCandidate = Object.freeze({ document: DEFAULT_LAYOUT, origin: 'embedded' });

/** The layout an answer of `GET /layout` asks for; `undefined` is no answer yet. */
export function candidateOf(answer: LayoutGetResponse | undefined): LayoutCandidate {
  if (answer?.enabled !== true) return EMBEDDED_LAYOUT;
  return { document: answer.document, origin: 'server', availability: answer.panels };
}

export interface ActivePreview {
  readonly pid: string;
  /** `unavailable`: the proposal is gone, resolved, or has no document that can be drawn. */
  readonly status: 'loading' | 'ready' | 'unavailable';
  readonly proposal: Proposal | undefined;
}

export interface ActiveLayout {
  readonly candidate: LayoutCandidate;
  /** The answer of `GET /layout`, while this browser may read and change the layout. */
  readonly snapshot: LayoutGetResponse | undefined;
  /** Set while a proposal is previewed: nothing that may act is mounted then. */
  readonly preview: ActivePreview | null;
}

/** `pid`: of `?preview=`; it is ignored while customization is off and where the layout routes cannot be asked. */
export function useActiveLayout(pid: string | null): ActiveLayout {
  const { layout } = useServerLayout();
  const served = useLayoutServed();
  // What is drawn follows the session, not the gate of the requests: that closes while the session is being ended
  const allowed = useAuthSession().data?.authenticated === true && served;
  const previewed = allowed && layout?.enabled !== false ? pid : null;
  const { data, isError } = usePreviewProposal(previewed);
  // a stale proposal can still be looked at; an applied or rejected one is over
  const drawable = previewed !== null && (data?.status === 'pending' || data?.status === 'stale') ? data.doc : null;
  const live = useMemo(() => candidateOf(layout), [layout]);
  const candidate = useMemo<LayoutCandidate>(
    () => (drawable === null ? live : { document: drawable, origin: 'preview' }),
    [drawable, live],
  );
  let preview: ActivePreview | null = null;
  if (previewed !== null) {
    let status: ActivePreview['status'] = data !== undefined || isError ? 'unavailable' : 'loading';
    if (drawable !== null) status = 'ready';
    preview = { pid: previewed, status, proposal: data };
  }
  return { candidate, snapshot: allowed ? layout : undefined, preview };
}
