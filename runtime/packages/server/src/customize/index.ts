// What the boot of a user instance adds to its app for the layout of the Workspace page (ADR 0121, 0123): the layout routes
// over the customization store of the engine, and the read-only view of the terminals they get. This is the only place that
// hands the store side anything of the terminal host, and it hands it two calls: the live names and a way to hear that they
// changed. A layout never starts or touches a process (invariant I1). A task instance mounts none of this.
import type { RouteModule } from '../route-adapter.ts';
import { createLayoutRoutes, type LayoutStorePort, type LiveSessionNames } from '../routes/layout.ts';
import type { TerminalSessionsPort } from '../terminal/ports.ts';

/** The live session names of the terminal host, and nothing else of it; no host (`null`): no session ever runs. */
export function adaptLiveSessions(sessions: Pick<TerminalSessionsPort, 'list' | 'subscribe'> | null): LiveSessionNames {
  if (sessions === null) return { names: () => [], onChange: () => () => undefined };
  return {
    names: () => sessions.list().map((session) => session.name),
    onChange: (listener) => sessions.subscribe(listener),
  };
}

export interface CustomizeModulesOptions {
  /** The store of the instance; `null` mounts nothing, so every layout route is `route_not_found`. */
  readonly store: LayoutStorePort | null;
  readonly live: LiveSessionNames;
}

/** The route modules to hand to `createApp` as `extraModules`. */
export function createCustomizeModules({ store, live }: CustomizeModulesOptions): readonly RouteModule[] {
  return store === null ? [] : [createLayoutRoutes({ store, sessions: live })];
}
