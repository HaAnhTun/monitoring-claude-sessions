// The ports of agent control (design 6.1, ADR 0116): types only, as `terminal/ports.ts`. The server starts no process and types
// nothing: every operation lives in the plane of the engine, which is assignable to `ControlPlanePort`. Each consumer takes the
// part it needs: the guard cannot operate on a session, the routes of a person cannot read a bearer, and the control channel
// can only read the switch and pause.
//
// The vocabulary of a refusal is the engine's `ControlError` (a `name` of `ControlError`, a `code` of the API catalogue and
// optional `{ path, issue }` details); the route modules answer it as that code.
import type { ControlPlane } from '@mcs/engine';

/** The guard of the routes of an agent: the switch and the judgement of a bearer. */
export type GrantVerifier = Pick<ControlPlane, 'mode' | 'verify'>;

/** What a person does in the app window. */
export type ControlHumanPort = Pick<
  ControlPlane,
  'view' | 'setMode' | 'pause' | 'resume' | 'createScriptGrant' | 'revoke' | 'takeOver' | 'audit'
>;

/** The typed operations of one grant. */
export type ControlAgentPort = Pick<ControlPlane, 'agent'>;

/** The `control` frame of the event feed of the terminal. */
export type ControlFeedPort = Pick<ControlPlane, 'view' | 'subscribe'>;

/** The two operations of the control channel: read the state, and stop. */
export type ControlChannelPort = Pick<ControlPlane, 'status' | 'pause'>;

/** Everything the server asks of the plane. */
export type ControlPlanePort = GrantVerifier &
  ControlHumanPort &
  ControlAgentPort &
  ControlFeedPort &
  ControlChannelPort &
  Pick<ControlPlane, 'beginDrain'>;
