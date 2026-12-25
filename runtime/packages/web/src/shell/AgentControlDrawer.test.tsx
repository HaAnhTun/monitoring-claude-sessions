import type { ControlView } from '@mcs/shared';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { enMessages } from '../i18n/messages/en.ts';
import { viMessages } from '../i18n/messages/vi.ts';
import { createCatalogues, createT } from '../i18n/translate.ts';
import { createFakeApi } from '../test/fake-api.ts';
import {
  iso,
  makeAuthSession,
  makeControlView,
  makeFolderList,
  makeGrant,
  makeInstance,
  makeTerminalState,
} from '../test/fixtures/index.ts';
import { msg } from '../test/msg.ts';
import { renderWithIntl } from '../test/render.tsx';
import {
  AgentControlDrawer,
  ConnectedAgentControlDrawer,
  type AgentControlDrawerProps,
} from './AgentControlDrawer.tsx';

function props(view: ControlView, over: Partial<AgentControlDrawerProps> = {}): AgentControlDrawerProps {
  return {
    view,
    busy: false,
    error: null,
    onSetMode: vi.fn(),
    onPause: vi.fn(),
    onResume: vi.fn(),
    onRevoke: vi.fn(),
    onClose: vi.fn(),
    onCreate: vi.fn(),
    activity: <p>FIXTURE activity</p>,
    ...over,
  };
}

const button = (key: 'control.pause' | 'control.resume' | 'common.close') =>
  screen.queryByRole('button', { name: msg(key) });
const signInNotice = /A sign-in link was created at /;

describe('AgentControlDrawer', () => {
  it('TC-UI-73 is a dialog whose switch is a checkbox that is off by default, with one honest sentence', async () => {
    const onSetMode = vi.fn();
    renderWithIntl(<AgentControlDrawer {...props(makeControlView(), { onSetMode })} />);
    expect(screen.getByRole('dialog', { name: msg('control.drawer.title') })).toBeTruthy();
    const toggle = screen.getByRole('checkbox', { name: msg('control.switch') });
    expect(toggle).toHaveProperty('checked', false);
    expect(screen.getByText(msg('control.switch.hint'))).toBeTruthy();
    expect(button('control.pause')).toBeNull();
    expect(button('control.resume')).toBeNull();
    await userEvent.click(toggle);
    expect(onSetMode).toHaveBeenCalledExactlyOnceWith('on');
  });

  it('TC-UI-73 offers Pause with one press while it is on, and turns off from the same checkbox', async () => {
    const onPause = vi.fn();
    const onSetMode = vi.fn();
    renderWithIntl(<AgentControlDrawer {...props(makeControlView({ mode: 'on' }), { onPause, onSetMode })} />);
    await userEvent.click(button('control.pause')!);
    expect(onPause).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('checkbox'));
    expect(onSetMode).toHaveBeenCalledExactlyOnceWith('off');
    expect(button('control.resume')).toBeNull();
  });

  it('TC-UI-73 says why it is paused and resumes from there, also after the audit failed', async () => {
    const onResume = vi.fn();
    const view = makeControlView({ mode: 'paused', pausedReason: 'audit_failed', auditHealthy: false });
    const { unmount } = renderWithIntl(<AgentControlDrawer {...props(view, { onResume })} />);
    expect(screen.getByText(msg('control.paused.audit'))).toBeTruthy();
    // resume is the only thing that tries the audit again: the button stays usable and the server decides
    await userEvent.click(button('control.resume')!);
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(button('control.pause')).toBeNull();
    unmount();
    renderWithIntl(<AgentControlDrawer {...props(makeControlView({ mode: 'paused', pausedReason: 'human' }))} />);
    expect(screen.getByText(msg('control.paused.human'))).toBeTruthy();
  });

  it('TC-UI-73 tells of a sign-in link politely, only while the switch is not off', () => {
    const accessCodes = { lastAt: iso(-90), count: 2 };
    const off = renderWithIntl(<AgentControlDrawer {...props(makeControlView({ accessCodes }))} />);
    expect(screen.queryByText(signInNotice)).toBeNull();
    off.unmount();
    for (const mode of ['on', 'paused'] as const) {
      const view = makeControlView({ mode, pausedReason: mode === 'paused' ? 'human' : null, accessCodes });
      const rendered = renderWithIntl(<AgentControlDrawer {...props(view)} />);
      const notice = screen.getByText(signInNotice);
      expect(notice.getAttribute('role')).toBe('status');
      // the hour and the minute only
      expect(notice.textContent).toMatch(/at \d{1,2}:\d{2}( [AP]M)?$/);
      rendered.unmount();
    }
    renderWithIntl(<AgentControlDrawer {...props(makeControlView({ mode: 'on' }))} />);
    expect(screen.queryByText(signInNotice)).toBeNull();
  });

  it('TC-UI-74a lists the grants and revokes the one asked for, and shows a failure as an alert', async () => {
    const onRevoke = vi.fn();
    const view = makeControlView({ mode: 'on', grants: [makeGrant(1)] });
    renderWithIntl(<AgentControlDrawer {...props(view, { onRevoke, error: 'FIXTURE failure' })} />);
    await userEvent.click(
      screen.getByRole('button', { name: msg('control.grants.revoke.name', { label: 'fixture-grant-1' }) }),
    );
    expect(onRevoke).toHaveBeenCalledExactlyOnceWith(makeGrant(1).id);
    expect(screen.getByRole('alert').textContent).toBe('FIXTURE failure');
  });

  it('TC-UI-74b offers a new grant only while the switch is on, and keeps the activity in every mode', async () => {
    const onCreate = vi.fn();
    for (const mode of ['off', 'paused'] as const) {
      const view = makeControlView({ mode, pausedReason: mode === 'paused' ? 'human' : null });
      const rendered = renderWithIntl(<AgentControlDrawer {...props(view)} />);
      expect(screen.queryByRole('button', { name: msg('control.create') })).toBeNull();
      expect(screen.getByText('FIXTURE activity')).toBeTruthy();
      rendered.unmount();
    }
    renderWithIntl(<AgentControlDrawer {...props(makeControlView({ mode: 'on' }), { onCreate })} />);
    await userEvent.click(screen.getByRole('button', { name: msg('control.create') }));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('TC-UI-74b opens the dialog beside the drawer, so that Escape in it leaves the drawer open', async () => {
    const onClose = vi.fn();
    const user = makeInstance({ kind: 'user' });
    const api = createFakeApi({
      instance: () => user,
      authSession: () => makeAuthSession(true),
      listFolders: () => makeFolderList([]),
      terminalState: () => makeTerminalState([]),
      controlAudit: () => ({ lines: [], total: 0 }),
    });
    renderWithIntl(<ConnectedAgentControlDrawer view={makeControlView({ mode: 'on' })} onClose={onClose} />, {
      api,
      instance: user,
    });
    expect(api.callsTo('controlAudit')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: msg('control.activity') }));
    expect(await screen.findByText(msg('control.activity.empty'))).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: msg('control.create') }));
    const field = await screen.findByRole('textbox', { name: msg('control.create.label') });
    expect(screen.getAllByRole('dialog')).toHaveLength(2);
    await userEvent.type(field, '{Escape}');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('TC-UI-73 closes with its button and with Escape, and offers nothing that allows always', async () => {
    const onClose = vi.fn();
    renderWithIntl(<AgentControlDrawer {...props(makeControlView({ mode: 'on' }), { onClose })} />);
    await userEvent.click(button('common.close')!);
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('dialog').textContent).not.toMatch(/always/i);
  });

  it.each(['en', 'vi'] as const)('TC-UI-73 has no axe violation (%s)', async (locale) => {
    const view = makeControlView({
      mode: 'paused',
      pausedReason: 'audit_failed',
      auditHealthy: false,
      grants: [makeGrant(1), makeGrant(2)],
      accessCodes: { lastAt: iso(-90), count: 1 },
    });
    const t = createT(locale, createCatalogues({ initial: { en: enMessages, vi: viMessages } }));
    const { container } = renderWithIntl(
      <AgentControlDrawer {...props(view, { error: t('control.error.control_disabled') })} />,
      { locale },
    );
    const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(result.violations).toEqual([]);
  });
});
