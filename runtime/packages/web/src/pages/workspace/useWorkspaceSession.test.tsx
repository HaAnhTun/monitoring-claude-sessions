// LH-11 (ADR 0124): the session of the Workspace on its own. The cases are those of the page test (WorkspacePage.test.tsx),
// asked of the hook: the address is the selection, a click asks for the focus once, the last terminal is restored once, and the
// flows start, stop and resume and say so.
import { act, waitFor } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPrefs } from '../../lib/prefs.ts';
import { createPrefsStore } from '../../state/prefs-store.ts';
import {
  makeLinkedTerminalSession,
  makeSession,
  makeTerminalSession,
  makeTerminalState,
  sessionId,
} from '../../test/fixtures/index.ts';
import { msg } from '../../test/msg.ts';
import { renderHookWithProviders } from '../../test/render.tsx';
import { workspaceRig, type WorkspaceRigOptions } from '../../test/workspace-rig.tsx';
import { useWorkspaceSession } from './useWorkspaceSession.ts';

const ONE = makeTerminalSession(1);
const TWO = makeTerminalSession(2);

function render(options: WorkspaceRigOptions & { route?: string } = {}) {
  const rig = workspaceRig(options);
  const view = renderHookWithProviders(
    () => ({ session: useWorkspaceSession(), location: useLocation(), navigate: useNavigate() }),
    { api: rig.api, prefsStore: rig.prefsStore, route: options.route ?? '/', wrap: rig.wrap },
  );
  const now = () => view.result.current;
  const where = () => `${now().location.pathname}${now().location.search}`;
  const loaded = () =>
    waitFor(() => {
      expect(now().session.pane.state.kind).not.toBe('loading');
    });
  return { rig, view, now, where, loaded };
}

const toasts = (rig: ReturnType<typeof workspaceRig>): string[] =>
  rig.toasts.getSnapshot().map((toast) => toast.message);

const prefsWith = (lastTerminal: string) => {
  const store = createPrefsStore(createPrefs(null));
  store.setPref('lastTerminal', lastTerminal);
  return store;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('LH-11 useWorkspaceSession', () => {
  it('takes the selection from the address and remembers a session that runs', async () => {
    const { rig, now, loaded } = render({ route: `/?session=${TWO.name}` });
    await loaded();
    expect(now().session.selected).toBe(TWO.name);
    expect(now().session.folder).toBe(TWO.path);
    expect(now().session.pane.state).toMatchObject({ kind: 'terminal', session: { name: TWO.name }, ended: null });
    await waitFor(() => {
      expect(rig.prefsStore.getSnapshot().lastTerminal).toBe(TWO.name);
    });
  });

  it('restores the last terminal once for a bare address, and not after the person left it', async () => {
    const { now, where } = render({ prefsStore: prefsWith(TWO.name) });
    await waitFor(() => {
      expect(where()).toBe(`/?session=${TWO.name}`);
    });
    await act(async () => {
      await now().navigate('/');
    });
    expect(where()).toBe('/');
    expect(now().session.pane.state.kind).toBe('none-selected');
    expect(now().session.folder).toBeNull();
  });

  it('asks for the focus once after a click, then clears the history entry', async () => {
    const { now, loaded } = render();
    await loaded();
    await act(async () => {
      await now().navigate(`/?session=${ONE.name}`, { state: { focusTerminal: true } });
    });
    await waitFor(() => {
      expect(now().location.state).toBeNull();
    });
    expect(now().session.pane.state).toMatchObject({ kind: 'terminal', focus: true });
  });

  it('selects a started session with the focus and says so', async () => {
    const { rig, now, where, loaded } = render();
    await loaded();
    act(() => {
      now().session.projects.onNewSession({ name: 'FIXTURE folder', path: ONE.path, known: true });
    });
    expect(now().session.dialogs.newSession.target).toMatchObject({ path: ONE.path });
    act(() => {
      now().session.dialogs.newSession.onStarted(ONE);
    });
    expect(now().session.dialogs.newSession.target).toBeNull();
    expect(where()).toBe(`/?session=${ONE.name}`);
    expect(toasts(rig)).toEqual([msg('workspace.toast.started', { name: ONE.name })]);
  });

  it('after a stop selects the next session, forgets the stopped one and says so', async () => {
    const { rig, now, where, loaded } = render({ route: `/?session=${ONE.name}` });
    await loaded();
    const state = now().session.pane.state;
    if (state.kind !== 'terminal') throw new Error('no terminal');
    act(() => {
      now().session.pane.onStop(state.session);
    });
    expect(now().session.dialogs.stop.session?.name).toBe(ONE.name);
    act(() => {
      now().session.dialogs.stop.onStopped(ONE.name);
    });
    expect(now().session.dialogs.stop.session).toBeNull();
    expect(where()).toBe(`/?session=${TWO.name}`);
    expect(toasts(rig)).toContain(msg('workspace.toast.stopped', { name: ONE.name }));
  });

  it('opens the path dialog for another folder where there is no native dialog, and the resume dialog', async () => {
    const { now, loaded } = render({
      state: makeTerminalState([makeLinkedTerminalSession(1)], {
        capabilities: { ...makeTerminalState([]).capabilities, folderPicker: false },
      }),
    });
    await loaded();
    act(() => {
      now().session.projects.onOtherFolder();
    });
    expect(now().session.dialogs.folderPath.open).toBe(true);
    act(() => {
      now().session.dialogs.folderPath.onCancel();
      now().session.projects.onResume(makeSession({ id: sessionId(7) }));
    });
    expect(now().session.dialogs.folderPath.open).toBe(false);
    expect(now().session.dialogs.resume.sessionId).toBe(sessionId(7));
  });

  it('keeps the ended state until another session is selected', async () => {
    const { now, loaded } = render({ route: `/?session=${ONE.name}` });
    await loaded();
    const state = now().session.pane.state;
    if (state.kind !== 'terminal') throw new Error('no terminal');
    act(() => {
      now().session.pane.onEnded({ name: ONE.name, session: state.session, exitCode: 3, killed: false });
    });
    expect(now().session.pane.state).toMatchObject({ kind: 'terminal', ended: { exitCode: 3 } });
    await act(async () => {
      await now().navigate(`/?session=${TWO.name}`);
    });
    expect(now().session.pane.state).toMatchObject({ kind: 'terminal', ended: null });
  });

  it('folds the project column with the preference', async () => {
    const { rig, now, loaded } = render();
    await loaded();
    expect(now().session.listState).toBe('open');
    act(() => {
      now().session.pane.list?.onToggle();
    });
    expect(now().session.listState).toBe('collapsed');
    expect(rig.prefsStore.getSnapshot().workspaceCollapsed).toBe(true);
    expect(now().session.pane.onOtherFolder).toBeDefined();
  });
});
