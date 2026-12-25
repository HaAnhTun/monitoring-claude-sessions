// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ANNOUNCE_DEDUPE_MS, ANNOUNCE_DELAY_MS, createAnnouncer } from './announce.ts';

describe('announcer', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function make() {
    const texts: string[] = [];
    const announcer = createAnnouncer({
      setText: (t) => {
        texts.push(t);
      },
    });
    return { texts, announcer };
  }

  it('clears the region, then sets the message after 30 ms', () => {
    expect(ANNOUNCE_DELAY_MS).toBe(30);
    const { texts, announcer } = make();
    expect(announcer.announce('Theme dark')).toBe(true);
    expect(texts).toEqual(['']);
    vi.advanceTimersByTime(29);
    expect(texts).toEqual(['']);
    vi.advanceTimersByTime(1);
    expect(texts).toEqual(['', 'Theme dark']);
  });

  it('drops an identical message within 500 ms unless forced', () => {
    expect(ANNOUNCE_DEDUPE_MS).toBe(500);
    const { texts, announcer } = make();
    expect(announcer.announce('Refreshing')).toBe(true);
    vi.advanceTimersByTime(100);
    expect(announcer.announce('Refreshing')).toBe(false);
    expect(announcer.announce('Refreshing', { force: true })).toBe(true);
    vi.advanceTimersByTime(40);
    expect(texts).toEqual(['', 'Refreshing', '', 'Refreshing']);
  });

  it('announces the same message again after the dedupe window', () => {
    const { texts, announcer } = make();
    announcer.announce('Copied');
    vi.advanceTimersByTime(600);
    expect(announcer.announce('Copied')).toBe(true);
    vi.advanceTimersByTime(40);
    expect(texts.filter((t) => t === 'Copied')).toHaveLength(2);
  });

  it('a different message is never deduplicated and the newest message wins', () => {
    const { texts, announcer } = make();
    announcer.announce('One');
    announcer.announce('Two');
    vi.advanceTimersByTime(40);
    expect(texts).toEqual(['', '', 'Two']);
  });

  const ALERT = { alert: true } as const;

  it('a later message does not replace a pending alert; it follows once the alert has been shown', () => {
    const { texts, announcer } = make();
    announcer.announce('Alert: idle', ALERT);
    expect(announcer.announce('Ingestion degraded')).toBe(true);
    vi.advanceTimersByTime(ANNOUNCE_DELAY_MS);
    expect(texts).toEqual(['', 'Alert: idle']);
    vi.advanceTimersByTime(ANNOUNCE_DELAY_MS - 1);
    expect(texts).toEqual(['', 'Alert: idle']);
    vi.advanceTimersByTime(1 + ANNOUNCE_DELAY_MS);
    expect(texts).toEqual(['', 'Alert: idle', '', 'Ingestion degraded']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not clear an alert the region was just given', () => {
    const { texts, announcer } = make();
    announcer.announce('Alert: idle', ALERT);
    vi.advanceTimersByTime(ANNOUNCE_DELAY_MS + 1);
    announcer.announce('Copied');
    expect(texts).toEqual(['', 'Alert: idle']);
    vi.advanceTimersByTime(2 * ANNOUNCE_DELAY_MS);
    expect(texts).toEqual(['', 'Alert: idle', '', 'Copied']);
  });

  it('an alert never waits, and only the newest of the waiting messages follows it', () => {
    const { texts, announcer } = make();
    announcer.announce('Alert: first', ALERT);
    announcer.announce('One');
    announcer.announce('Two');
    announcer.announce('Alert: first; second', ALERT);
    vi.advanceTimersByTime(ANNOUNCE_DELAY_MS);
    expect(texts).toEqual(['', '', 'Alert: first; second']);
    vi.advanceTimersByTime(2 * ANNOUNCE_DELAY_MS);
    expect(texts).toEqual(['', '', 'Alert: first; second', '', 'Two']);
  });

  it('holds nothing back once an alert has had its time', () => {
    const { texts, announcer } = make();
    announcer.announce('Alert: idle', ALERT);
    vi.advanceTimersByTime(2 * ANNOUNCE_DELAY_MS);
    announcer.announce('Copied');
    expect(texts).toEqual(['', 'Alert: idle', '']);
    vi.advanceTimersByTime(ANNOUNCE_DELAY_MS);
    expect(texts).toEqual(['', 'Alert: idle', '', 'Copied']);
  });

  // React Strict Mode disposes and then keeps using the same announcer.
  it('dispose drops the waiting message, and the announcer still speaks afterwards', () => {
    const { texts, announcer } = make();
    announcer.announce('Alert: idle', ALERT);
    announcer.announce('Waiting');
    announcer.dispose();
    vi.advanceTimersByTime(100);
    expect(texts).toEqual(['']);
    announcer.announce('Later');
    vi.advanceTimersByTime(2 * ANNOUNCE_DELAY_MS);
    expect(texts).toEqual(['', '', 'Later']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores empty messages and dispose cancels the pending update', () => {
    const { texts, announcer } = make();
    expect(announcer.announce('')).toBe(false);
    expect(texts).toEqual([]);
    announcer.announce('Pending');
    announcer.dispose();
    vi.advanceTimersByTime(100);
    expect(texts).toEqual(['']);
    expect(vi.getTimerCount()).toBe(0);
  });
});
