import type { InstanceInfo } from '@mcs/shared';
import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useState,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from 'react';
import { matchPath, Navigate, Outlet, Route, Routes, useLocation } from 'react-router';

import type { IconName } from '../components/icons.ts';
import type { MessageKey } from '../i18n/types.ts';
import { NotFoundPage } from './NotFoundPage.tsx';
import { PageSkeleton } from './PageSkeleton.tsx';
import { RouteErrorBoundary } from './RouteErrorBoundary.tsx';

// Route table of ADR 0073 decision 2. Each page is registered in `pageRegistry` below (one marked block per work package,
// entries only); a route without a registered page shows the not-found page. Registered components load through
// `lazyPage(() => import(...))`, so a block never needs an import line outside itself. The navigation of the shell is generated
// from this table and the registry (`navItems`): a page that is not registered is not listed.

export type PageKey =
  'workspace' | 'overview' | 'sessions' | 'sessionDetail' | 'activity' | 'tasks' | 'analytics' | 'search' | 'settings';

/** How the shell frames a page: `page` pads and scrolls it; `bleed` gives it the whole area and lets it manage its own scrolling. */
export type RouteLayout = 'page' | 'bleed';

/** Where an entry sits in the navigation: the main list, or the footer list below it (Settings). */
export type NavGroup = 'main' | 'footer';

/** The figure shown next to an entry. Tasks has none (ADR 0073 decision 3). */
export type NavCountKey = 'sessions' | 'settings';

export interface RouteNav {
  icon: IconName;
  group: NavGroup;
  countKey?: NavCountKey;
}

export type RouteTitleKey = Extract<MessageKey, `route.${string}.title`>;

export interface RouteSpec {
  key: PageKey;
  path: string;
  /** The page name: the heading, the document title and the label of its navigation entry. */
  titleKey: RouteTitleKey;
  /** Default `page`. The Workspace is `bleed`: no padding, the shell fills the window height. */
  layout?: RouteLayout;
  /** Present when the page has a navigation entry. */
  nav?: RouteNav;
}

export const ROUTES = [
  {
    key: 'workspace',
    path: '/',
    titleKey: 'route.workspace.title',
    layout: 'bleed',
    nav: { icon: 'terminal', group: 'main' },
  },
  { key: 'overview', path: '/overview', titleKey: 'route.overview.title', nav: { icon: 'overview', group: 'main' } },
  {
    key: 'sessions',
    path: '/sessions',
    titleKey: 'route.sessions.title',
    nav: { icon: 'sessions', group: 'main', countKey: 'sessions' },
  },
  { key: 'sessionDetail', path: '/sessions/:sessionId', titleKey: 'route.sessionDetail.title' },
  { key: 'activity', path: '/activity', titleKey: 'route.activity.title', nav: { icon: 'activity', group: 'main' } },
  { key: 'tasks', path: '/tasks', titleKey: 'route.tasks.title', nav: { icon: 'tasks', group: 'main' } },
  {
    key: 'analytics',
    path: '/analytics',
    titleKey: 'route.analytics.title',
    nav: { icon: 'analytics', group: 'main' },
  },
  { key: 'search', path: '/search', titleKey: 'route.search.title', nav: { icon: 'search', group: 'main' } },
  {
    key: 'settings',
    path: '/settings',
    titleKey: 'route.settings.title',
    nav: { icon: 'settings', group: 'footer', countKey: 'settings' },
  },
] as const satisfies readonly RouteSpec[];

/** The table typed as a plain list, for the code that reads `nav` of every entry. */
const ROUTE_LIST: readonly RouteSpec[] = ROUTES;

/** The route of a pathname, most specific first (`/sessions/:sessionId` before `/sessions`); `null` for a path that is no route. */
export function routeSpecOf(pathname: string): RouteSpec | null {
  const matches = ROUTE_LIST.filter((spec) => matchPath({ path: spec.path, end: true }, pathname) !== null);
  // a longer pattern is a more specific one; the table has no two entries of the same length that both match
  matches.sort((a, b) => b.path.length - a.path.length);
  return matches[0] ?? null;
}

/** The route of the current location, or `null` for an unknown path (the not-found page). */
export function useRouteSpec(): RouteSpec | null {
  return routeSpecOf(useLocation().pathname);
}

/** The layout of the current route: `page` unless the route says `bleed`. */
export function useRouteLayout(): RouteLayout {
  return useRouteSpec()?.layout ?? 'page';
}

/** `shell` is the layout route (renders an Outlet); `legacyHashRedirect` runs before the routes (04-ui.md 3.3). */
export type RegistryKey = PageKey | 'shell' | 'legacyHashRedirect';
export type PageRegistry = Partial<Record<RegistryKey, LazyExoticComponent<ComponentType>>>;

/** A registry entry of `lazyPage`: its chunk can also be loaded before the first render. */
export type LazyPage = LazyExoticComponent<ComponentType> & {
  /** Resolves when the chunk is loaded, and also when it failed: the render then asks again and meets the error. */
  preload: () => Promise<void>;
};

interface PageModule {
  default: ComponentType;
}

/** Registry entry helper: `sessions: lazyPage(() => import('../pages/X.tsx').then((m) => ({ default: m.X })))`. */
export function lazyPage(load: () => Promise<PageModule>): LazyPage {
  let loaded: PageModule | undefined;
  let pending: Promise<PageModule> | undefined;
  const fetchModule = (): Promise<PageModule> => {
    pending ??= load().then(
      (module) => {
        loaded = module;
        return module;
      },
      (error: unknown) => {
        pending = undefined;
        throw error;
      },
    );
    return pending;
  };
  // A promise whose `then` answers at once: `lazy` renders a loaded chunk in the same pass, without the fallback of its boundary.
  const settled = (module: PageModule): Promise<PageModule> =>
    Object.assign(Promise.resolve(module), {
      then: (resolve: (value: PageModule) => void) => {
        resolve(module);
      },
    });
  const page = lazy(() => (loaded === undefined ? fetchModule() : settled(loaded)));
  const ignore = (): void => undefined;
  return Object.assign(page, { preload: () => fetchModule().then(ignore, ignore) });
}

export const pageRegistry: PageRegistry = {
  shell: lazyPage(() => import('../shell/AppShell.tsx').then((m) => ({ default: m.AppShell }))),
  legacyHashRedirect: lazyPage(() =>
    import('../app/LegacyHashRedirect.tsx').then((m) => ({ default: m.LegacyHashRedirect })),
  ),
  sessions: lazyPage(() =>
    import('../pages/sessions/SessionExplorerPage.tsx').then((m) => ({ default: m.SessionExplorerPage })),
  ),
  sessionDetail: lazyPage(() =>
    import('../pages/session-detail/SessionDetailPage.tsx').then((m) => ({ default: m.SessionDetailPage })),
  ),
  // @wp-begin WP-53
  activity: lazyPage(() => import('../pages/activity/ActivityPage.tsx').then((m) => ({ default: m.ActivityPage }))),
  // @wp-end WP-53
  // @wp-begin WP-136
  workspace: lazyPage(() => import('../pages/workspace/WorkspacePage.tsx').then((m) => ({ default: m.WorkspacePage }))),
  // @wp-end WP-136
  // @wp-begin WP-54
  overview: lazyPage(() => import('../pages/overview/OverviewPage.tsx').then((m) => ({ default: m.OverviewPage }))),
  // @wp-end WP-54
  // @wp-begin WP-66
  tasks: lazyPage(() =>
    import('../pages/work-items/WorkItemBoardPage.tsx').then((m) => ({ default: m.WorkItemBoardPage })),
  ),
  analytics: lazyPage(() => import('../pages/analytics/AnalyticsPage.tsx').then((m) => ({ default: m.AnalyticsPage }))),
  // @wp-end WP-66
  // @wp-begin WP-67
  settings: lazyPage(() => import('../pages/settings/SettingsPage.tsx').then((m) => ({ default: m.SettingsPage }))),
  // @wp-end WP-67
  // @wp-begin WP-121
  search: lazyPage(() => import('../pages/search/SearchPage.tsx').then((m) => ({ default: m.SearchPage }))),
  // @wp-end WP-121
};

/** The registry of the router in this subtree: the navigation of the shell reads the pages that exist from it. */
export const PageRegistryContext = createContext<PageRegistry>(pageRegistry);

export function usePageRegistry(): PageRegistry {
  return useContext(PageRegistryContext);
}

export interface NavItem {
  key: PageKey;
  to: string;
  titleKey: RouteTitleKey;
  icon: IconName;
  group: NavGroup;
  countKey?: NavCountKey;
}

/**
 * The navigation entries: the routes that have `nav` metadata and a registered page, the main group first and the footer group
 * after it, each in the order of the route table. The Search entry also needs an instance that searches all sessions
 * (`features.transcriptSearch === 'instance'`); a page that is not registered, or an unknown instance, hides it. The Workspace
 * entry needs a user instance (`kind === 'user'`): a task instance, or one not known yet, never lists it.
 */
export function navItems(
  registry: PageRegistry,
  features: InstanceInfo['features'] | null,
  kind: InstanceInfo['kind'] | null = null,
): NavItem[] {
  const items: NavItem[] = [];
  for (const spec of ROUTE_LIST) {
    const { nav } = spec;
    if (nav === undefined || registry[spec.key] === undefined) continue;
    if (spec.key === 'search' && features?.transcriptSearch !== 'instance') continue;
    if (spec.key === 'workspace' && kind !== 'user') continue;
    items.push({
      key: spec.key,
      to: spec.path,
      titleKey: spec.titleKey,
      icon: nav.icon,
      group: nav.group,
      ...(nav.countKey === undefined ? {} : { countKey: nav.countKey }),
    });
  }
  return [...items.filter((item) => item.group === 'main'), ...items.filter((item) => item.group === 'footer')];
}

/** Layout used until a work package registers the real shell: just the main landmark. */
function PlaceholderShell() {
  return (
    <main id="main" className="main" tabIndex={-1}>
      <Outlet />
    </main>
  );
}

function ShellRoute({ registry }: { registry: PageRegistry }) {
  const Shell = registry.shell;
  if (Shell === undefined) return <PlaceholderShell />;
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Shell />
    </Suspense>
  );
}

function PageRoute({ spec, registry }: { spec: RouteSpec; registry: PageRegistry }): ReactNode {
  const Page = registry[spec.key];
  return (
    <RouteErrorBoundary>
      <Suspense fallback={<PageSkeleton />}>{Page === undefined ? <NotFoundPage /> : <Page />}</Suspense>
    </RouteErrorBoundary>
  );
}

function isLazyPage(entry: LazyExoticComponent<ComponentType> | undefined): entry is LazyPage {
  return entry !== undefined && 'preload' in entry;
}

/**
 * Loads the chunks of the first screen (the frame, the old-link redirect and the page of the location) side by side, and says
 * when they are there. React holds back the reveal of a boundary for 300 ms after a fallback, so a page that is first asked for
 * inside the frame starts its requests 300 ms late (O-2, CAW-201). A later navigation is left to the boundary of its page.
 */
function useFirstChunks(registry: PageRegistry): boolean {
  const spec = useRouteSpec();
  const [chunks] = useState(() =>
    [registry.shell, registry.legacyHashRedirect, spec === null ? undefined : registry[spec.key]].filter(isLazyPage),
  );
  const [ready, setReady] = useState(chunks.length === 0);
  useEffect(() => {
    void Promise.all(chunks.map((chunk) => chunk.preload())).then(() => {
      setReady(true);
    });
  }, [chunks]);
  return ready;
}

export function AppRoutes({ registry = pageRegistry }: { registry?: PageRegistry }) {
  // The same skeleton as the fallback of the frame, so the first paint does not wait for the chunks.
  const ready = useFirstChunks(registry);
  if (!ready) return <PageSkeleton />;
  const LegacyHashRedirect = registry.legacyHashRedirect;
  return (
    <PageRegistryContext value={registry}>
      {LegacyHashRedirect === undefined ? null : (
        <Suspense fallback={null}>
          <LegacyHashRedirect />
        </Suspense>
      )}
      <Routes>
        <Route element={<ShellRoute registry={registry} />}>
          {ROUTE_LIST.map((spec) => (
            <Route key={spec.key} path={spec.path} element={<PageRoute spec={spec} registry={registry} />} />
          ))}
          <Route path="/health" element={<Navigate to="/settings?section=health" replace />} />
          <Route
            path="*"
            element={
              <RouteErrorBoundary>
                <NotFoundPage />
              </RouteErrorBoundary>
            }
          />
        </Route>
      </Routes>
    </PageRegistryContext>
  );
}
