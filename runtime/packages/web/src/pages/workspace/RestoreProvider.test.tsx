import type { RestorableEntry, TerminalRestorableResponse, TerminalState } from '@mcs/shared';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { createPrefs } from '../../lib/prefs.ts';
import type { LiveSession } from '../../lib/workspace-view.ts';
import { AnnouncerProvider } from '../../state/announcer.tsx';
import { createPrefsStore } from '../../state/prefs-store.ts';
import { createFakeApi, errorResponse, type FakeApi, type FakeHandlers } from '../../test/fake-api.ts';
import {
  makeAuthSession,
  makeFolder,
  makeFolderList,
  makeInstance,
  makeSessionPage,
  makeTerminalSession,
  makeTerminalState,
  restorableEntryFixture,
  restorableFixture,
  sessionId,
} from '../../test/fixtures/index.ts';
import { msg } from '../../test/msg.ts';
import { renderWithIntl } from '../../test/render.tsx';
import { GhostRows } from './GhostRows.tsx';
import { RestoreBanner } from './RestoreBanner.tsx';
import { RestoreProvider, useRestore } from './RestoreProvider.tsx';

const RUN_ID = '0123456789ab';

interface Server {
  list: TerminalRestorableResponse;
  terminal: TerminalState;
}

/** A server whose resume turns the entry into a live terminal, as the real one does. */
function fakeServer(
  entries: RestorableEntry[] = [restorableEntryFixture(1), restorableEntryFixture(2)],
  extra: FakeHandlers = {},
) {
  const server: Server = { list: restorableFixture(entries), terminal: makeTerminalState([]) };
  let started = 0;
  const api: FakeApi = createFakeApi({
    instance: () => makeInstance(),
    authSession: () => makeAuthSession(true),
    listFolders: () => makeFolderList([makeFolder(1), makeFolder(2), makeFolder(3)]),
    listSessions: () => makeSessionPage([]),
    terminalState: () => server.terminal,
    terminalRestorable: () => server.list,
    terminalRestorableForget: (_query, request) => {
      const { ids } = request.body as { ids: string[] };
      server.list = { ...server.list, entries: server.list.entries.filter((entry) => !ids.includes(entry.id)) };
      return { forgotten: ids.length };
    },
    terminalResume: (_query, request) => {
      const { sessionId: id } = request.body as { sessionId: string };
      started += 1;
      server.list = { ...server.list, entries: server.list.entries.filter((entry) => entry.sessionId !== id) };
      const session = makeTerminalSession(started);
      server.terminal = makeTerminalState([...server.terminal.sessions, session]);
      return { session };
    },
    ...extra,
  });
  return { api, server };
}

/** What the sidebar draws of the provider. */
function Surface(): ReactNode {
  const restore = useRestore();
  const rows = [...restore.view.ghostsByFolder.values()].flat().concat(restore.view.unlisted);
  return (
    <>
      <RestoreBanner banner={restore.view.banner} actions={restore} />
      <GhostRows rows={rows} actions={restore} />
    </>
  );
}

function renderProvider(api: FakeApi, o: { selected?: string; dismissed?: string } = {}) {
  const onSelect = vi.fn<(session: LiveSession, options: { focus: boolean }) => void>();
  const onResumeCopy = vi.fn<(id: string) => void>();
  const prefsStore = createPrefsStore(createPrefs(null));
  if (o.dismissed !== undefined) prefsStore.setPref('restoreDismissed', o.dismissed);
  const rendered = renderWithIntl(
    <RestoreProvider selected={o.selected ?? ''} onSelect={onSelect} onResumeCopy={onResumeCopy}>
      <Surface />
    </RestoreProvider>,
    { api, prefsStore, locale: 'en', wrap: (children) => <AnnouncerProvider>{children}</AnnouncerProvider> },
  );
  return { ...rendered, onSelect, onResumeCopy };
}

const restoreAllButton = (): Promise<HTMLElement> =>
  screen.findByRole('button', { name: msg('workspace.restore.all') });
const restoreOneName = [msg('workspace.restore.row.restore'), 'app-1'].join(' ');
const liveRegion = (): HTMLElement => {
  const found = document.getElementById('live-region');
  if (found === null) throw new Error('no live region');
  return found;
};

const resumed = (api: FakeApi): unknown[] => api.callsTo('terminalResume').map((call) => call.body);

describe('RestoreProvider', () => {
  it('is inert without a provider', () => {
    renderWithIntl(<Surface />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('restores one after another through the resume route, selects the first and says how many', async () => {
    const { api } = fakeServer();
    const { onSelect } = renderProvider(api);
    await userEvent.click(await restoreAllButton());
    await waitFor(() => {
      expect(liveRegion()).toHaveTextContent(msg('workspace.restore.done', { count: 2 }));
    });
    expect(resumed(api)).toEqual([
      { sessionId: sessionId(1), fork: false },
      { sessionId: sessionId(2), fork: false },
    ]);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0]?.[1]).toEqual({ focus: false });
    await waitFor(() => {
      expect(screen.queryByRole('listitem')).toBeNull();
    });
    expect(screen.queryByRole('status', { name: /./u })).toBeNull();
    expect(api.violations).toEqual([]);
  });

  it('selects nothing during "Restore all" when a terminal is selected already', async () => {
    const { api } = fakeServer();
    const { onSelect } = renderProvider(api, { selected: 'fixture-term-9' });
    await userEvent.click(await restoreAllButton());
    await waitFor(() => {
      expect(screen.queryByRole('listitem')).toBeNull();
    });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('restores one row and selects it with the focus', async () => {
    const { api } = fakeServer([restorableEntryFixture(1)]);
    const { onSelect } = renderProvider(api, { selected: 'fixture-term-9' });
    await userEvent.click(await screen.findByRole('button', { name: restoreOneName }));
    await waitFor(() => {
      expect(onSelect).toHaveBeenCalledTimes(1);
    });
    expect(onSelect.mock.calls[0]?.[1]).toEqual({ focus: true });
    await waitFor(() => {
      expect(screen.queryByRole('listitem')).toBeNull();
    });
  });

  it('keeps a failure on its row, goes on, and retries the failed ones', async () => {
    let refuse = true;
    const { api, server } = fakeServer(undefined, {
      terminalResume: (_query, request) => {
        const { sessionId: id } = request.body as { sessionId: string };
        if (refuse && id === sessionId(1)) return errorResponse('resume_unavailable');
        server.list = { ...server.list, entries: server.list.entries.filter((entry) => entry.sessionId !== id) };
        return { session: makeTerminalSession(5) };
      },
    });
    renderProvider(api);
    await userEvent.click(await restoreAllButton());
    const retry = await screen.findByRole('button', { name: msg('workspace.restore.retryFailed') });
    expect(screen.getByRole('status', { name: /./u })).toHaveTextContent(
      msg('workspace.restore.failedSummary', { count: 1 }),
    );
    expect(resumed(api)).toHaveLength(2);
    expect(screen.getByRole('listitem')).toHaveTextContent('app-1');
    refuse = false;
    await userEvent.click(retry);
    await waitFor(() => {
      expect(screen.queryByRole('listitem')).toBeNull();
    });
    expect(resumed(api)).toHaveLength(3);
  });

  it('retries the failed ones without a second resume for a row that is starting already', async () => {
    let refuse = true;
    const finish: (() => void)[] = [];
    const { api } = fakeServer(undefined, {
      terminalResume: () => {
        if (refuse) return errorResponse('resume_unavailable');
        return new Promise((resolve) => {
          finish.push(() => {
            resolve({ session: makeTerminalSession(finish.length) });
          });
        });
      },
    });
    renderProvider(api);
    await userEvent.click(await restoreAllButton());
    const retry = await screen.findByRole('button', { name: msg('workspace.restore.retryFailed') });
    refuse = false;
    await userEvent.click(screen.getByRole('button', { name: [msg('common.retry'), 'app-1'].join(' ') }));
    await waitFor(() => {
      expect(resumed(api)).toHaveLength(3);
    });
    await userEvent.click(retry);
    await waitFor(() => {
      expect(resumed(api).length).toBeGreaterThan(3);
    });
    expect(resumed(api).slice(2)).toEqual([
      { sessionId: sessionId(1), fork: false },
      { sessionId: sessionId(2), fork: false },
    ]);
    await act(async () => {
      for (const done of finish) done();
      await Promise.resolve();
    });
  });

  it('stops at the limit of sessions and says so', async () => {
    const { api } = fakeServer(undefined, { terminalResume: () => errorResponse('terminal_limit') });
    renderProvider(api);
    await userEvent.click(await restoreAllButton());
    await screen.findByText(msg('workspace.restore.limitStopped'));
    expect(resumed(api)).toHaveLength(1);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('"Stop restoring" lets the call in flight finish and starts no other', async () => {
    let finish: () => void = () => undefined;
    const { api } = fakeServer(undefined, {
      terminalResume: () =>
        new Promise((resolve) => {
          finish = () => {
            resolve({ session: makeTerminalSession(1) });
          };
        }),
    });
    renderProvider(api);
    await userEvent.click(await restoreAllButton());
    await userEvent.click(await screen.findByRole('button', { name: msg('workspace.restore.stop') }));
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    await restoreAllButton();
    expect(resumed(api)).toHaveLength(1);
  });

  it('leaving the page lets the call in flight finish, starts no other and selects nothing', async () => {
    let finish: () => void = () => undefined;
    const { api } = fakeServer(undefined, {
      terminalResume: () =>
        new Promise((resolve) => {
          finish = () => {
            resolve({ session: makeTerminalSession(1) });
          };
        }),
    });
    const { onSelect, unmount } = renderProvider(api);
    await userEvent.click(await restoreAllButton());
    await waitFor(() => {
      expect(resumed(api)).toHaveLength(1);
    });
    unmount();
    await act(async () => {
      finish();
      await new Promise((resolve) => setImmediate(resolve));
    });
    expect(resumed(api)).toHaveLength(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('dismisses the banner of this run in the preferences and keeps the rows', async () => {
    const { api } = fakeServer();
    const { prefsStore } = renderProvider(api);
    await userEvent.click(await screen.findByRole('button', { name: msg('workspace.restore.dismiss') }));
    expect(screen.queryByRole('status', { name: /./u })).toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(prefsStore.getSnapshot().restoreDismissed).toBe(RUN_ID);
  });

  it('shows the banner for a run that was not dismissed', async () => {
    const { api } = fakeServer();
    renderProvider(api, { dismissed: 'ffffffffffff' });
    expect(await restoreAllButton()).toBeInTheDocument();
  });

  it('forgets a row', async () => {
    const { api } = fakeServer([restorableEntryFixture(1)]);
    renderProvider(api);
    await userEvent.click(
      await screen.findByRole('button', { name: [msg('workspace.restore.row.forget'), 'app-1'].join(' ') }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('listitem')).toBeNull();
    });
    expect(api.callsTo('terminalRestorableForget').map((call) => call.body)).toEqual([{ ids: ['r_000000000001'] }]);
  });

  it('hands a copy of a session that is open elsewhere to the page', async () => {
    const { api } = fakeServer([restorableEntryFixture(1, { status: 'blocked', blocked: 'live_elsewhere' })]);
    const { onResumeCopy } = renderProvider(api);
    await userEvent.click(
      await screen.findByRole('button', { name: [msg('workspace.dialog.resume.fork'), 'app-1'].join(' ') }),
    );
    expect(onResumeCopy).toHaveBeenCalledWith(sessionId(1));
    expect(resumed(api)).toEqual([]);
  });

  it('shows nothing when the list cannot be read', async () => {
    const { api } = fakeServer(undefined, { terminalRestorable: () => errorResponse('internal_error') });
    renderProvider(api);
    await waitFor(() => {
      expect(api.callsTo('terminalRestorable').length).toBeGreaterThan(0);
    });
    expect(screen.queryByRole('status', { name: /./u })).toBeNull();
    expect(screen.queryByRole('listitem')).toBeNull();
  });
});
