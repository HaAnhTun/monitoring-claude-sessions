// Query keys (04-ui.md 5.2). Every key except the boot key is prefixed by the instance id, so two instances can never share a
// cache entry (UI-I11). `ApiQuery` is the canonical query record produced by the shared `toQuery(filter)`: equal filters hash
// equally and the key holds exactly what is sent.
import type { PanelKey } from '@mcs/shared';

export type ApiQuery = Readonly<Record<string, string>>;

export const qk = {
  root: (iid: string) => ['mcs', iid] as const,
  /** The only key without an instance id: it discovers it. */
  instance: () => ['mcs', 'boot', 'instance'] as const,
  health: (iid: string) => ['mcs', iid, 'health'] as const,
  overview: (iid: string) => ['mcs', iid, 'overview'] as const,
  sessions: (iid: string, q: ApiQuery) => ['mcs', iid, 'sessions', q] as const,
  sidebarSessions: (iid: string, showAll: boolean) => ['mcs', iid, 'sessions', { sidebar: true, showAll }] as const,
  session: (iid: string, sid: string) => ['mcs', iid, 'session', sid] as const,
  agents: (iid: string, sid: string) => ['mcs', iid, 'session', sid, 'agents'] as const,
  timeline: (iid: string, sid: string, q: ApiQuery) => ['mcs', iid, 'session', sid, 'timeline', q] as const,
  toolCalls: (iid: string, sid: string, q: ApiQuery) => ['mcs', iid, 'session', sid, 'toolCalls', q] as const,
  activity: (iid: string, q: ApiQuery) => ['mcs', iid, 'activity', q] as const,
  transcriptSearch: (iid: string, q: ApiQuery) => ['mcs', iid, 'transcriptSearch', q] as const,
  instanceSearch: (iid: string, q: ApiQuery) => ['mcs', iid, 'instanceSearch', q] as const,
  workItems: (iid: string) => ['mcs', iid, 'workItems'] as const,
  analytics: (iid: string, kind: 'usage' | 'series' | 'tools', q: ApiQuery) =>
    ['mcs', iid, 'analytics', kind, q] as const,
  config: (iid: string) => ['mcs', iid, 'config'] as const,
  /** One source of the data panels (ADR 0132): the route and the query text as sent, so equal panels share one entry. */
  dataSource: (iid: string, routeId: string, queryText: string) => ['mcs', iid, 'data', routeId, queryText] as const,
  panel: (iid: string, key: PanelKey) => ['mcs', iid, 'panel', key] as const,
  // ---- access, terminal, folders and resume (ADR 0099, design 04 4.2) ---------------------------------------------------
  /** `GET /auth/session`: whether this browser holds the session cookie. Set to `false` by `markLocked`. */
  authSession: (iid: string) => ['mcs', iid, 'auth'] as const,
  /** Set while the session is being ended: the gate of the session-protected reads is closed. No request fills it. */
  sessionEnding: (iid: string) => ['mcs', iid, 'ending'] as const,
  terminalState: (iid: string) => ['mcs', iid, 'terminal'] as const,
  folders: (iid: string) => ['mcs', iid, 'folders'] as const,
  /** The restore list (ADR 0113). Under `terminal`: what refreshes or drops the terminals does the same to it. */
  restorable: (iid: string) => ['mcs', iid, 'terminal', 'restorable'] as const,
  /** The view of agent control and its audit (ADR 0116). Under `terminal` for the same reason as the restore list. */
  controlState: (iid: string) => ['mcs', iid, 'terminal', 'control'] as const,
  controlAudit: (iid: string) => ['mcs', iid, 'terminal', 'control', 'audit'] as const,
  /** The monitor rows of the live terminals (`ids`: the sorted session ids, comma-joined). Under `sessions`: the stream patches them in place. */
  linkedSessions: (iid: string, ids: string) => ['mcs', iid, 'sessions', { linked: true, ids }] as const,
  /** The recent sessions of one folder row (`folderKey`: the project key). Under `sessions`, like `linkedSessions`. */
  folderSessions: (iid: string, folderKey: string) =>
    ['mcs', iid, 'sessions', { recent: true, folder: folderKey }] as const,
  resumeEligibility: (iid: string, sid: string) => ['mcs', iid, 'resume', sid] as const,
  // ---- the layout of the Workspace page (ADR 0127). The list and the proposals sit under the layout key, so what drops or
  // refreshes the layout does the same to them; the layout entry itself is addressed exactly.
  layout: (iid: string) => ['mcs', iid, 'layout'] as const,
  layoutList: (iid: string) => ['mcs', iid, 'layout', 'list'] as const,
  layoutProposal: (iid: string, pid: string) => ['mcs', iid, 'layout', 'proposal', pid] as const,
  // the revision of the layout grows with every change of a binding, so a new one reads the slots again
  layoutSlots: (iid: string, revision: number) => ['mcs', iid, 'layout', 'slots', revision] as const,
};
