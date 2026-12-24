// The view status of a workspace panel (04-ui.md 4.4.1): maps the TanStack query state of `usePanel` and the wire envelope of
// 06 3.3 to what the panel frame shows. Pure: the clock and `staleAfterMs` are arguments. It holds no words: the text of the
// server is passed on as it came, and the frame words the rest in the language of the page (ADR 0072 decision 5).
import type { PanelResponse } from '@mcs/shared';

import { ApiError } from '../data/api-errors.ts';
import type { MessageKey } from '../i18n/types.ts';

/** One source of a partial answer that is not ok. */
export interface PanelNote {
  /** English, as the server said it: the source, its status and its message. */
  text: string;
  /** When the source was last sampled; null when it never was. */
  sampledAt: string | null;
}

/** Why a panel failed: the English text of the server or of the failed request, or a message of the catalogue. */
export type PanelErrorMessage =
  string | { key: Extract<MessageKey, 'panels.status.noData' | 'panels.status.loadFailed'> };

/** UI-only view status; named apart from the wire type `PanelStatus` (`ok | partial | error`) so they never collide. */
export type PanelViewStatus =
  | { kind: 'ok'; asOf: number }
  | { kind: 'loading' }
  /** Some sources are not ok; the data is shown with these notes. */
  | { kind: 'partial'; asOf: number; notes: PanelNote[] }
  | { kind: 'error'; message: PanelErrorMessage; lastGoodAt: number | null }
  | { kind: 'stale'; asOf: number };

/** The part of the TanStack query state `toPanelViewStatus` reads. */
export interface PanelQueryState {
  data: PanelResponse | undefined;
  error: unknown;
  isFetching: boolean;
  /** Epoch milliseconds of the last successful fetch, 0 when there was none. */
  dataUpdatedAt: number;
}

/** `404 panel_disabled`: the config changed under the page, so the panel is removed instead of showing an error. */
export function isPanelDisabled(error: unknown): boolean {
  return error instanceof ApiError && error.info.code === 'panel_disabled';
}

function notesOf(response: PanelResponse): PanelNote[] {
  return (
    response.sources
      // A source the configuration switched off is not a problem and is not reported.
      .filter((source) => source.status !== 'ok' && source.status !== 'disabled')
      .map((source) => {
        const state = `${source.source}: ${source.status}`;
        return {
          text: source.message === null ? state : `${state}, ${source.message}`,
          sampledAt: source.sampledAt,
        };
      })
  );
}

function firstMessage(response: PanelResponse): PanelErrorMessage {
  for (const source of response.sources) {
    if (source.message !== null) return source.message;
  }
  return { key: 'panels.status.noData' };
}

/** Rules 1-6 of 04 4.4.1, in order. */
export function toPanelViewStatus(q: PanelQueryState, now: number, staleAfterMs: number): PanelViewStatus {
  if (q.error !== null && q.error !== undefined) {
    const message: PanelErrorMessage = q.error instanceof Error ? q.error.message : { key: 'panels.status.loadFailed' };
    return {
      kind: 'error',
      message,
      lastGoodAt: q.data === undefined || q.dataUpdatedAt <= 0 ? null : q.dataUpdatedAt,
    };
  }
  const response = q.data;
  if (response === undefined) return { kind: 'loading' };
  if (response.status === 'error') return { kind: 'error', message: firstMessage(response), lastGoodAt: null };
  const parsed = Date.parse(response.generatedAt);
  const asOf = Number.isNaN(parsed) ? 0 : parsed;
  if (now - asOf > staleAfterMs) return { kind: 'stale', asOf };
  return response.status === 'partial' ? { kind: 'partial', asOf, notes: notesOf(response) } : { kind: 'ok', asOf };
}
