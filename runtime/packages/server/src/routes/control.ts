// The nine routes of an agent (design 4.4 and 6.4, ADR 0116): the typed operations of one grant, under `/api/v3/control/`. The
// guard of `http/grant-guard.ts` has admitted the bearer; a handler hands the parsed input to the plane under the principal of
// that bearer and answers what it says. Nothing is decided here: scope, budgets, readiness and what may be typed are the
// plane's. A `wait` answers within its `timeoutMs` (at most 240 s); it ends early when the client leaves, when control is
// paused, turned off or its grant revoked, and when the server stops.
//
// `controlRoute` is the one translation of a refusal of the plane (`ControlError`) into the code of the catalogue, for these
// routes and for those of a person.
import type { GrantPrincipal } from '@mcs/engine';
import { ERROR_CODES, ErrorDetailSchema, routes } from '@mcs/shared';
import type { Response } from 'express';

import type { ControlAgentPort } from '../control/ports.ts';
import { ApiError } from '../errors.ts';
import { accessOf } from '../http/access-guard.ts';
import { registerRoute, type RouteModule } from '../route-adapter.ts';

/** The `ControlError` of the engine, recognised by its name (so that source and build copies both map), as an `ApiError`. */
function apiErrorOf(error: unknown): unknown {
  if (!(error instanceof Error) || error.name !== 'ControlError') return error;
  const raw: unknown = Reflect.get(error, 'code');
  const code = ERROR_CODES.find((candidate) => candidate === raw);
  if (code === undefined) return error;
  // the engine builds them from fixed words and, for a stalled spawn, the name of the session it started
  const details = ErrorDetailSchema.array().safeParse(Reflect.get(error, 'details'));
  return new ApiError(code, { cause: error, ...(details.success ? { details: details.data } : {}) });
}

export function controlRoute<I extends { readonly signal: AbortSignal }, T>(
  handler: (input: I) => T | Promise<T>,
): (input: I) => Promise<T> {
  return async (input) => {
    try {
      return await handler(input);
    } catch (error) {
      // the client left and the work ended with it: nobody reads the answer, and it is no failure of the server
      if (input.signal.aborted && error === input.signal.reason) throw new ApiError('control_disabled');
      throw apiErrorOf(error);
    }
  };
}

/** Who the grant guard admitted; anything else here is a wiring fault and operates nothing. */
function principalOf(res: Response): GrantPrincipal {
  const admitted = accessOf(res);
  if (admitted?.via !== 'grant') throw new ApiError('grant_required');
  const { grantId, kind, label, subject } = admitted;
  return { grantId, kind, label, subject };
}

export function createControlAgentRoutes(plane: ControlAgentPort): RouteModule {
  return (app) => {
    const agentOf = (res: Response) => plane.agent(principalOf(res));

    registerRoute(
      app,
      routes.controlWhoami,
      controlRoute(({ res }) => agentOf(res).whoami()),
    );
    registerRoute(
      app,
      routes.controlSessions,
      controlRoute(({ res }) => agentOf(res).ls()),
    );
    registerRoute(
      app,
      routes.controlSpawn,
      controlRoute(({ res, body }) => agentOf(res).spawn(body)),
    );
    registerRoute(
      app,
      routes.controlPrompt,
      controlRoute(({ res, params, body }) => agentOf(res).prompt(params.name, body)),
    );
    registerRoute(
      app,
      routes.controlWait,
      controlRoute(({ res, params, query, signal }) => agentOf(res).wait(params.name, query, signal)),
    );
    registerRoute(
      app,
      routes.controlResult,
      controlRoute(({ res, params, query, signal }) => agentOf(res).result(params.name, query, signal)),
    );
    registerRoute(
      app,
      routes.controlInterrupt,
      controlRoute(({ res, params }) => agentOf(res).interrupt(params.name)),
    );
    registerRoute(
      app,
      routes.controlKill,
      controlRoute(({ res, params }) => agentOf(res).kill(params.name)),
    );
    registerRoute(
      app,
      routes.controlNote,
      controlRoute(({ res, params, body }) => agentOf(res).note(params.name, body)),
    );
  };
}
