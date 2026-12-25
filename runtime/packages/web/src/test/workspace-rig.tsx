// What the tests of the Workspace session and of its two panels share: the providers of the page with the fakes of the seams
// (terminal engine and socket, event stream, resize observer) over a fake API. Not part of the app bundle.
import type { TerminalState } from '@mcs/shared';
import { useEffect, type ReactNode } from 'react';
import { vi } from 'vitest';

import { useWorkspaceSession, type WorkspaceSession } from '../pages/workspace/useWorkspaceSession.ts';
import { WorkspaceSessionContext } from '../pages/workspace/WorkspaceSessionContext.tsx';
import { createPrefs } from '../lib/prefs.ts';
import { AnnouncerProvider } from '../state/announcer.tsx';
import { createPrefsStore, type PrefsStore } from '../state/prefs-store.ts';
import { ShortcutRegistryProvider } from '../state/shortcuts-registry.tsx';
import { createToastStore, ToastStoreContext, type ToastStore } from '../state/toast-store.ts';
import { MQ_LIST_OVERLAY } from '../state/use-media-query.ts';
import { TerminalSeamsContext } from '../terminal/seams.ts';
import { createFakeApi, type FakeApi, type FakeHandlers } from './fake-api.ts';
import { createFakeEventSources } from './fake-event-source.ts';
import { fakeSeams, stubResizeObserver, type FakeTerminalSeams, type ResizeObserverStub } from './fake-terminal.ts';
import {
  makeAuthSession,
  makeFolder,
  makeFolderList,
  makeInstance,
  makeSessionPage,
  makeTerminalSession,
  makeTerminalState,
} from './fixtures/index.ts';

export interface WorkspaceRigOptions {
  state?: TerminalState;
  handlers?: FakeHandlers;
  prefsStore?: PrefsStore;
  /** The media query of the list overlay matches (a window below 1024 px). */
  overlay?: boolean;
}

export interface WorkspaceRig {
  api: FakeApi;
  fake: FakeTerminalSeams;
  observer: ResizeObserverStub;
  prefsStore: PrefsStore;
  toasts: ToastStore;
  /** The providers around the tree under test: pass it as `wrap` of a render. */
  wrap: (children: ReactNode) => ReactNode;
  /** The session of the Workspace as the panels get it, around `children`: render it inside the providers. */
  Session: (props: { children: ReactNode }) => ReactNode;
  /** What `Session` provided at its last commit. */
  session: () => WorkspaceSession;
}

/** Stubs the browser globals of the page (`vi.unstubAllGlobals()` takes them off) and builds the providers. */
export function workspaceRig(options: WorkspaceRigOptions = {}): WorkspaceRig {
  const observer = stubResizeObserver();
  const fake = fakeSeams();
  const sources = createFakeEventSources();
  function FakeEventSourceConstructor(url: string) {
    return sources.factory(url);
  }
  vi.stubGlobal('EventSource', FakeEventSourceConstructor);
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      media: query,
      matches: options.overlay === true && query === MQ_LIST_OVERLAY,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  );
  const state = options.state ?? makeTerminalState([makeTerminalSession(1), makeTerminalSession(2)]);
  const api = createFakeApi({
    instance: () => makeInstance(),
    authSession: () => makeAuthSession(true),
    terminalState: () => state,
    listFolders: () => makeFolderList([makeFolder(1, { activity: 'full' }), makeFolder(2)]),
    listSessions: () => makeSessionPage([]),
    ...options.handlers,
  });
  const prefsStore = options.prefsStore ?? createPrefsStore(createPrefs(null));
  const toasts = createToastStore();
  const wrap = (children: ReactNode): ReactNode => (
    <TerminalSeamsContext value={fake.seams}>
      <AnnouncerProvider>
        <ShortcutRegistryProvider>
          <ToastStoreContext value={toasts}>{children}</ToastStoreContext>
        </ShortcutRegistryProvider>
      </AnnouncerProvider>
    </TerminalSeamsContext>
  );
  let provided: WorkspaceSession | null = null;
  function Session({ children }: { children: ReactNode }): ReactNode {
    const session = useWorkspaceSession();
    useEffect(() => {
      provided = session;
    });
    return <WorkspaceSessionContext value={session}>{children}</WorkspaceSessionContext>;
  }
  const session = (): WorkspaceSession => {
    if (provided === null) throw new Error('workspaceRig: no session was rendered');
    return provided;
  };
  return { api, fake, observer, prefsStore, toasts, wrap, Session, session };
}

/**
 * Loads the chunks of the Workspace before a test renders a route: the page, the layout renderer, the panels of the built-in
 * layout and the terminal view. A cold first import is transformed by the test run and can take longer than a query waits.
 */
export async function preloadWorkspaceChunks(): Promise<void> {
  await Promise.all([
    import('../pages/workspace/WorkspacePage.tsx'),
    import('../layout-host/LayoutRenderer.tsx'),
    import('../panels-registry/projects/Panel.tsx'),
    import('../panels-registry/terminal/Panel.tsx'),
    import('../terminal/TerminalView.tsx'),
  ]);
}
