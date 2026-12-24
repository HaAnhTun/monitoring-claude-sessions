// A scripted control plane for the server tests (CAW-100): it records what the server asked, answers with the sample values
// below and throws what a test tells it to. It decides nothing: the rules are the engine's and have their own tests, and the
// server tests over the real plane are `control-routes.int.test.ts`.
import type { ControlAgent, GrantPrincipal, GrantVerdict } from '@mcs/engine';
import type {
  ControlAuditLine,
  ControlMode,
  ControlView,
  ControlWaitQuery,
  ControlWaitResponse,
  GrantView,
} from '@mcs/shared';

import type { ControlPlanePort } from '../../../src/control/ports.ts';

// FIXTURE: invented data for tests
export const SAMPLE_BEARER = `cawg_${'A'.repeat(43)}`;
export const SAMPLE_GRANT_ID = 'g_0123456789ab';
export const SAMPLE_TOKEN = 'pt_1_0123456789ab';
const AT = '2026-01-01T00:00:00.000Z';

export const samplePrincipal: GrantPrincipal = {
  grantId: SAMPLE_GRANT_ID,
  kind: 'script',
  label: 'script',
  subject: null,
};

export function sampleGrant(): GrantView {
  return {
    id: SAMPLE_GRANT_ID,
    label: 'script',
    kind: 'script',
    subject: null,
    verbs: ['observe', 'prompt'],
    folders: [{ key: 'd--work-app', path: 'D:\\work\\app' }],
    named: [],
    allowUnpromptedChildren: false,
    budgets: { maxChildren: 3, maxLive: 3, maxPrompts: 50, promptsPerMinute: 6 },
    used: { children: 0, live: 0, prompts: 0, uses: 0 },
    createdAt: AT,
    expiresAt: '2026-01-01T04:00:00.000Z',
    idleExpiresAt: null,
    lastUsedAt: null,
  };
}

export function sampleView(over: Partial<ControlView> = {}): ControlView {
  return {
    mode: 'on',
    pausedReason: null,
    grants: [sampleGrant()],
    controlled: [],
    takenOver: [],
    notes: [],
    launchUnprompted: false,
    auditHealthy: true,
    accessCodes: { lastAt: null, count: 0 },
    generatedAt: AT,
    ...over,
  };
}

const BRIEF = {
  readiness: 'ready',
  reason: null,
  lifecycle: null,
  rule: null,
  basis: null,
  confidence: null,
} as const;

/** One call the server made: the operation and its arguments (never a signal). */
export interface PlaneCall {
  readonly op: string;
  readonly args: readonly unknown[];
}

export class FakeControlPlane implements ControlPlanePort {
  readonly calls: PlaneCall[] = [];
  /** The `Authorization` values that `verify` was asked about. */
  readonly verified: (string | undefined)[] = [];
  readonly principals: GrantPrincipal[] = [];
  readonly listeners = new Set<() => void>();
  modeNow: ControlMode = 'on';
  verdict: GrantVerdict = { ok: true, principal: samplePrincipal };
  viewNow: ControlView = sampleView();
  /** Thrown by the next operation of any kind, then cleared. */
  failure: Error | null = null;
  drained = 0;
  /** Replaces the answer of `wait`. */
  waiting: ((signal: AbortSignal) => Promise<ControlWaitResponse>) | null = null;
  /** The signal of the last `wait` or `result`. */
  signal: AbortSignal | null = null;

  private note(op: string, ...args: unknown[]): void {
    this.calls.push({ op, args });
    const failure = this.failure;
    this.failure = null;
    if (failure !== null) throw failure;
  }

  view = (): ControlView => this.viewNow;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Changes the view and tells the listeners, as the plane does. */
  change(view: ControlView): void {
    this.viewNow = view;
    for (const listener of [...this.listeners]) listener();
  }

  setMode = (mode: 'on' | 'off'): Promise<ControlView> => {
    this.note('setMode', mode);
    return Promise.resolve(sampleView({ mode }));
  };

  pause = (): ControlView => {
    this.note('pause');
    return sampleView({ mode: 'paused', pausedReason: 'human', grants: [] });
  };

  resume = (): Promise<ControlView> => {
    this.note('resume');
    return Promise.resolve(sampleView());
  };

  createScriptGrant: ControlPlanePort['createScriptGrant'] = (input) => {
    this.note('createScriptGrant', input);
    return Promise.resolve({ grant: sampleGrant(), bearer: SAMPLE_BEARER });
  };

  revoke = (id: string): { id: string } => {
    this.note('revoke', id);
    return { id };
  };

  takeOver = (name: string): { name: string; grants: number } => {
    this.note('takeOver', name);
    return { name, grants: 1 };
  };

  audit = (limit: number): Promise<{ lines: ControlAuditLine[]; total: number }> => {
    this.note('audit', limit);
    return Promise.resolve({ lines: [], total: 0 });
  };

  verify = (header: string | undefined): GrantVerdict => {
    this.verified.push(header);
    return this.verdict;
  };

  mode = (): ControlMode => this.modeNow;

  status = (): { mode: ControlMode; grants: number } => ({ mode: this.modeNow, grants: this.viewNow.grants.length });

  beginDrain = (): void => {
    this.drained += 1;
  };

  agent = (principal: GrantPrincipal): ControlAgent => {
    this.principals.push(principal);
    return {
      whoami: async () => {
        this.note('whoami');
        const { id, label, kind, subject, verbs, budgets, used, expiresAt, idleExpiresAt } = sampleGrant();
        return Promise.resolve({
          mode: this.modeNow,
          grant: { id, label, kind, subject, verbs, budgets, used, expiresAt, idleExpiresAt },
          launchUnprompted: false,
          promptsEnabled: true,
        });
      },
      ls: () => {
        this.note('ls');
        return Promise.resolve({ sessions: [] });
      },
      spawn: (body) => {
        this.note('spawn', body);
        return Promise.resolve({ name: 'app-1', folder: 'app', state: BRIEF, startedReady: true, prompt: null });
      },
      prompt: (name, body) => {
        this.note('prompt', name, body);
        return Promise.resolve({ token: SAMPLE_TOKEN, submittedAt: AT, state: BRIEF, duplicate: false });
      },
      wait: (name: string, query: ControlWaitQuery, signal: AbortSignal) => {
        this.note('wait', name, query);
        this.signal = signal;
        if (this.waiting !== null) return this.waiting(signal);
        return Promise.resolve({ outcome: 'ready', state: BRIEF, turn: null, evidence: [], elapsedMs: 0 });
      },
      result: (name, query, signal) => {
        this.note('result', name, query);
        this.signal = signal;
        return Promise.resolve({
          trust: 'untrusted-transcript-text',
          turn: null,
          text: 'FIXTURE reply',
          truncated: false,
          complete: true,
          toolCalls: 0,
          errors: 0,
          tokens: { delta: null, lowerBound: false },
          matched: null,
          startedAt: null,
          endedAt: null,
        });
      },
      interrupt: (name) => {
        this.note('interrupt', name);
        return Promise.resolve({ name, sent: false, reason: 'idle' });
      },
      kill: (name) => {
        this.note('kill', name);
        return Promise.resolve({ name });
      },
      note: (name, body) => {
        this.note('note', name, body);
        return Promise.resolve({ name, expiresAt: AT });
      },
    };
  };
}
