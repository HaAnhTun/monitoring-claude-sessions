// The view model of the restore list (ADR 0113). Pure: it joins the list of the server with the folder rows, the live terminals,
// the monitor rows and what the page did, into the banner and the rows that are not running.
import type { RestorableEntry, SessionSummary, TerminalRestorableResponse } from '@mcs/shared';

import { titleOf, type TitleMode } from './workspace-attention.ts';
import type { LiveSession } from './workspace-view.ts';

export type GhostState =
  | { kind: 'restorable' | 'checking' | 'queued' | 'starting' }
  /** `copy`: a copy of the session may be resumed although the session itself may not. */
  | { kind: 'blocked'; reason: NonNullable<RestorableEntry['blocked']>; copy: boolean }
  | { kind: 'failed'; error: Error };

export interface GhostRow {
  entry: RestorableEntry;
  /** The title the monitor knows and the preference allows. */
  title: string | null;
  /** The last activity of the monitor row; null when the monitor has none. */
  activeAt: string | null;
  state: GhostState;
}

/** What the page is doing with the list, by row id. */
export interface RunState {
  queued: ReadonlySet<string>;
  starting: ReadonlySet<string>;
  /** A "Restore all" under way. */
  progress: { done: number; total: number } | null;
  /** A run that ended with failures; `limit`: the limit of sessions stopped it. */
  finished: { failed: readonly string[]; limit: boolean } | null;
}

export const NO_RUN: RunState = { queued: new Set(), starting: new Set(), progress: null, finished: null };

export type RestoreBannerModel =
  /** `count`: the sessions of the last run that are not running; `restorable`: those "Restore all" would start. */
  | {
      kind: 'offer';
      count: number;
      reason: NonNullable<TerminalRestorableResponse['lastRun']>['reason'];
      restorable: number;
    }
  | { kind: 'running'; done: number; total: number }
  | { kind: 'finished'; failed: readonly string[]; limit: boolean };

export interface RestoreView {
  banner: RestoreBannerModel | null;
  ghostsByFolder: ReadonlyMap<string, readonly GhostRow[]>;
  /** Rows whose folder has no row in the list. */
  unlisted: readonly GhostRow[];
}

export const NO_RESTORE: RestoreView = { banner: null, ghostsByFolder: new Map(), unlisted: [] };

export interface RestoreViewInput {
  response: TerminalRestorableResponse | undefined;
  /** The keys of the folder rows; null while they are not known. */
  folders: readonly string[] | null;
  live: readonly LiveSession[];
  /** Monitor rows by session id. */
  monitor: ReadonlyMap<string, SessionSummary>;
  titles: TitleMode;
  /** Row ids that were restored since the answer was read. */
  hidden: ReadonlySet<string>;
  failures: ReadonlyMap<string, Error>;
  run: RunState;
  dismissedRunId: string;
}

/** A row "Restore all" would start. */
export function canRestoreAll(row: GhostRow): boolean {
  return row.entry.origin === 'previous' && row.entry.status === 'restorable' && row.state.kind !== 'starting';
}

function stateOf(entry: RestorableEntry, input: RestoreViewInput): GhostState {
  if (input.run.starting.has(entry.id)) return { kind: 'starting' };
  if (input.run.queued.has(entry.id)) return { kind: 'queued' };
  if (entry.blocked !== null) {
    const copy = entry.blocked === 'live_elsewhere' && entry.forkAllowed;
    return { kind: 'blocked', reason: entry.blocked, copy };
  }
  const error = input.failures.get(entry.id);
  if (error !== undefined) return { kind: 'failed', error };
  return { kind: entry.status === 'checking' ? 'checking' : 'restorable' };
}

/** The rows of the list that no live terminal holds. */
export function ghostRowsOf(input: RestoreViewInput): GhostRow[] {
  const { response, monitor } = input;
  if (response?.available !== true || response.policy === 'off') return [];
  const live = new Set(input.live.map((session) => session.link.sessionId));
  return response.entries
    .filter((entry) => !live.has(entry.sessionId) && !input.hidden.has(entry.id))
    .map((entry) => {
      const summary = monitor.get(entry.sessionId);
      return {
        entry,
        title: summary === undefined ? null : titleOf(summary, input.titles),
        activeAt: summary?.lastActivityAt ?? null,
        state: stateOf(entry, input),
      };
    });
}

function bannerOf(input: RestoreViewInput, rows: readonly GhostRow[]): RestoreBannerModel | null {
  const { progress, finished } = input.run;
  if (progress !== null) return { kind: 'running', ...progress };
  const lastRun = input.response?.lastRun;
  if (lastRun === null || lastRun === undefined || lastRun.id === input.dismissedRunId) return null;
  const failed = rows.filter((row) => row.state.kind !== 'restorable' && finished?.failed.includes(row.entry.id));
  if (finished !== null && failed.length > 0) {
    return { kind: 'finished', failed: failed.map((row) => row.entry.id), limit: finished.limit };
  }
  const previous = rows.filter((row) => row.entry.origin === 'previous');
  if (previous.length === 0) return null;
  const restorable = previous.filter(canRestoreAll).length;
  return { kind: 'offer', count: previous.length, reason: lastRun.reason, restorable };
}

export function buildRestoreView(input: RestoreViewInput): RestoreView {
  const rows = ghostRowsOf(input);
  if (input.response?.available !== true || input.response.policy === 'off') return NO_RESTORE;
  const known = input.folders === null ? null : new Set(input.folders);
  const ghostsByFolder = new Map<string, GhostRow[]>();
  const unlisted: GhostRow[] = [];
  for (const row of rows) {
    const key = row.entry.folderKey;
    if (key !== null && (known === null || known.has(key))) {
      ghostsByFolder.set(key, [...(ghostsByFolder.get(key) ?? []), row]);
    } else if (known !== null) {
      unlisted.push(row);
    }
  }
  return { banner: bannerOf(input, rows), ghostsByFolder, unlisted };
}
