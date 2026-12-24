// The eight routes of a person (design 4.4 and 6.4, ADR 0116): the switch, the grants, Pause and resume, taking a session back
// and the audit, under `/api/v3/terminal/control/`. They sit behind the session cookie with the Origin and csrf rules of every
// write of the app; no bearer of a grant opens them, so a program with a grant can neither turn control on, nor widen or make a
// grant, nor resume. The bearer of a new grant is in the answer of its creation and nowhere else.
import { routes } from '@mcs/shared';

import type { ControlHumanPort } from '../control/ports.ts';
import { registerRoute, type RouteModule } from '../route-adapter.ts';
import { controlRoute } from './control.ts';

export function createControlHumanRoutes(plane: ControlHumanPort): RouteModule {
  return (app) => {
    registerRoute(
      app,
      routes.controlState,
      controlRoute(() => plane.view()),
    );
    registerRoute(
      app,
      routes.controlSetMode,
      controlRoute(({ body }) => plane.setMode(body.mode)),
    );
    registerRoute(
      app,
      routes.controlCreateGrant,
      controlRoute(({ body }) => plane.createScriptGrant(body)),
    );
    registerRoute(
      app,
      routes.controlRevokeGrant,
      controlRoute(({ params }) => plane.revoke(params.id)),
    );
    registerRoute(
      app,
      routes.controlPause,
      controlRoute(() => plane.pause()),
    );
    registerRoute(
      app,
      routes.controlResume,
      controlRoute(() => plane.resume()),
    );
    registerRoute(
      app,
      routes.controlTakeOver,
      controlRoute(({ params }) => plane.takeOver(params.name)),
    );
    registerRoute(
      app,
      routes.controlAudit,
      controlRoute(({ query }) => plane.audit(query.limit)),
    );
  };
}
