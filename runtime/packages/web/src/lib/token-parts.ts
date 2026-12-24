// The token groups of ADR 0074 decision 5 as pure numbers; `TokenFigures` and the Analytics page word and format them.
import type { TokenUsage } from '@mcs/shared';

export interface TokenParts {
  out: number | null;
  newInput: number | null;
  cacheRead: number | null;
}

/**
 * Token groups shown to the user: never "processed", three separate numbers. out = output, new input = input +
 * cacheCreation, cache read = cacheRead. A group with an unknown (null) member is null.
 */
export function tokenParts(u: TokenUsage | null | undefined): TokenParts | null {
  if (u === null || u === undefined) return null;
  return {
    out: u.output,
    newInput: u.input === null || u.cacheCreation === null ? null : u.input + u.cacheCreation,
    cacheRead: u.cacheRead,
  };
}
