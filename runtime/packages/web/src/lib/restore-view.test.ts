import type { SessionSummary, TerminalRestorableResponse } from '@mcs/shared';
import { describe, expect, it } from 'vitest';

import {
  makeLinkedTerminalSession,
  makeSession,
  restorableEntryFixture,
  restorableFixture,
  sessionId,
} from '../test/fixtures/index.ts';
import { buildRestoreView, NO_RUN, type RestoreViewInput } from './restore-view.ts';
import { liveSessionOf } from './workspace-view.ts';

const RUN_ID = '0123456789ab';

function view(overrides: Partial<RestoreViewInput> = {}) {
  return buildRestoreView({
    response: restorableFixture(),
    folders: ['fixture-app-1', 'fixture-app-2'],
    live: [],
    monitor: new Map<string, SessionSummary>(),
    titles: 'all',
    hidden: new Set(),
    failures: new Map(),
    run: NO_RUN,
    dismissedRunId: '',
    ...overrides,
  });
}

const offer = { kind: 'offer', count: 2, reason: 'unclean', restorable: 2 };

describe('buildRestoreView', () => {
  it('has nothing without an answer, without a list and with the policy off', () => {
    const inert: (TerminalRestorableResponse | undefined)[] = [
      undefined,
      restorableFixture([restorableEntryFixture(1)], { available: false }),
      restorableFixture([restorableEntryFixture(1)], { policy: 'off' }),
    ];
    for (const response of inert) {
      const built = view({ response });
      expect(built.banner).toBeNull();
      expect(built.ghostsByFolder.size).toBe(0);
      expect(built.unlisted).toEqual([]);
    }
  });

  it('joins each row to its folder by folder key and offers the restore', () => {
    const built = view();
    expect([...built.ghostsByFolder.keys()]).toEqual(['fixture-app-1', 'fixture-app-2']);
    expect(built.ghostsByFolder.get('fixture-app-1')?.map((row) => row.entry.sessionId)).toEqual([sessionId(1)]);
    expect(built.unlisted).toEqual([]);
    expect(built.banner).toEqual(offer);
  });

  it('puts a row whose folder has no row, or no key, into the unlisted group', () => {
    const response = restorableFixture([
      restorableEntryFixture(1),
      restorableEntryFixture(2),
      restorableEntryFixture(3, { folderKey: null }),
    ]);
    const built = view({ response, folders: ['fixture-app-1'] });
    expect([...built.ghostsByFolder.keys()]).toEqual(['fixture-app-1']);
    expect(built.unlisted.map((row) => row.entry.sessionId)).toEqual([sessionId(2), sessionId(3)]);
  });

  it('lists no unlisted row while the folders are not known yet', () => {
    expect(view({ folders: null }).unlisted).toEqual([]);
    expect(view({ folders: null }).banner).toEqual(offer);
  });

  it('hides the banner of a dismissed run and keeps the rows; a later run shows it again', () => {
    const dismissed = view({ dismissedRunId: RUN_ID });
    expect(dismissed.banner).toBeNull();
    expect(dismissed.ghostsByFolder.size).toBe(2);
    expect(view({ dismissedRunId: 'ffffffffffff' }).banner).toEqual(offer);
  });

  it('offers only what the last run left: a row that ended in this run has no banner', () => {
    const response = restorableFixture([restorableEntryFixture(1, { origin: 'ended' })]);
    const built = view({ response });
    expect(built.banner).toBeNull();
    expect(built.ghostsByFolder.get('fixture-app-1')).toHaveLength(1);
  });

  it('drops a row that a live terminal owns, also when the server still lists it', () => {
    const live = [liveSessionOf(makeLinkedTerminalSession(1))];
    const built = view({ live });
    expect(built.ghostsByFolder.has('fixture-app-1')).toBe(false);
    expect(built.banner).toEqual({ ...offer, count: 1, restorable: 1 });
  });

  it('drops a row that was restored since the answer', () => {
    const built = view({ hidden: new Set(['r_000000000001']) });
    expect(built.ghostsByFolder.has('fixture-app-1')).toBe(false);
  });

  it('reads the title and the last activity from the monitor, else what the list saw last', () => {
    const summary = makeSession({ id: sessionId(1), label: 'FIXTURE fix rounding', labelSource: 'custom_title' });
    const built = view({ monitor: new Map([[summary.id, summary]]) });
    const [known] = built.ghostsByFolder.get('fixture-app-1') ?? [];
    expect(known).toMatchObject({ title: 'FIXTURE fix rounding', activeAt: summary.lastActivityAt });
    const [unknown] = built.ghostsByFolder.get('fixture-app-2') ?? [];
    expect(unknown).toMatchObject({ title: null, activeAt: null });
  });

  it('shows no title when the preference says so', () => {
    const summary = makeSession({ id: sessionId(1), label: 'FIXTURE fix rounding', labelSource: 'custom_title' });
    const built = view({ monitor: new Map([[summary.id, summary]]), titles: 'off' });
    expect(built.ghostsByFolder.get('fixture-app-1')?.[0]?.title).toBeNull();
  });

  it('gives each row the state of the list, of the run and of a failure', () => {
    const failure = new Error('FIXTURE failure');
    const response = restorableFixture([
      restorableEntryFixture(1),
      restorableEntryFixture(2, { status: 'checking' }),
      restorableEntryFixture(3, { status: 'blocked', blocked: 'folder_missing', forkAllowed: false }),
      restorableEntryFixture(4, { status: 'blocked', blocked: 'live_elsewhere' }),
      restorableEntryFixture(5),
      restorableEntryFixture(6),
      restorableEntryFixture(7),
    ]);
    const built = view({
      response,
      folders: [],
      run: { ...NO_RUN, queued: new Set(['r_000000000005']), starting: new Set(['r_000000000006']) },
      failures: new Map([['r_000000000007', failure]]),
    });
    expect(built.unlisted.map((row) => row.state)).toEqual([
      { kind: 'restorable' },
      { kind: 'checking' },
      { kind: 'blocked', reason: 'folder_missing', copy: false },
      { kind: 'blocked', reason: 'live_elsewhere', copy: true },
      { kind: 'queued' },
      { kind: 'starting' },
      { kind: 'failed', error: failure },
    ]);
  });

  it('counts for "Restore all" only the rows of the last run that can be restored', () => {
    const response = restorableFixture([
      restorableEntryFixture(1),
      restorableEntryFixture(2, { status: 'blocked', blocked: 'transcript_gone', forkAllowed: false }),
      restorableEntryFixture(3, { origin: 'ended' }),
    ]);
    expect(view({ response }).banner).toEqual({ ...offer, count: 2, restorable: 1 });
  });

  it('shows a run under way, then the failures it left, then the offer again', () => {
    const running = view({ run: { ...NO_RUN, progress: { done: 1, total: 2 } }, dismissedRunId: '' });
    expect(running.banner).toEqual({ kind: 'running', done: 1, total: 2 });

    const failures = new Map([['r_000000000001', new Error('FIXTURE failure')]]);
    const finished = { failed: ['r_000000000001'], limit: true };
    const failed = view({ run: { ...NO_RUN, finished }, failures });
    expect(failed.banner).toEqual({ kind: 'finished', failed: ['r_000000000001'], limit: true });
    expect(view({ run: { ...NO_RUN, finished }, failures, dismissedRunId: RUN_ID }).banner).toBeNull();
    // the failed row was forgotten or restored by hand: nothing is left of the run
    expect(view({ run: { ...NO_RUN, finished }, failures: new Map() }).banner).toEqual(offer);
  });
});
