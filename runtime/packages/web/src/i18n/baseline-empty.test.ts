// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { LITERAL_BASELINE } from './literal-baseline.ts';

// The end state of the ratchet (ADR 0072 decision 6): every source file takes its words from the catalogue, so
// `no-literal-text.test.ts` runs strict. A new literal is converted, never listed.

describe('the literal-text baseline', () => {
  it('is empty: no file may hold user-facing text written in the code', () => {
    expect(LITERAL_BASELINE).toEqual([]);
  });
});
