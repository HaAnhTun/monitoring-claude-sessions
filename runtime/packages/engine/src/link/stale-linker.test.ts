// The stale-state audit of the terminal link (ADR 0109, docs/design/stale-state-audit.md), H-6: a `claude -p` that runs
// inside the terminal writes a registry entry of its own, and that entry must never take the place of the root's.
import { FakeClock } from '@mcs/testkit';
import { describe, expect, it } from 'vitest';

import type { RegistryEntry, RegistryListing, RegistrySnapshot } from '../external/registry.ts';
import { createTerminalLinker } from './linker.ts';
import { decideLinks } from './rules.ts';
import type { RuleOptions, RuleTerminal, TerminalLinker } from './types.ts';

const NOW = Date.UTC(2026, 10, 15, 9, 0, 0);
const FOLDER = 'D:\\work\\app';
const ROOT = 100;
const CHILD = 200;
const uid = (n: number): string => `cccccccc-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

function entry(pid: number, over: Partial<RegistryEntry> = {}): RegistryEntry {
  return {
    pid,
    sessionId: uid(pid),
    status: 'busy',
    waitingFor: null,
    cwd: FOLDER,
    startedAtMs: NOW + 500,
    updatedAtMs: NOW + 500,
    kind: 'interactive',
    entrypoint: 'cli',
    alive: true,
    ...over,
  };
}

/** The nested `claude -p`: same folder, started later, a descendant of the root in the process table. */
const child = (): RegistryEntry => entry(CHILD, { entrypoint: 'sdk-cli', startedAtMs: NOW + 9000 });

function terminal(name: string, pid: number): RuleTerminal {
  return { name, pid, cwd: FOLDER, spawnedAtMs: NOW, resumeSessionId: null, fork: false, ignoreCwd: false };
}

const options = (over: Partial<RuleOptions> = {}): RuleOptions => ({
  startToleranceMs: 2000,
  claimedPids: new Set(),
  realpathOf: () => null,
  ...over,
});

const tree = (rootPid: number): Promise<ReadonlySet<number>> =>
  Promise.resolve(rootPid === ROOT ? new Set([CHILD]) : new Set<number>());

interface Harness {
  readonly linker: TerminalLinker;
  readonly clock: FakeClock;
  entries: RegistryEntry[];
}

function build(): Harness {
  const clock = new FakeClock(NOW);
  const registry: RegistrySnapshot = {
    read: (): Promise<RegistryListing> => Promise.resolve({ entries: [...harness.entries], readFailures: 0 }),
  };
  const quiet = (): void => undefined;
  const linker = createTerminalLinker({
    registry,
    tree: { descendants: tree },
    clock,
    config: { linkPollMs: 250, linkSlowPollMs: 2000, linkFastWindowMs: 30_000, linkStartToleranceMs: 2000 },
    sessionKnown: () => true,
    sessionsSince: () => [],
    hintSession: quiet,
    logger: { debug: quiet, info: quiet, warn: quiet, error: quiet },
    win32: true,
    realpath: () => Promise.resolve(null),
  });
  const harness: Harness = { linker, clock, entries: [] };
  linker.track({
    name: 'app',
    pid: ROOT,
    cwd: FOLDER,
    spawnedAtMs: NOW,
    resumeSessionId: null,
    fork: false,
    nameToken: null,
  });
  return harness;
}

describe('TC-STALE-06 a claude -p inside the terminal never takes the link', () => {
  it('the entry of the root pid wins while both exist; the child is neither linked nor ambiguous', async () => {
    const result = await decideLinks([terminal('app', ROOT)], [child(), entry(ROOT)], options(), tree);
    expect(result.verdicts.get('app')).toMatchObject({ kind: 'linked', basis: 'registry-pid', entry: { pid: ROOT } });
    expect(result.verdicts.size).toBe(1);
    expect(result.foreign.size).toBe(0);
  });

  it('the entry of the root is missing for one poll: a linked terminal keeps its session', async () => {
    const h = build();
    h.entries = [entry(ROOT)];
    await h.linker.tick();
    // an atomic rewrite of the root's file while the nested claude runs
    h.entries = [child()];
    h.clock.advance(2000);
    await h.linker.tick();
    expect(h.linker.link('app')).toMatchObject({
      status: 'linked',
      sessionId: uid(ROOT),
      claudePid: ROOT,
      previousSessionIds: [],
      registryStatus: null,
    });
    h.entries = [entry(ROOT, { status: 'idle' }), child()];
    h.clock.advance(2000);
    await h.linker.tick();
    expect(h.linker.link('app')).toMatchObject({ sessionId: uid(ROOT), claudePid: ROOT, registryStatus: 'idle' });
  });

  it('another terminal of the folder does not take the child of a linked one', async () => {
    const result = await decideLinks(
      [terminal('other', 300)],
      [child()],
      options({ claimedPids: new Set([ROOT]) }),
      tree,
    );
    expect(result.verdicts.size).toBe(0);
    expect([...result.foreign]).toEqual([CHILD]);
  });

  // The limit of the ladder, pinned: rung B cannot tell a `cmd.exe` shim from `claude.exe` itself. A terminal that was
  // never linked takes a descendant, which is what the shim route needs. A nested `claude -p` needs a turn of the root,
  // so the root's entry exists (and wins on rung A) long before such a child can.
  it('a terminal that was never linked takes a descendant entry (the shim route)', async () => {
    const result = await decideLinks([terminal('app', ROOT)], [child()], options(), tree);
    expect(result.verdicts.get('app')).toMatchObject({ kind: 'linked', basis: 'registry-tree' });
  });

  it('/clear keeps the link and records the previous session id, with the child present', async () => {
    const h = build();
    h.entries = [entry(ROOT)];
    await h.linker.tick();
    h.entries = [entry(ROOT, { sessionId: uid(7) }), child()];
    h.clock.advance(2000);
    await h.linker.tick();
    expect(h.linker.link('app')).toMatchObject({
      status: 'linked',
      sessionId: uid(7),
      previousSessionIds: [uid(ROOT)],
      basis: 'registry-pid',
      claudePid: ROOT,
    });
  });
});
