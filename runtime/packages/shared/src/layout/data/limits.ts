// Limits of the data panels (ADR 0131). Constants, never config keys; `sources-drift.test.ts` pins them.

export const DATA_LIMITS = {
  refreshMinSeconds: 5,
  refreshDefaultSeconds: 10,
  refreshMaxSeconds: 300,
  columnsMax: 8,
  tilesMax: 8,
  /** The largest `maxRows` of a source. */
  rowsMax: 200,
  cellCharsDefault: 80,
  cellCharsMax: 200,
  /** UTF-8 bytes of `describeSources`. */
  sourcesPrintMaxBytes: 3_600,
  /** UTF-8 bytes of `describeSource`. */
  sourcePrintMaxBytes: 4_000,
  /** Requests of the data panels in flight at once. */
  sourceConcurrency: 2,
} as const;
