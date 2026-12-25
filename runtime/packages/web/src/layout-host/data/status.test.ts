import { describe, expect, it } from 'vitest';

import { toSourceStatus, type SourceQueryState } from './status.ts';

const state = (patch: Partial<SourceQueryState> = {}): SourceQueryState => ({
  invalid: false,
  hasData: false,
  error: null,
  failureCount: 0,
  dataUpdatedAt: 0,
  ...patch,
});

describe('toSourceStatus', () => {
  it('DP-07 is loading before the first answer and ok with the time of the data after it', () => {
    expect(toSourceStatus(state())).toEqual({ kind: 'loading' });
    expect(toSourceStatus(state({ failureCount: 1 }))).toEqual({ kind: 'loading' });
    expect(toSourceStatus(state({ hasData: true, dataUpdatedAt: 5000 }))).toEqual({ kind: 'ok', asOf: 5000 });
  });

  it('DP-07 is stale while a refresh fails and older data is shown', () => {
    expect(toSourceStatus(state({ hasData: true, dataUpdatedAt: 5000, failureCount: 2 }))).toEqual({
      kind: 'stale',
      asOf: 5000,
    });
  });

  it('DP-07 is an error when the request gave up, with the time of the data that is kept', () => {
    const error = new Error('Cannot reach the monitor');
    expect(toSourceStatus(state({ error }))).toEqual({ kind: 'error', message: error.message, lastGoodAt: null });
    expect(toSourceStatus(state({ error, hasData: true, dataUpdatedAt: 5000, failureCount: 4 }))).toEqual({
      kind: 'error',
      message: error.message,
      lastGoodAt: 5000,
    });
  });

  it('DP-07 is an error without a request when the config asks for something that may not be asked', () => {
    expect(toSourceStatus(state({ invalid: true }))).toEqual({
      kind: 'error',
      message: { key: 'panels.status.loadFailed' },
      lastGoodAt: null,
    });
  });
});
