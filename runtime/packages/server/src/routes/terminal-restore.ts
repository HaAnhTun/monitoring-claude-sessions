// The restore routes (ADR 0113): the conversations of the last run that can be offered for resume, and the forget of entries of that
// list. Both are `access: 'session'` (folder paths are private; the control token is not accepted).
//   - Nothing starts here: a restore is the browser's call of `terminalResume`, which plans the folder and the arguments itself.
//   - Without a list (no host, the policy `off`, no terminal backend) the read says `available: false` with status 200 and the write
//     is `terminal_unavailable`.
//   - Logging: none. An id, a path or a session id never reaches a log line.
import { isoMsZ, routes, type TerminalRestorable, type TerminalRestorableResponse } from '@mcs/shared';

import { ApiError } from '../errors.ts';
import { registerRoute, type RouteModule } from '../route-adapter.ts';
import type { TerminalPorts } from '../terminal/ports.ts';

export interface TerminalRestoreRoutesOptions {
  /** The terminal host, or `null` when the instance has none. */
  readonly ports: Pick<TerminalPorts, 'restore'> | null;
  /** Epoch ms. */
  readonly now: () => number;
}

/** What the read says where nothing is kept. */
const NOTHING_KEPT: TerminalRestorable = {
  available: false,
  policy: 'off',
  lastRun: null,
  entries: [],
  spacingMs: 0,
  maxSessions: 0,
};

/** The module that mounts `terminalRestorable` and `terminalRestorableForget`. */
export function createTerminalRestoreRoutes(options: TerminalRestoreRoutesOptions): RouteModule {
  const { ports, now } = options;
  return (app) => {
    registerRoute(app, routes.terminalRestorable, async (): Promise<TerminalRestorableResponse> => {
      const list = (await ports?.restore?.list()) ?? NOTHING_KEPT;
      return { ...list, generatedAt: isoMsZ(now()) };
    });

    registerRoute(app, routes.terminalRestorableForget, async ({ body }) => {
      const restore = ports?.restore;
      if (!restore) throw new ApiError('terminal_unavailable');
      return { forgotten: await restore.forget(body.ids) };
    });
  };
}
