import { describe, expect, it } from 'vitest';

import { LEASE_MAX_MS } from '../terminal/session.ts';
import { VERIFIED_PROMPT_PROFILE } from './prompt-profile.ts';
import { HUMAN_ACTIVE_MS, STALL_POLL_MS, STALL_TIMEOUT_MS, humanIsActive } from './timing.ts';

describe('TC-CTL-19 timing of agent control', () => {
  it('counts a person as typing for 8 seconds after the last keystroke', () => {
    expect(HUMAN_ACTIVE_MS).toBe(8000);
    expect(humanIsActive(null, 1_000_000)).toBe(false);
    expect(humanIsActive(10_000, 10_000)).toBe(true);
    expect(humanIsActive(10_000, 17_999)).toBe(true);
    expect(humanIsActive(10_000, 18_000)).toBe(false);
  });

  it('counts a stamp from the future (a clock that went back) as typing', () => {
    expect(humanIsActive(20_000, 10_000)).toBe(true);
  });

  it('keeps the pause before CR well inside the life of a lease', () => {
    expect(VERIFIED_PROMPT_PROFILE.submitDelayMs * 2).toBeLessThan(LEASE_MAX_MS);
  });

  it('looks for the start of a turn several times before it calls the prompt stalled', () => {
    expect(STALL_TIMEOUT_MS / STALL_POLL_MS).toBeGreaterThanOrEqual(10);
  });
});
