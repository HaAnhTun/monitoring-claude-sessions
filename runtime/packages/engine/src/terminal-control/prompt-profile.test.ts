// The profile is a copy of what spike B measured: these tests read the recorded row, so that a new record of the spike cannot
// leave the constant behind.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { VERIFIED_PROMPT_PROFILE } from './prompt-profile.ts';

const results = readFileSync(
  fileURLToPath(new URL('../../../../../docs/design/spike-results.md', import.meta.url)),
  'utf8',
);
const rowOfSpikeB = results.split('\n').find((line) => line.startsWith('| B |')) ?? '';

describe('TC-CTL-13 the verified prompt profile', () => {
  it('is enabled by the recorded spike row: pass, with its date and its claude version', () => {
    const cells = rowOfSpikeB.split('|').map((cell) => cell.trim());
    expect(cells[3]).toBe('pass');
    expect(VERIFIED_PROMPT_PROFILE.verifiedAt).toBe(cells[4]);
    expect(VERIFIED_PROMPT_PROFILE.claudeVersion).toBe(/`claude` (\d+\.\d+\.\d+)/.exec(cells[6] ?? '')?.[1]);
  });

  it('refuses every leading character that spike B tried and did not find safe in every client', () => {
    const table = results.slice(results.indexOf('The first character of a pasted prompt'));
    for (const char of ['/', '!', '#', '&']) {
      expect(table).toContain(`| \`${char}\``);
      expect(VERIFIED_PROMPT_PROFILE.leadingModeChars).toContain(char);
    }
  });

  it('delivers as measured: a bracketed paste, then CR after the pause, from the registry alone on a fresh child', () => {
    expect(VERIFIED_PROMPT_PROFILE).toMatchObject({
      pasteMode: 'bracketed',
      submitDelayMs: 300,
      readySettleMs: 1000,
      readyFromRegistryOnly: true,
      extraBoundaryKey: null,
    });
  });

  it('cannot be changed at run time', () => {
    expect(Object.isFrozen(VERIFIED_PROMPT_PROFILE)).toBe(true);
    expect(Object.isFrozen(VERIFIED_PROMPT_PROFILE.leadingModeChars)).toBe(true);
  });
});
