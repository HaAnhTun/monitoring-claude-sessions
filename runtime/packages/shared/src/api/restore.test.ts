// The contract of the restore list (ADR 0113, design "continuity" section 2.7): strict schemas, closed reasons, the limits.
import { describe, expect, it } from 'vitest';

import {
  RESTORE_ENTRY_ID_RE,
  RESTORE_ENTRY_TTL_DAYS,
  RESTORE_MAX_ENTRIES,
  RESTORE_ORIGINS,
  RESTORE_REASONS,
  RESTORE_STATUSES,
  RestorableEntrySchema,
  RestoreBlockReasonSchema,
  RestoreEntryIdSchema,
  RestoreForgetBodySchema,
  RestoreForgetResponseSchema,
  RestoreLastRunSchema,
  RestoreReasonSchema,
  TerminalRestorableResponseSchema,
} from './restore.ts';
import { RESUME_REASONS } from './folders.ts';

// FIXTURE: invented data for tests
const entry = {
  id: 'r_0123456789ab',
  sessionId: '00000000-0000-4000-8000-000000000001',
  name: 'app',
  path: 'D:\\work\\app',
  folderKey: 'd--work-app',
  startedAt: '2026-11-14T20:01:00.000Z',
  lastSeenAt: '2026-11-14T23:58:31.000Z',
  origin: 'previous',
  status: 'restorable',
  blocked: null,
  forkAllowed: false,
};
const lastRun = {
  id: '5be0c3a9d812',
  endedAt: '2026-11-15T01:12:09.000Z',
  reason: 'unclean',
  forced: false,
  terminals: 5,
};
const response = {
  available: true,
  policy: 'ask',
  lastRun,
  entries: [entry],
  spacingMs: 400,
  maxSessions: 8,
  generatedAt: '2026-11-15T07:41:12.345Z',
};

describe('restore contract: constants', () => {
  it('holds 64 entries for 14 days and names the closed lists', () => {
    expect(RESTORE_MAX_ENTRIES).toBe(64);
    expect(RESTORE_ENTRY_TTL_DAYS).toBe(14);
    expect(RESTORE_REASONS).toEqual(['stop', 'restart', 'upgrade', 'signal', 'unclean']);
    expect(RESTORE_STATUSES).toEqual(['restorable', 'checking', 'blocked']);
    expect(RESTORE_ORIGINS).toEqual(['previous', 'ended']);
  });

  it('an entry id is r_ and twelve lower case hex characters', () => {
    expect(RESTORE_ENTRY_ID_RE.test('r_0123456789ab')).toBe(true);
    for (const bad of ['r_0123456789a', 'r_0123456789abc', 'r_0123456789AB', '0123456789ab', 'x_0123456789ab', '']) {
      expect(RestoreEntryIdSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('a reason is one of the five; a block reason is a resume reason but never live_in_terminal', () => {
    expect(RestoreReasonSchema.safeParse('unclean').success).toBe(true);
    expect(RestoreReasonSchema.safeParse('crash').success).toBe(false);
    expect([...RestoreBlockReasonSchema.options].sort()).toEqual(
      RESUME_REASONS.filter((reason) => reason !== 'live_in_terminal').sort(),
    );
    expect(RestoreBlockReasonSchema.safeParse('live_in_terminal').success).toBe(false);
  });
});

describe('restore contract: schemas', () => {
  it('accept the examples', () => {
    expect(RestorableEntrySchema.parse(entry)).toEqual(entry);
    expect(RestoreLastRunSchema.parse(lastRun)).toEqual(lastRun);
    expect(TerminalRestorableResponseSchema.parse(response)).toEqual(response);
    expect(TerminalRestorableResponseSchema.parse({ ...response, lastRun: null, entries: [] }).entries).toEqual([]);
    expect(RestoreForgetBodySchema.parse({ ids: ['r_0123456789ab'] })).toEqual({ ids: ['r_0123456789ab'] });
    expect(RestoreForgetResponseSchema.parse({ forgotten: 0 })).toEqual({ forgotten: 0 });
  });

  it('are strict: an extra key is refused', () => {
    expect(RestorableEntrySchema.safeParse({ ...entry, extra: 1 }).success).toBe(false);
    expect(RestoreLastRunSchema.safeParse({ ...lastRun, extra: 1 }).success).toBe(false);
    expect(TerminalRestorableResponseSchema.safeParse({ ...response, extra: 1 }).success).toBe(false);
    expect(RestoreForgetBodySchema.safeParse({ ids: ['r_0123456789ab'], extra: 1 }).success).toBe(false);
    expect(RestoreForgetResponseSchema.safeParse({ forgotten: 0, extra: 1 }).success).toBe(false);
  });

  it('a blocked entry, and only a blocked entry, names its reason', () => {
    const blocked = { ...entry, status: 'blocked', blocked: 'folder_missing' };
    expect(RestorableEntrySchema.safeParse(blocked).success).toBe(true);
    expect(RestorableEntrySchema.safeParse({ ...entry, status: 'blocked' }).success).toBe(false);
    expect(RestorableEntrySchema.safeParse({ ...entry, blocked: 'folder_missing' }).success).toBe(false);
    expect(RestorableEntrySchema.safeParse({ ...entry, status: 'checking', blocked: 'folder_gone' }).success).toBe(
      false,
    );
  });

  it('bound the lists and the spacing', () => {
    const many = Array.from({ length: RESTORE_MAX_ENTRIES + 1 }, () => entry);
    expect(TerminalRestorableResponseSchema.safeParse({ ...response, entries: many }).success).toBe(false);
    expect(TerminalRestorableResponseSchema.safeParse({ ...response, spacingMs: 5001 }).success).toBe(false);
    expect(TerminalRestorableResponseSchema.safeParse({ ...response, spacingMs: -1 }).success).toBe(false);
    expect(TerminalRestorableResponseSchema.safeParse({ ...response, policy: 'auto' }).success).toBe(false);
    expect(RestoreForgetBodySchema.safeParse({ ids: [] }).success).toBe(false);
    const ids = Array.from({ length: RESTORE_MAX_ENTRIES }, () => 'r_0123456789ab');
    expect(RestoreForgetBodySchema.safeParse({ ids }).success).toBe(true);
    expect(RestoreForgetBodySchema.safeParse({ ids: [...ids, 'r_0123456789ab'] }).success).toBe(false);
  });
});
