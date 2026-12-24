// @vitest-environment node
import type { TokenUsage } from '@mcs/shared';
import { describe, expect, it } from 'vitest';

import { tokenParts } from './token-parts.ts';

function usage(over: Partial<TokenUsage> = {}): TokenUsage {
  return {
    input: 0,
    output: 0,
    cacheCreation: 0,
    cacheRead: 0,
    total: 0,
    missing: { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 },
    turns: 1,
    synthetic: 0,
    unfinalized: 0,
    completeness: 'complete',
    scannedPct: null,
    lowerBound: false,
    ...over,
  };
}

describe('tokenParts', () => {
  it('groups the numbers as out, new input (input plus cache creation) and cache read', () => {
    const u = usage({ input: 100, cacheCreation: 900, output: 2000, cacheRead: 5000000 });
    expect(tokenParts(u)).toEqual({ out: 2000, newInput: 1000, cacheRead: 5000000 });
  });

  it('keeps an unknown part null (UI-I9), never zero', () => {
    const u = usage({ input: null, cacheCreation: 900, output: 2000, cacheRead: null });
    expect(tokenParts(u)).toEqual({ out: 2000, newInput: null, cacheRead: null });
    const onlyCacheCreationMissing = usage({ input: 5, cacheCreation: null, output: 1, cacheRead: 0 });
    expect(tokenParts(onlyCacheCreationMissing)?.newInput).toBeNull();
  });

  it('keeps a real zero as 0', () => {
    expect(tokenParts(usage())).toEqual({ out: 0, newInput: 0, cacheRead: 0 });
  });

  it('has no parts for missing usage', () => {
    expect(tokenParts(null)).toBeNull();
    expect(tokenParts(undefined)).toBeNull();
  });
});
