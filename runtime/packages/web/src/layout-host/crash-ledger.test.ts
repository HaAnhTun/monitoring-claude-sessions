// LH-08, the ledger: the third crash of one panel within the window switches it off until the page is loaded again.
import { describe, expect, it, vi } from 'vitest';

import { CRASH_LIMIT, CRASH_WINDOW_MS } from './constants.ts';
import { createCrashLedger } from './crash-ledger.ts';

function ledgerAt() {
  const clock = { now: 1000 };
  return { clock, ledger: createCrashLedger({ now: () => clock.now }) };
}

describe('LH-08 the crash ledger', () => {
  it('trips at the third crash within 60 s', () => {
    const { clock, ledger } = ledgerAt();
    expect([CRASH_LIMIT, CRASH_WINDOW_MS]).toEqual([3, 60_000]);
    expect(ledger.record('one')).toBe('retry');
    clock.now += 20_000;
    expect(ledger.record('one')).toBe('retry');
    expect(ledger.isOff('one')).toBe(false);
    clock.now += CRASH_WINDOW_MS - 20_001;
    expect(ledger.record('one')).toBe('off');
    expect(ledger.isOff('one')).toBe(true);
  });

  it('forgets a crash that is as old as the window', () => {
    const { clock, ledger } = ledgerAt();
    ledger.record('one');
    ledger.record('one');
    clock.now += CRASH_WINDOW_MS;
    expect(ledger.count('one')).toBe(0);
    expect(ledger.record('one')).toBe('retry');
    expect(ledger.count('one')).toBe(1);
  });

  it('stays off after the window has passed', () => {
    const { clock, ledger } = ledgerAt();
    for (let n = 0; n < CRASH_LIMIT; n += 1) ledger.record('one');
    clock.now += 10 * CRASH_WINDOW_MS;
    expect(ledger.isOff('one')).toBe(true);
    expect(ledger.record('one')).toBe('off');
  });

  it('counts each panel by itself', () => {
    const { ledger } = ledgerAt();
    ledger.record('one');
    ledger.record('one');
    expect(ledger.record('two')).toBe('retry');
    expect(ledger.record('one')).toBe('off');
    expect(ledger.isOff('two')).toBe(false);
  });

  it('tells its listeners, until they leave', () => {
    const { ledger } = ledgerAt();
    const listener = vi.fn();
    const leave = ledger.subscribe(listener);
    ledger.record('one');
    leave();
    ledger.record('one');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
