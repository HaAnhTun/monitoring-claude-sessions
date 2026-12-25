import { describe, expect, it } from 'vitest';

import { FINDING_ACTIONS } from './finding-actions.ts';
import { FINDING_CODE_NAMES, FINDING_CODES } from './layout-port.ts';
import { NOT_AVAILABLE, NOT_AVAILABLE_WHY_MAX } from './not-available.ts';

describe('the findings table', () => {
  it('has exactly the finding codes, both ways', () => {
    expect(Object.keys(FINDING_ACTIONS).sort()).toEqual([...FINDING_CODE_NAMES].sort());
    expect(Object.keys(FINDING_CODES).sort()).toEqual(Object.keys(FINDING_ACTIONS).sort());
  });

  it('says one line for each', () => {
    for (const [code, { action }] of Object.entries(FINDING_ACTIONS)) {
      expect(action, code).toMatch(/^[\x20-\x7e]{1,80}$/);
    }
  });
});

describe('what is not available', () => {
  it('gives each reason in at most 80 characters, once', () => {
    for (const { id, why } of NOT_AVAILABLE) {
      expect(why.length, id).toBeLessThanOrEqual(NOT_AVAILABLE_WHY_MAX);
    }
    expect(new Set(NOT_AVAILABLE.map((entry) => entry.id)).size).toBe(NOT_AVAILABLE.length);
  });
});
