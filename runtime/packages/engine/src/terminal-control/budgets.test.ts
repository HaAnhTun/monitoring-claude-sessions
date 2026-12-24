import { describe, expect, it } from 'vitest';

import { CONTROL_LIMITS, type GrantBudgets } from '@mcs/shared';

import { budgetError, checkPrompt, checkSpawn, checkWait, newRequestBucket, takeRequest } from './budgets.ts';

const BUDGETS: GrantBudgets = { maxChildren: 3, maxLive: 2, maxPrompts: 5, promptsPerMinute: 2 };
const NOW = 1_000_000;

describe('TC-CTL-23 the budget of spawning', () => {
  const spawn = { budgets: BUDGETS, childrenUsed: 0, liveChildren: 0, liveTerminals: 0, maxSessions: 8 };

  it('allows a spawn inside every limit', () => {
    expect(checkSpawn(spawn)).toBeNull();
  });

  it('names the limit that is reached: children in the life of the grant, children alive, the slot of a person', () => {
    expect(checkSpawn({ ...spawn, childrenUsed: 3 })).toBe('children');
    expect(checkSpawn({ ...spawn, liveChildren: 2 })).toBe('live');
    // One slot of terminal.maxSessions stays free for a person.
    expect(checkSpawn({ ...spawn, liveTerminals: 6 })).toBeNull();
    expect(checkSpawn({ ...spawn, liveTerminals: 7 })).toBe('slots');
    expect(checkSpawn({ ...spawn, budgets: { ...BUDGETS, maxChildren: 0 } })).toBe('children');
  });

  it('answers control_budget with the name of the budget and no value', () => {
    expect(budgetError('slots')).toMatchObject({
      code: 'control_budget',
      details: [{ path: 'budget', issue: 'slots' }],
    });
  });
});

describe('TC-CTL-24 the budgets of prompts, waits and requests', () => {
  const prompt = { budgets: BUDGETS, promptsUsed: 0, promptTimes: [] as number[], bytes: 1, now: NOW };

  it('counts prompts in the life of the grant and in the last 60 seconds', () => {
    expect(checkPrompt(prompt)).toBeNull();
    expect(checkPrompt({ ...prompt, promptsUsed: 5 })).toBe('prompts');
    expect(checkPrompt({ ...prompt, promptTimes: [NOW - 59_999, NOW - 1] })).toBe('rate');
    expect(checkPrompt({ ...prompt, promptTimes: [NOW - 60_000, NOW - 1] })).toBeNull();
  });

  it('counts a stamp ahead of the clock (the clock went back) as made now', () => {
    expect(checkPrompt({ ...prompt, promptTimes: [NOW + 3_600_000, NOW + 3_600_000] })).toBe('rate');
  });

  it('refuses a prompt over the byte limit', () => {
    expect(checkPrompt({ ...prompt, bytes: CONTROL_LIMITS.promptMaxBytes })).toBeNull();
    expect(checkPrompt({ ...prompt, bytes: CONTROL_LIMITS.promptMaxBytes + 1 })).toBe('bytes');
  });

  it('allows 4 waits per grant and 16 per instance', () => {
    expect(checkWait({ grantWaits: 3, instanceWaits: 15 })).toBeNull();
    expect(checkWait({ grantWaits: 4, instanceWaits: 0 })).toBe('waits');
    expect(checkWait({ grantWaits: 0, instanceWaits: 16 })).toBe('waits');
  });

  it('lets a burst of 40 requests pass, then 20 per second', () => {
    let bucket = newRequestBucket(NOW);
    const take = (now: number): boolean => {
      const answer = takeRequest(bucket, now);
      bucket = answer.bucket;
      return answer.ok;
    };
    for (let index = 0; index < CONTROL_LIMITS.requestsBurst; index += 1) expect(take(NOW)).toBe(true);
    expect(take(NOW)).toBe(false);
    for (let index = 0; index < CONTROL_LIMITS.requestsPerSecond; index += 1) expect(take(NOW + 1000)).toBe(true);
    expect(take(NOW + 1000)).toBe(false);
    // A clock that went back refills nothing and breaks nothing.
    expect(take(NOW)).toBe(false);
    expect(take(NOW + 1100)).toBe(true);
  });
});
