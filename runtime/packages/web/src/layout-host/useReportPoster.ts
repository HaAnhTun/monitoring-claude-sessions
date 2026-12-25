// Sends the render report (ADR 0122): after the layout hash or the state of a panel changed, and when the tab is hidden or
// shown, debounced and at most once a second. A new layout is also announced at once, before it is drawn: the server rolls a
// layout back only for a client that reported it before it failed. Never in a preview, never while customization is off, never
// retried. The client id lives in memory only. `ok: false` is for the root boundary of the host after it fell back. Panels must
// not import this module (ADR 0124).
import { layoutRoutes } from '@mcs/shared';
import type { PanelReport } from '@mcs/shared/layout';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { useApi, useIid } from '../data/hooks/useInstance.ts';
import { guardedLayout, useLayoutServed } from '../data/hooks/useServerLayout.ts';
import { useSessionGate } from '../data/hooks/useTerminalState.ts';
import { REPORT_DEBOUNCE_MS, REPORT_MIN_INTERVAL_MS } from './constants.ts';
import { renderReportOf } from './report.ts';

export interface ReportContent {
  readonly layoutHash: string;
  readonly panels: readonly PanelReport[];
}

export interface ReportPosterOptions {
  /** `null` while there is nothing to report. */
  content: ReportContent | null;
  /** A preview of a proposal is on screen. */
  preview: boolean;
  /** Customization is on. */
  enabled: boolean;
}

export interface ReportPoster {
  /** A layout is about to be drawn: sent at once, one time for each change of the hash. */
  announce: (content: ReportContent) => void;
  /** The page could not render the layout of this hash at all and fell back; sent once. */
  reportFallback: (layoutHash: string) => void;
}

function clientIdOf(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `c-${Array.from(bytes, (byte) => (byte % 36).toString(36)).join('')}`;
}

/** One per page load. */
const CLIENT_ID = clientIdOf();

type Visibility = 'visible' | 'hidden';

/**
 * A layout that is announced is not drawn yet: what the host calls mounted is what the instances before it said, so it is
 * sent as loading, with no socket. The report that follows says what was drawn (ADR 0122).
 */
const notDrawnYet = (panel: PanelReport): PanelReport =>
  panel.status === 'mounted'
    ? { ...panel, status: 'loading', ...(panel.attached === undefined ? {} : { attached: 0 }) }
    : panel;

const visibilityNow = (): Visibility => (document.visibilityState === 'hidden' ? 'hidden' : 'visible');

function subscribeVisibility(listener: () => void): () => void {
  document.addEventListener('visibilitychange', listener);
  return () => {
    document.removeEventListener('visibilitychange', listener);
  };
}

export function useReportPoster({ content, preview, enabled }: ReportPosterOptions): ReportPoster {
  const api = useApi();
  const iid = useIid();
  const queryClient = useQueryClient();
  const served = useLayoutServed();
  const active = useSessionGate(served && enabled && !preview);
  const visibility = useSyncExternalStore(subscribeVisibility, visibilityNow);
  const last = useRef<{ key: string | null; at: number }>({ key: null, at: Number.NEGATIVE_INFINITY });
  const [fallbacks] = useState(() => new Set<string>());
  const announced = useRef<{ hash: string; sent: Promise<unknown> } | null>(null);

  const post = useCallback(
    (layoutHash: string, ok: boolean, panels: readonly PanelReport[]): Promise<unknown> => {
      const body = renderReportOf({
        clientId: CLIENT_ID,
        layoutHash,
        ok,
        visibility: visibilityNow(),
        viewport: [window.innerWidth, window.innerHeight],
        panels: [...panels],
      });
      return guardedLayout(queryClient, iid, () =>
        api.post('layoutReportPost', layoutRoutes.layoutReportPost.path, body, layoutRoutes.layoutReportPost.response),
      );
    },
    [api, iid, queryClient],
  );

  // the report the server has, apart from the viewport, which alone is no reason to send one
  const key = content === null ? null : JSON.stringify([content.layoutHash, visibility, content.panels]);
  const contentRef = useRef(content);
  useEffect(() => {
    contentRef.current = content;
  });

  useEffect(() => {
    if (!active) {
      // the server forgets an old report, so the next one is sent even when nothing changed
      last.current.key = null;
      return undefined;
    }
    if (key === null || key === last.current.key) return undefined;
    const wait = Math.max(REPORT_DEBOUNCE_MS, last.current.at + REPORT_MIN_INTERVAL_MS - Date.now());
    const timer = setTimeout(() => {
      const now = contentRef.current;
      if (now === null) return;
      last.current = { key, at: Date.now() };
      // a report is a hint for the command line: a failure is not shown and not retried
      post(now.layoutHash, true, now.panels).catch(() => undefined);
    }, wait);
    return () => {
      clearTimeout(timer);
    };
  }, [active, key, post]);

  const announce = useCallback<ReportPoster['announce']>(
    ({ layoutHash, panels }) => {
      if (!active || announced.current?.hash === layoutHash) return;
      // what was sent before no longer counts: the report of what gets mounted follows, a second later at the earliest
      last.current = { key: null, at: Date.now() };
      announced.current = {
        hash: layoutHash,
        sent: post(layoutHash, true, panels.map(notDrawnYet)).catch(() => undefined),
      };
    },
    [active, post],
  );

  const reportFallback = useCallback(
    (layoutHash: string) => {
      if (!active || fallbacks.has(layoutHash)) return;
      fallbacks.add(layoutHash);
      // after the announcement of this layout, which the server has to have first
      const before = announced.current?.hash === layoutHash ? announced.current.sent : Promise.resolve();
      before.then(() => post(layoutHash, false, [])).catch(() => undefined);
    },
    [active, fallbacks, post],
  );

  return { announce, reportFallback };
}
