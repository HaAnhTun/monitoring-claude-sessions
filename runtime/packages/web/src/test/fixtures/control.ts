// FIXTURE: invented data for tests
// Typed factories for the routes of agent control (ADR 0116). Every body validates against its route schema in `createFakeApi`;
// the ids, labels and the bearer are invented and never real.
import type { ControlEvent, ControlView, ControlledSession, GrantView } from '@mcs/shared';

import { iso } from './ids.ts';

/** A well-formed bearer (`CONTROL_BEARER_RE`). Invented: no server ever minted it. */
export const FIXTURE_BEARER = `cawg_${'FIXTURE-not-a-secret'.padEnd(43, '0')}`;

/** `n` gives a distinct id and label. */
export function makeGrant(n = 1, overrides: Partial<GrantView> = {}): GrantView {
  return {
    id: `g_${String(n).padStart(12, '0')}`,
    label: `fixture-grant-${String(n)}`,
    kind: 'script',
    subject: null,
    verbs: ['observe', 'prompt'],
    folders: [],
    named: [],
    allowUnpromptedChildren: false,
    budgets: { maxChildren: 3, maxLive: 3, maxPrompts: 50, promptsPerMinute: 6 },
    used: { children: 1, live: 1, prompts: 3, uses: 4 },
    createdAt: iso(-600),
    expiresAt: iso(3600),
    idleExpiresAt: null,
    lastUsedAt: iso(-30),
    ...overrides,
  };
}

export function makeControlled(overrides: Partial<ControlledSession> = {}): ControlledSession {
  return { name: 'fixture-term-1', grantId: makeGrant(1).id, role: 'child', lastPromptAt: null, ...overrides };
}

export function makeControlView(overrides: Partial<ControlView> = {}): ControlView {
  return {
    mode: 'off',
    pausedReason: null,
    grants: [],
    controlled: [],
    takenOver: [],
    notes: [],
    launchUnprompted: false,
    auditHealthy: true,
    accessCodes: { lastAt: null, count: 0 },
    generatedAt: iso(0),
    ...overrides,
  };
}

/** The `control` frame of the event feed. */
export function makeControlEvent(version: number, overrides: Partial<ControlView> = {}): ControlEvent {
  return { version, ...makeControlView(overrides) };
}
