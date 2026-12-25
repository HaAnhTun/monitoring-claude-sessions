// The wiring of the customization store (CAW-116): what the layout routes see of the terminals, and when they are mounted.
import type { TerminalSessionInfo } from '@mcs/shared';
import { describe, expect, it, vi } from 'vitest';

import type { TerminalSessionsPort } from '../terminal/ports.ts';
import { adaptLiveSessions, createCustomizeModules } from './index.ts';

/** A terminal port whose every call is recorded; the calls that act on a process must never be made. */
function sessionsPort(names: readonly string[]) {
  const off = vi.fn<() => void>();
  const port = {
    list: vi.fn(() => names.map((name) => ({ name }) as TerminalSessionInfo)),
    get: vi.fn<TerminalSessionsPort['get']>(() => null),
    create: vi.fn<TerminalSessionsPort['create']>(() => Promise.reject(new Error('never'))),
    kill: vi.fn<TerminalSessionsPort['kill']>(() => Promise.resolve(false)),
    subscribe: vi.fn<TerminalSessionsPort['subscribe']>(() => off),
  } satisfies TerminalSessionsPort;
  return { port, off };
}

describe('LAY-L2e: adaptLiveSessions', () => {
  it('exposes the names and onChange only, never create or kill', () => {
    const { port, off } = sessionsPort(['demo-1', 'demo-2']);
    const live = adaptLiveSessions(port);
    expect(Object.keys(live).sort()).toEqual(['names', 'onChange']);
    expect(live.names()).toEqual(['demo-1', 'demo-2']);
    const listener = (): void => undefined;
    expect(live.onChange(listener)).toBe(off);
    expect(port.subscribe).toHaveBeenCalledExactlyOnceWith(listener);
    expect(port.get).not.toHaveBeenCalled();
    expect(port.create).not.toHaveBeenCalled();
    expect(port.kill).not.toHaveBeenCalled();
  });

  it('knows no session where the instance has no terminal host', () => {
    const live = adaptLiveSessions(null);
    expect(live.names()).toEqual([]);
    expect(() => {
      live.onChange(() => undefined)();
    }).not.toThrow();
  });
});

describe('LAY-L2e: createCustomizeModules', () => {
  it('mounts nothing without a store', () => {
    expect(createCustomizeModules({ store: null, live: adaptLiveSessions(null) })).toEqual([]);
  });
});
