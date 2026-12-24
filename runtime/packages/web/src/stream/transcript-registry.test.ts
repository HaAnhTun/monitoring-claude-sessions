import { describe, expect, it, vi } from 'vitest';

import { createTranscriptRegistry } from './transcript-registry.ts';

describe('the mounted transcripts (04 5.4)', () => {
  it('refreshes the viewer of the agent that changed, and no other', () => {
    const registry = createTranscriptRegistry();
    const main = vi.fn<() => void>();
    const sub = vi.fn<() => void>();
    registry.register('s1', 'main', main);
    registry.register('s1', 'agent-1', sub);
    registry.get('s1', 'main')?.refresh();
    expect(main).toHaveBeenCalledTimes(1);
    expect(sub).not.toHaveBeenCalled();
    expect(registry.get('s2', 'main')).toBeUndefined();
  });

  it('refreshes every viewer of a session, or every viewer there is', () => {
    const registry = createTranscriptRegistry();
    const calls: string[] = [];
    registry.register('s1', 'main', () => calls.push('a'));
    registry.register('s1', 'agent-1', () => calls.push('b'));
    registry.register('s2', 'main', () => calls.push('c'));
    registry.refreshSession('s1');
    expect(calls).toEqual(['a', 'b']);
    registry.refreshAll();
    expect(calls).toEqual(['a', 'b', 'a', 'b', 'c']);
  });

  it('forgets a viewer that left, and only that one', () => {
    const registry = createTranscriptRegistry();
    const first = vi.fn<() => void>();
    const second = vi.fn<() => void>();
    const leave = registry.register('s1', 'main', first);
    registry.register('s1', 'main', second);
    leave();
    registry.get('s1', 'main')?.refresh();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
