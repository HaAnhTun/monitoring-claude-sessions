// The slot table (ADR 0122): memory only, one slot per session, untouched by every change of a layout (invariant I4).
import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { FakeClock, FIXTURE_EPOCH_MS, useTempDirs } from '@mcs/testkit';
import { BOOTSTRAP_PANEL_FACTS, MAX_SLOTS, createStaticCatalogue } from '@mcs/shared/layout';
import { describe, expect, it } from 'vitest';

import { resolveWorkspace } from '../workspace/paths.ts';
import { CustomizeError, openCustomizeStore } from './index.ts';
import { createSlotTable } from './slots.ts';

const temp = useTempDirs();

/** The names and the text of every file under a folder. */
const everything = (dir: string): string =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((name) => {
      const file = path.join(dir, name);
      return statSync(file).isFile() ? `${name}\n${readFileSync(file, 'utf8')}` : name;
    })
    .join('\n');

const table = () => {
  const clock = new FakeClock(FIXTURE_EPOCH_MS);
  return { clock, slots: createSlotTable(clock) };
};

describe('LAY-L2c: the slot table', () => {
  it('binds a session to a slot with the time', () => {
    const { slots } = table();
    expect(slots.snapshot()).toEqual({});
    expect(slots.bind('a', 'api-1')).toEqual({ movedFrom: null });
    expect(slots.snapshot()).toEqual({ a: { session: 'api-1', boundAt: '2026-01-01T00:00:00.000Z' } });
  });

  it('holds a session in one slot: binding it elsewhere moves it', () => {
    const { clock, slots } = table();
    slots.bind('a', 'api-1');
    slots.bind('b', 'api-2');
    clock.advance(1_000);
    expect(slots.bind('b', 'api-1')).toEqual({ movedFrom: 'a' });
    expect(slots.snapshot()).toEqual({ b: { session: 'api-1', boundAt: '2026-01-01T00:00:01.000Z' } });
  });

  it('counts a change only when something changed', () => {
    const { clock, slots } = table();
    slots.bind('a', 'api-1');
    const version = slots.version;
    clock.advance(1_000);
    expect(slots.bind('a', 'api-1')).toEqual({ movedFrom: null });
    expect(slots.clear('b')).toBe(false);
    expect(slots.sweep(['api-1'])).toEqual([]);
    expect(slots.version).toBe(version);
    expect(slots.snapshot()['a']?.boundAt).toBe('2026-01-01T00:00:00.000Z');
    slots.bind('a', 'api-2');
    expect(slots.version).toBeGreaterThan(version);
  });

  it('clears a slot, once or twice', () => {
    const { slots } = table();
    slots.bind('a', 'api-1');
    expect(slots.clear('a')).toBe(true);
    expect(slots.clear('a')).toBe(false);
    expect(slots.snapshot()).toEqual({});
  });

  it('sweeps the bindings of sessions that ended', () => {
    const { slots } = table();
    slots.bind('a', 'api-1');
    slots.bind('b', 'api-2');
    slots.bind('c', 'api-3');
    const version = slots.version;
    expect(slots.sweep(new Set(['api-2']))).toEqual(['a', 'c']);
    expect(Object.keys(slots.snapshot())).toEqual(['b']);
    expect(slots.version).toBeGreaterThan(version);
  });

  it('holds 32 slots and refuses one more, but moves and rebinds when full', () => {
    const { slots } = table();
    expect(MAX_SLOTS).toBe(32);
    for (let i = 0; i < MAX_SLOTS; i += 1) slots.bind(`s${String(i)}`, `run-${String(i)}`);
    const before = slots.snapshot();
    expect(() => slots.bind('more', 'run-more')).toThrow(new CustomizeError('slots_full'));
    expect(slots.snapshot()).toEqual(before);
    expect(slots.bind('s0', 'run-more')).toEqual({ movedFrom: null });
    expect(slots.bind('more', 'run-1')).toEqual({ movedFrom: 's1' });
    expect(Object.keys(slots.snapshot())).toHaveLength(MAX_SLOTS);
  });

  it('refuses a slot id and a session name that do not match their patterns', () => {
    const { slots } = table();
    expect(() => slots.bind('../up', 'api-1')).toThrow(RangeError);
    expect(() => slots.bind('a', 'no spaces')).toThrow(RangeError);
    expect(slots.snapshot()).toEqual({});
  });

  it('hands out a copy', () => {
    const { slots } = table();
    slots.bind('a', 'api-1');
    const copy = slots.snapshot() as Record<string, unknown>;
    delete copy['a'];
    expect(Object.keys(slots.snapshot())).toEqual(['a']);
  });

  it('is untouched by every change of the layout, and no file holds a session name (I4)', async () => {
    const root = path.join(temp('customize-slots').path, 'instances');
    mkdirSync(path.join(root, 'user'), { recursive: true });
    const ws = resolveWorkspace(root, 'user');
    const clock = new FakeClock(FIXTURE_EPOCH_MS);
    const catalogue = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS);
    const store = openCustomizeStore({ ws, clock, catalogue: () => catalogue });
    await store.load();
    store.slots.bind('a', 'canary-session-1');
    const bound = store.slots.snapshot();
    const hash = (): string => store.snapshot().hash;

    await store.applyOps({ baseHash: hash(), ops: [{ op: 'hide', panel: 'projects' }] });
    await store.applyOps({ baseHash: hash(), ops: [{ op: 'show', panel: 'projects' }] });
    await store.applyOps({ baseHash: hash(), ops: [{ op: 'move', panel: 'projects', side: 'right' }] });
    await store.undo();
    await store.reset('default');
    await store.propose({ source: 'agent', ops: [{ op: 'hide', panel: 'projects' }] });
    await store.updateSettings({ enabled: true });
    await store.load();

    expect(store.slots.snapshot()).toEqual(bound);
    expect(everything(ws.dir)).toContain('caw.revision/1');
    expect(everything(ws.dir)).not.toContain('canary-session-1');
  });
});
