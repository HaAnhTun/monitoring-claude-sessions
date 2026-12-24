import type { ErrorCode } from '@mcs/shared';
import { describe, expect, it } from 'vitest';

import { ApiError, describeFailure } from '../data/api-errors.ts';
import { makeTerminalSession, sessionId } from '../test/fixtures/index.ts';
import { runRestore, type RestoreOutcome, type RestoreRunDeps } from './restore-run.ts';
import { liveSessionOf, type LiveSession } from './workspace-view.ts';

const target = (n: number, session = n) => ({ id: `r_${String(n)}`, sessionId: sessionId(session) });

function refusal(code: ErrorCode): ApiError {
  return new ApiError(describeFailure('http', 409, 'FIXTURE refusal', 0), {
    kind: 'http',
    status: 409,
    code,
    endpoint: 'terminalResume',
    requestId: null,
  });
}

interface Rig {
  deps: RestoreRunDeps;
  /** `resume:<session>` and `sleep:<ms>` in the order they happened. */
  log: string[];
  /** `<entry id>:<outcome>` as reported; `starting` before a call. */
  steps: string[];
  live: Set<string>;
  abort: AbortController;
  onStep: (id: string, outcome: RestoreOutcome | null) => void;
}

function rig(resume: (id: string) => Promise<LiveSession> | undefined = () => undefined): Rig {
  const log: string[] = [];
  const steps: string[] = [];
  const live = new Set<string>();
  const abort = new AbortController();
  return {
    log,
    steps,
    live,
    abort,
    deps: {
      resume: (id) => {
        log.push(`resume:${id}`);
        return resume(id) ?? Promise.resolve(liveSessionOf(makeTerminalSession(1)));
      },
      liveSessionIds: () => live,
      sleep: (ms) => {
        log.push(`sleep:${String(ms)}`);
        return Promise.resolve();
      },
      spacingMs: 400,
      signal: abort.signal,
    },
    onStep: (id, outcome) => {
      const word = outcome === null ? 'starting' : outcome.kind === 'skipped' ? `skipped-${outcome.why}` : outcome.kind;
      steps.push(`${id}:${word}`);
    },
  };
}

describe('runRestore', () => {
  it('resumes one after another, pausing between two calls and not before the first', async () => {
    const r = rig();
    const stopped = await runRestore([target(1), target(2), target(3)], r.deps, r.onStep);
    expect(stopped).toBeNull();
    expect(r.log).toEqual([
      `resume:${sessionId(1)}`,
      'sleep:400',
      `resume:${sessionId(2)}`,
      'sleep:400',
      `resume:${sessionId(3)}`,
    ]);
    expect(r.steps).toEqual([
      'r_1:starting',
      'r_1:restored',
      'r_2:starting',
      'r_2:restored',
      'r_3:starting',
      'r_3:restored',
    ]);
  });

  it('skips a session that is repeated in the batch or open already, without a pause for it', async () => {
    const r = rig();
    r.live.add(sessionId(2));
    await runRestore([target(1), target(2), target(3, 1), target(4)], r.deps, r.onStep);
    expect(r.log).toEqual([`resume:${sessionId(1)}`, 'sleep:400', `resume:${sessionId(4)}`]);
    expect(r.steps).toContain('r_2:skipped-live');
    expect(r.steps).toContain('r_3:skipped-duplicate');
  });

  it('asks again after the pause whether the session is open by now', async () => {
    const r = rig();
    const deps: RestoreRunDeps = {
      ...r.deps,
      sleep: () => {
        r.live.add(sessionId(2));
        return Promise.resolve();
      },
    };
    await runRestore([target(1), target(2)], deps, r.onStep);
    expect(r.log).toEqual([`resume:${sessionId(1)}`]);
    expect(r.steps).toContain('r_2:skipped-live');
  });

  it('goes on after the failure of one session and keeps its error', async () => {
    const failure = refusal('resume_unavailable');
    const r = rig((id) => (id === sessionId(1) ? Promise.reject(failure) : undefined));
    const outcomes: (RestoreOutcome | null)[] = [];
    const stopped = await runRestore([target(1), target(2)], r.deps, (_id, outcome) => {
      outcomes.push(outcome);
    });
    expect(stopped).toBeNull();
    expect(outcomes).toContainEqual({ kind: 'failed', error: failure });
    expect(r.log).toContain(`resume:${sessionId(2)}`);
  });

  it.each(['terminal_limit', 'terminal_unavailable', 'access_required', 'shutting_down'] as const)(
    'stops the whole run on %s',
    async (code) => {
      const r = rig((id) => (id === sessionId(2) ? Promise.reject(refusal(code)) : undefined));
      const stopped = await runRestore([target(1), target(2), target(3)], r.deps, r.onStep);
      expect(stopped).toBe(code);
      expect(r.log).not.toContain(`resume:${sessionId(3)}`);
      expect(r.steps.at(-1)).toBe('r_2:failed');
    },
  );

  it('an abort ends the run after the call in flight, whose result still counts', async () => {
    let finish: () => void = () => undefined;
    const r = rig(
      () =>
        new Promise<LiveSession>((resolve) => {
          finish = () => {
            resolve(liveSessionOf(makeTerminalSession(1)));
          };
        }),
    );
    const running = runRestore([target(1), target(2)], r.deps, r.onStep);
    r.abort.abort();
    finish();
    await running;
    expect(r.steps).toEqual(['r_1:starting', 'r_1:restored']);
    expect(r.log).toEqual([`resume:${sessionId(1)}`]);
  });

  it('an abort during the pause starts nothing more', async () => {
    const r = rig();
    const deps: RestoreRunDeps = {
      ...r.deps,
      sleep: () => {
        r.abort.abort();
        return Promise.resolve();
      },
    };
    await runRestore([target(1), target(2)], deps, r.onStep);
    expect(r.log).toEqual([`resume:${sessionId(1)}`]);
    expect(r.steps).toEqual(['r_1:starting', 'r_1:restored']);
  });
});
