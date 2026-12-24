import type { InstanceInfo } from '@mcs/shared';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from 'react';
import { Link, MemoryRouter, Outlet, useLocation, useParams } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useT } from '../i18n/context.ts';
import { enMessages } from '../i18n/messages/en.ts';
import { viMessages } from '../i18n/messages/vi.ts';
import { msg } from '../test/msg.ts';
import {
  AppRoutes,
  ROUTES,
  lazyPage,
  navItems,
  useRouteLayout,
  useRouteSpec,
  type PageRegistry,
  type RouteTitleKey,
} from './routes.tsx';
import { usePageChrome } from './usePageChrome.ts';

// CR-WP-49-2: the route-table tests never touch the default registry. Loading the real shell here would pull the whole frame (and
// its data hooks) into a test about paths and titles, so loading it fails the test.
vi.mock('../shell/AppShell.tsx', () => {
  throw new Error('the route-table tests must not load the real shell');
});

function lazyOf(component: ComponentType): LazyExoticComponent<ComponentType> {
  return lazy(() => Promise.resolve({ default: component }));
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname + location.search}</output>;
}

function renderAt(path: string, registry: PageRegistry = {}) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <nav>
        <Link to="/sessions">go sessions</Link>
        <Link to="/settings">go settings</Link>
      </nav>
      <LocationProbe />
      <AppRoutes registry={registry} />
    </MemoryRouter>,
  );
}

function ParamProbe() {
  return <output data-testid="route-param">{useParams()['sessionId']}</output>;
}

/** A stand-in page: the heading a real page of the route would have, set up the way the real pages set it up. */
function titled(titleKey: RouteTitleKey): LazyExoticComponent<ComponentType> {
  return lazyOf(function TitledPage() {
    const title = useT()(titleKey);
    const headingRef = usePageChrome(title);
    return (
      <h1 ref={headingRef} tabIndex={-1}>
        {title}
      </h1>
    );
  });
}

const TITLED_PAGES: PageRegistry = Object.fromEntries(ROUTES.map((spec) => [spec.key, titled(spec.titleKey)]));

const FEATURES: InstanceInfo['features'] = {
  transcriptSearch: 'session',
  costEstimates: false,
  usageTrend: true,
  hooks: false,
};

const ALL_PAGES: PageRegistry = {
  workspace: lazyOf(() => null),
  overview: lazyOf(() => null),
  sessions: lazyOf(() => null),
  sessionDetail: lazyOf(() => null),
  activity: lazyOf(() => null),
  tasks: lazyOf(() => null),
  analytics: lazyOf(() => null),
  search: lazyOf(() => null),
  settings: lazyOf(() => null),
};

const without = (registry: PageRegistry, key: string): PageRegistry =>
  Object.fromEntries(Object.entries(registry).filter(([name]) => name !== key));

const navKeys = (
  registry: PageRegistry,
  features: InstanceInfo['features'] | null = FEATURES,
  kind: InstanceInfo['kind'] | null = 'user',
): string[] => navItems(registry, features, kind).map((item) => item.key);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  document.title = '';
});

describe('route table (ADR 0073 decision 2)', () => {
  it('lists the pages, their paths and their title keys', () => {
    expect(ROUTES.map((r) => [r.key, r.path, r.titleKey])).toEqual([
      ['workspace', '/', 'route.workspace.title'],
      ['overview', '/overview', 'route.overview.title'],
      ['sessions', '/sessions', 'route.sessions.title'],
      ['sessionDetail', '/sessions/:sessionId', 'route.sessionDetail.title'],
      ['activity', '/activity', 'route.activity.title'],
      ['tasks', '/tasks', 'route.tasks.title'],
      ['analytics', '/analytics', 'route.analytics.title'],
      ['search', '/search', 'route.search.title'],
      ['settings', '/settings', 'route.settings.title'],
    ]);
  });

  it('gives every route a title key that both catalogues have', () => {
    for (const spec of ROUTES) {
      expect(Object.hasOwn(enMessages, spec.titleKey), spec.key).toBe(true);
      expect(Object.hasOwn(viMessages, spec.titleKey), spec.key).toBe(true);
    }
  });

  it('makes "/" the Workspace, a bleed page, and moves the Overview to "/overview"', () => {
    expect(ROUTES[0]).toMatchObject({
      key: 'workspace',
      path: '/',
      titleKey: 'route.workspace.title',
      layout: 'bleed',
    });
    expect(ROUTES[1]).toMatchObject({ key: 'overview', path: '/overview', titleKey: 'route.overview.title' });
    expect(msg('route.workspace.title')).toBe('Workspace');
    expect(msg('route.overview.title')).toBe('Overview');
  });

  it.each([
    ['/', 'route.workspace.title'],
    ['/overview', 'route.overview.title'],
    ['/sessions', 'route.sessions.title'],
    ['/sessions/abc-123', 'route.sessionDetail.title'],
    ['/activity', 'route.activity.title'],
    ['/tasks', 'route.tasks.title'],
    ['/analytics', 'route.analytics.title'],
    ['/search', 'route.search.title'],
    ['/settings', 'route.settings.title'],
  ] as const)('mounts the registered page of %s inside one main landmark', async (path, titleKey) => {
    renderAt(path, TITLED_PAGES);
    expect(await screen.findByRole('heading', { level: 1, name: msg(titleKey) })).toBeInTheDocument();
    expect(screen.getAllByRole('main')).toHaveLength(1);
  });

  it.each(ROUTES.map((spec) => spec.path.replace(':sessionId', 'abc-123')))(
    'renders the not-found page for %s while no page is registered for it',
    async (path) => {
      renderAt(path);
      expect(await screen.findByRole('heading', { level: 1, name: msg('notFound.title') })).toBeInTheDocument();
      expect(screen.getAllByRole('main')).toHaveLength(1);
      expect(within(screen.getByRole('main')).getByText(path)).toBeInTheDocument();
      expect(document.title).toBe(`${msg('notFound.documentTitle')} - ${msg('shell.appTitle')}`);
    },
  );

  it('gives a detail page the session id of its route', async () => {
    renderAt('/sessions/abc-123', { sessionDetail: lazyOf(ParamProbe) });
    expect(await screen.findByTestId('route-param')).toHaveTextContent('abc-123');
  });

  it('decodes a percent-encoded session id once', async () => {
    renderAt(`/sessions/${encodeURIComponent('50%-done')}`, { sessionDetail: lazyOf(ParamProbe) });
    expect(await screen.findByTestId('route-param')).toHaveTextContent('50%-done');
  });

  it('redirects /health to the settings health section', async () => {
    renderAt('/health', TITLED_PAGES);
    expect(await screen.findByRole('heading', { level: 1, name: msg('route.settings.title') })).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/settings?section=health');
  });

  it('renders the not-found page for an unknown path with the requested path as text', async () => {
    renderAt('/no/such/page');
    expect(await screen.findByRole('heading', { level: 1, name: msg('notFound.title') })).toBeInTheDocument();
    expect(within(screen.getByRole('main')).getByText('/no/such/page')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: msg('notFound.openOverview') })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: msg('notFound.openSessions') })).toHaveAttribute('href', '/sessions');
    expect(document.title).toBe(`${msg('notFound.documentTitle')} - ${msg('shell.appTitle')}`);
  });

  it('does not move focus on the first load', async () => {
    renderAt('/sessions', TITLED_PAGES);
    await screen.findByRole('heading', { level: 1, name: msg('route.sessions.title') });
    expect(document.activeElement).toBe(document.body);
  });

  it('moves focus to the new page heading after a navigation', async () => {
    const user = userEvent.setup();
    renderAt('/sessions', TITLED_PAGES);
    await screen.findByRole('heading', { level: 1, name: msg('route.sessions.title') });
    expect(document.title).toBe(`${msg('route.sessions.title')} - ${msg('shell.appTitle')}`);
    await user.click(screen.getByRole('link', { name: 'go settings' }));
    const heading = await screen.findByRole('heading', { level: 1, name: msg('route.settings.title') });
    await waitFor(() => {
      expect(heading).toHaveFocus();
    });
  });
});

describe('navigation generated from the registry (ADR 0073 decision 3, R-01)', () => {
  it('lists exactly the registered pages, in the order of the decision, with Settings last', () => {
    expect(navKeys(ALL_PAGES, { ...FEATURES, transcriptSearch: 'instance' })).toEqual([
      'workspace',
      'overview',
      'sessions',
      'activity',
      'tasks',
      'analytics',
      'search',
      'settings',
    ]);
    expect(navKeys(ALL_PAGES)).toEqual([
      'workspace',
      'overview',
      'sessions',
      'activity',
      'tasks',
      'analytics',
      'settings',
    ]);
  });

  it('lists the Workspace only for a user instance (a task instance, or one not known yet, keeps the old landing page)', () => {
    expect(navKeys(ALL_PAGES, FEATURES, 'user')).toContain('workspace');
    expect(navKeys(ALL_PAGES, FEATURES, 'task')).not.toContain('workspace');
    expect(navKeys(ALL_PAGES, FEATURES, null)).not.toContain('workspace');
    expect(navKeys(ALL_PAGES, FEATURES, 'task')).toEqual([
      'overview',
      'sessions',
      'activity',
      'tasks',
      'analytics',
      'settings',
    ]);
  });

  it('keeps the two-argument form: the Workspace is then hidden', () => {
    expect(navItems(ALL_PAGES, FEATURES).map((item) => item.key)).not.toContain('workspace');
  });

  it('never lists the session detail route', () => {
    expect(navKeys(ALL_PAGES)).not.toContain('sessionDetail');
  });

  it('drops a page that is not registered', () => {
    expect(navKeys(without(ALL_PAGES, 'tasks'))).toEqual([
      'workspace',
      'overview',
      'sessions',
      'activity',
      'analytics',
      'settings',
    ]);
    expect(navKeys({})).toEqual([]);
  });

  it('shows the search entry only when it is registered and the instance searches all sessions', () => {
    const instance = { ...FEATURES, transcriptSearch: 'instance' } as const;
    expect(navKeys(ALL_PAGES, instance)).toContain('search');
    expect(navKeys(ALL_PAGES, FEATURES)).not.toContain('search');
    expect(navKeys(ALL_PAGES, null)).not.toContain('search');
    expect(navKeys(without(ALL_PAGES, 'search'), instance)).not.toContain('search');
  });

  it('carries the icon, the group and the count of each entry; Tasks has no count', () => {
    const items = navItems(ALL_PAGES, FEATURES, 'user');
    const byKey = Object.fromEntries(items.map((item) => [item.key, item]));
    expect(byKey['sessions']).toMatchObject({ to: '/sessions', icon: 'sessions', group: 'main', countKey: 'sessions' });
    expect(byKey['settings']).toMatchObject({
      to: '/settings',
      icon: 'settings',
      group: 'footer',
      countKey: 'settings',
    });
    expect(byKey['tasks']?.countKey).toBeUndefined();
    expect(byKey['overview']).toMatchObject({ to: '/overview', titleKey: 'route.overview.title' });
    expect(byKey['workspace']).toMatchObject({ to: '/', icon: 'terminal', group: 'main' });
    expect(byKey['workspace']?.countKey).toBeUndefined();
  });
});

function LayoutProbe() {
  const spec = useRouteSpec();
  const layout = useRouteLayout();
  return <output data-testid="route-spec" data-key={spec?.key ?? 'none'} data-layout={layout} />;
}

describe('route spec and layout of the current location (design 04 2.1)', () => {
  it.each([
    ['/', 'workspace', 'bleed'],
    ['/overview', 'overview', 'page'],
    ['/sessions', 'sessions', 'page'],
    ['/sessions/abc-123', 'sessionDetail', 'page'],
    ['/settings', 'settings', 'page'],
    ['/no/such/page', 'none', 'page'],
  ] as const)('reads %s as %s with the %s layout', (path, key, layout) => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <LayoutProbe />
      </MemoryRouter>,
    );
    const probe = screen.getByTestId('route-spec');
    expect(probe).toHaveAttribute('data-key', key);
    expect(probe).toHaveAttribute('data-layout', layout);
  });

  it('matches the path alone: a query on "/" is still the Workspace', () => {
    render(
      <MemoryRouter initialEntries={['/?session=fixture-term-1']}>
        <LayoutProbe />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('route-spec')).toHaveAttribute('data-key', 'workspace');
  });
});

describe('registry (the seam of the later work packages)', () => {
  it('renders a registered page instead of the not-found page', async () => {
    const registry: PageRegistry = { sessions: lazyOf(() => <h1>Real sessions page</h1>) };
    renderAt('/sessions', registry);
    expect(await screen.findByRole('heading', { level: 1, name: 'Real sessions page' })).toBeInTheDocument();
    expect(screen.queryByText(msg('notFound.title'))).toBeNull();
  });

  it('renders a registered shell around the pages through an outlet', async () => {
    const Shell = () => (
      <div data-testid="shell">
        <Outlet />
      </div>
    );
    renderAt('/activity', { shell: lazyOf(Shell), activity: TITLED_PAGES.activity! });
    const shell = await screen.findByTestId('shell');
    expect(shell).toContainElement(await screen.findByRole('heading', { level: 1, name: msg('route.activity.title') }));
  });

  it('falls back to the bare main landmark when no shell is registered (CR-WP-49-2)', async () => {
    renderAt('/sessions', TITLED_PAGES);
    await screen.findByRole('heading', { level: 1, name: msg('route.sessions.title') });
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('mounts a registered legacy hash redirect before the routes', async () => {
    const Probe = () => <output data-testid="redirect-probe">mounted</output>;
    renderAt('/', { legacyHashRedirect: lazyOf(Probe) });
    expect(await screen.findByTestId('redirect-probe')).toBeInTheDocument();
  });
});

describe('route error boundary (04-ui.md section 3.4)', () => {
  it('shows the crash state for a page that throws and recovers on navigation', async () => {
    const user = userEvent.setup();
    const Boom = (): never => {
      throw new Error('kaboom');
    };
    renderAt('/sessions', { ...TITLED_PAGES, sessions: lazyOf(Boom) });
    expect(await screen.findByText(msg('common.viewFailed'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: msg('common.reloadView') })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: msg('common.copyErrorDetails') })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'go settings' }));
    expect(await screen.findByRole('heading', { level: 1, name: msg('route.settings.title') })).toBeInTheDocument();
    expect(screen.queryByText(msg('common.viewFailed'))).toBeNull();
  });

  it('keeps the shell alive when a page crashes', async () => {
    const Boom = (): never => {
      throw new Error('kaboom');
    };
    const Shell = () => (
      <div data-testid="shell">
        <Outlet />
      </div>
    );
    renderAt('/tasks', { shell: lazyOf(Shell), tasks: lazyOf(Boom) });
    expect(await screen.findByText(msg('common.viewFailed'))).toBeInTheDocument();
    expect(screen.getByTestId('shell')).toBeInTheDocument();
  });
});

/** A chunk a test finishes by hand, and the count of the loads that asked for it. */
function heldChunk(component: ComponentType) {
  let finish: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const load = vi.fn(async () => {
    await gate;
    return { default: component };
  });
  return { load, page: lazyPage(load), finish };
}

function FrameProbe() {
  return (
    <div data-testid="shell">
      <Outlet />
    </div>
  );
}

// O-2 (CAW-201): React holds back a reveal for 300 ms after a Suspense fallback, so the chunks the first screen needs are
// loaded before the routes are rendered, and a loaded chunk renders without a fallback.
describe('the chunks of the first screen', () => {
  it('renders a loaded chunk at once, without a fallback, and loads it once', async () => {
    const load = vi.fn(() => Promise.resolve({ default: () => <h1>Loaded page</h1> }));
    const Page = lazyPage(load);
    await Page.preload();

    const fallback = vi.fn(() => null);
    const Fallback = fallback;
    render(
      <Suspense fallback={<Fallback />}>
        <Page />
      </Suspense>,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Loaded page' })).toBeInTheDocument();
    expect(fallback).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('keeps one skeleton until the frame, the redirect and the page of the location have loaded', async () => {
    const frame = heldChunk(FrameProbe);
    const redirect = heldChunk(() => null);
    const page = heldChunk(() => <h1>Sessions chunk</h1>);
    const other = heldChunk(() => null);
    renderAt('/sessions', {
      shell: frame.page,
      legacyHashRedirect: redirect.page,
      sessions: page.page,
      settings: other.page,
    });
    // All three load side by side: none waits for another one.
    expect(frame.load).toHaveBeenCalledTimes(1);
    expect(redirect.load).toHaveBeenCalledTimes(1);
    expect(page.load).toHaveBeenCalledTimes(1);

    await act(async () => {
      frame.finish();
      redirect.finish();
      await Promise.all([frame.page.preload(), redirect.page.preload()]);
    });
    expect(screen.queryByTestId('shell')).toBeNull();
    expect(screen.getByText(msg('common.loadingPage'))).toBeInTheDocument();

    await act(async () => {
      page.finish();
      await page.page.preload();
    });
    expect(screen.getByTestId('shell')).toContainElement(screen.getByRole('heading', { name: 'Sessions chunk' }));
    expect(other.load).not.toHaveBeenCalled();
  });

  it('leaves a chunk that fails to the boundary of its route, which asks for it again', async () => {
    const load = vi.fn(() => Promise.reject(new Error('chunk fetch failed')));
    renderAt('/sessions', { sessions: lazyPage(load) });
    expect(await screen.findByText(msg('common.viewFailed'))).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });
});
