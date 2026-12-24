// Agent control of a user instance as one object (design 6.4, ADR 0116), as `terminal/index.ts` is for the terminal: the 17
// routes, the grant verifier of the access guard, the feed of the `control` frame, the two operations of the control channel
// and the one `close()` that the shutdown awaits before the HTTP server closes, so that no wait holds it open. A task instance
// builds none of it. A user instance without a plane (no terminal can run there) gets the same shape over a plane that is off
// for good: its routes answer, turn nothing on and admit no bearer.
import type { ControlView } from '@mcs/shared';

import { ApiError } from '../errors.ts';
import type { RouteModule } from '../route-adapter.ts';
import { createControlHumanRoutes } from '../routes/control-human.ts';
import { createControlAgentRoutes } from '../routes/control.ts';
import type { ControlChannelPort, ControlFeedPort, ControlPlanePort, GrantVerifier } from './ports.ts';

export interface ControlServerOptions {
  /** The plane of the user services, or `null` when the instance has none. */
  readonly plane: ControlPlanePort | null;
  /** Epoch ms: the stamp of the view of an instance without a plane. */
  readonly now: () => number;
}

export interface ControlServer {
  /** The route modules to hand to `createApp` as `extraModules`. */
  readonly modules: readonly RouteModule[];
  /** For `createAccessVerifier`: without it no route of an agent can be mounted. */
  readonly verifier: GrantVerifier;
  /** For the event feed of the terminal. */
  readonly feed: ControlFeedPort;
  /** For the ops `control-status` and `control-pause` of the control channel. */
  readonly channel: ControlChannelPort;
  /** Ends every wait and lets nothing more be typed. Idempotent. */
  close(): Promise<void>;
}

/** The plane of an instance where no terminal can run: off, and nothing turns it on. */
function absentPlane(now: () => number): ControlPlanePort {
  const view = (): ControlView => ({
    mode: 'off',
    pausedReason: null,
    grants: [],
    controlled: [],
    takenOver: [],
    notes: [],
    launchUnprompted: false,
    auditHealthy: true,
    accessCodes: { lastAt: null, count: 0 },
    generatedAt: new Date(now()).toISOString(),
  });
  const refuse = (code: 'terminal_unavailable' | 'control_disabled' | 'grant_not_found' | 'terminal_not_found') => {
    throw new ApiError(code);
  };
  return {
    view,
    subscribe: () => () => undefined,
    setMode: (mode) => Promise.resolve(mode === 'off' ? view() : refuse('terminal_unavailable')),
    pause: view,
    resume: () => Promise.resolve(refuse('control_disabled')),
    createScriptGrant: () => Promise.resolve(refuse('control_disabled')),
    revoke: () => refuse('grant_not_found'),
    takeOver: () => refuse('terminal_not_found'),
    audit: () => Promise.resolve({ lines: [], total: 0 }),
    mode: () => 'off',
    verify: () => ({ ok: false, reason: 'invalid' }),
    agent: () => refuse('control_disabled'),
    status: () => ({ mode: 'off', grants: 0 }),
    beginDrain: () => undefined,
  };
}

export function createControlServer(options: ControlServerOptions): ControlServer {
  const plane = options.plane ?? absentPlane(options.now);
  let closed = false;
  return {
    modules: [createControlHumanRoutes(plane), createControlAgentRoutes(plane)],
    verifier: { mode: () => plane.mode(), verify: (header) => plane.verify(header) },
    feed: { view: () => plane.view(), subscribe: (listener) => plane.subscribe(listener) },
    channel: { status: () => plane.status(), pause: () => plane.pause() },
    close() {
      if (!closed) {
        closed = true;
        plane.beginDrain();
      }
      return Promise.resolve();
    },
  };
}
