// The query of a data source as the status the frame of a panel shows. Pure, and it holds no words. More rows on the server
// than the panel shows is not a status: the view model says it and the view draws it.
import type { PanelViewStatus } from '../../lib/panel-status.ts';

export interface SourceQueryState {
  /** The config asks for something that may not be asked: no request is made. */
  readonly invalid: boolean;
  /** An answer was received; it is kept while later requests fail. */
  readonly hasData: boolean;
  /** The request gave up, after its retries. */
  readonly error: Error | null;
  /** Failed attempts of the request in flight. */
  readonly failureCount: number;
  /** Epoch milliseconds of the last answer, 0 when there was none. */
  readonly dataUpdatedAt: number;
}

export function toSourceStatus(state: SourceQueryState): PanelViewStatus {
  const { invalid, hasData, error, failureCount, dataUpdatedAt } = state;
  if (invalid) return { kind: 'error', message: { key: 'panels.status.loadFailed' }, lastGoodAt: null };
  if (error !== null) {
    return { kind: 'error', message: error.message, lastGoodAt: hasData ? dataUpdatedAt : null };
  }
  if (!hasData) return { kind: 'loading' };
  return { kind: failureCount > 0 ? 'stale' : 'ok', asOf: dataUpdatedAt };
}
