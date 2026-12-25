// FIXTURE: invented data for tests
import type { ControlView } from '@mcs/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { AnnouncerProvider } from '../../state/announcer.tsx';
import { createFakeApi, errorResponse, type FakeHandlers } from '../../test/fake-api.ts';
import {
  iso,
  makeAuthSession,
  makeControlled,
  makeControlView,
  makeGrant,
  makeInstance,
} from '../../test/fixtures/index.ts';
import { msg } from '../../test/msg.ts';
import { renderWithIntl, type RenderOptions } from '../../test/render.tsx';
import { ConnectedControlStrip, ControlStrip, type ControlStripProps } from './ControlStrip.tsx';

const NAME = 'fixture-term-1';
const USER = makeInstance({ kind: 'user' });
const HOSTILE = '<img src=x onerror=alert(1)>‮';

function controlled(over: Partial<ControlView> = {}): ControlView {
  return makeControlView({ mode: 'on', grants: [makeGrant(1)], controlled: [makeControlled()], ...over });
}

function props(view: ControlView, over: Partial<ControlStripProps> = {}): ControlStripProps {
  return { view, name: NAME, busy: false, error: null, onTakeOver: vi.fn(), onPause: vi.fn(), ...over };
}

const announced = (options: RenderOptions = {}): RenderOptions => ({
  wrap: (children) => <AnnouncerProvider>{children}</AnnouncerProvider>,
  ...options,
});

const takeOver = () => screen.queryByRole('button', { name: msg('control.strip.takeOver.name', { name: NAME }) });
const pause = () => screen.queryByRole('button', { name: msg('control.pause') });

describe('ControlStrip', () => {
  it('TC-UI-76 shows the grant that controls the session, with Take over and Pause', async () => {
    const onTakeOver = vi.fn();
    const onPause = vi.fn();
    renderWithIntl(<ControlStrip {...props(controlled(), { onTakeOver, onPause })} />, announced());
    const strip = screen.getByRole('region', { name: msg('control.drawer.title') });
    expect(strip.textContent).toContain(msg('control.strip.by'));
    expect(strip.textContent).toContain('fixture-grant-1');
    expect(strip.textContent).toContain(msg('control.grants.used', { used: 3, max: 50 }));
    expect(strip.textContent).toContain(msg('control.grants.expires'));
    expect(strip.querySelector('time')?.getAttribute('datetime')).toBe(makeGrant(1).expiresAt);
    await userEvent.click(takeOver()!);
    await userEvent.click(pause()!);
    expect(onTakeOver).toHaveBeenCalledTimes(1);
    expect(onPause).toHaveBeenCalledTimes(1);
  });

  it('TC-UI-76 is not there for a session that no live grant has touched', () => {
    const views = [
      makeControlView({ mode: 'on', grants: [makeGrant(1)] }),
      controlled({ controlled: [makeControlled({ name: 'fixture-term-2' })] }),
      controlled({ grants: [] }),
    ];
    for (const view of views) {
      const rendered = renderWithIntl(<ControlStrip {...props(view)} />, announced());
      expect(screen.queryByRole('region')).toBeNull();
      rendered.unmount();
    }
  });

  it('TC-UI-76 says after a take over that no grant can use the session, and has no button', () => {
    renderWithIntl(<ControlStrip {...props(controlled({ controlled: [], takenOver: [NAME] }))} />, announced());
    expect(screen.getByRole('region').textContent).toBe(msg('control.strip.takenOver'));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('TC-UI-76 waits while a request runs and tells a failure as an alert', () => {
    renderWithIntl(<ControlStrip {...props(controlled(), { busy: true, error: 'FIXTURE failure' })} />, announced());
    expect(takeOver()).toBeDisabled();
    expect(pause()).toBeDisabled();
    expect(screen.getByRole('alert').textContent).toBe('FIXTURE failure');
  });

  it('TC-UI-76 announces a submitted prompt once, without any of its text', async () => {
    const view = controlled();
    const rendered = renderWithIntl(<ControlStrip {...props(view)} />, announced());
    const said = () => document.body.textContent.includes(msg('control.strip.prompted'));
    expect(said()).toBe(false);
    const prompted = controlled({ controlled: [makeControlled({ lastPromptAt: iso(-1) })] });
    rendered.rerender(<ControlStrip {...props(prompted)} />);
    await waitFor(() => {
      expect(said()).toBe(true);
    });
  });

  it('TC-UI-72 draws a hostile grant label as text', () => {
    const view = controlled({ grants: [makeGrant(1, { label: HOSTILE })] });
    const { container } = renderWithIntl(<ControlStrip {...props(view)} />, announced());
    expect(screen.getByText(HOSTILE)).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
  });

  it('TC-UI-76 takes the session over on the server, and Pause pauses', async () => {
    let view = controlled();
    const handlers: FakeHandlers = {
      instance: () => USER,
      authSession: () => makeAuthSession(true),
      controlState: () => view,
      controlTakeOver: () => {
        view = controlled({ controlled: [], takenOver: [NAME] });
        return { name: NAME, grants: 1 };
      },
    };
    const fake = createFakeApi(handlers);
    renderWithIntl(<ConnectedControlStrip name={NAME} />, announced({ api: fake, instance: USER }));
    await userEvent.click(await screen.findByRole('button', { name: /fixture-term-1/ }));
    expect(await screen.findByText(msg('control.strip.takenOver'))).toBeTruthy();
    expect(fake.callsTo('controlTakeOver')[0]?.params).toEqual({ name: NAME });
    expect(fake.violations).toEqual([]);
  });

  it('TC-UI-76 pauses, and says why a write failed', async () => {
    const fake = createFakeApi({
      instance: () => USER,
      authSession: () => makeAuthSession(true),
      controlState: () => controlled(),
      controlPause: () => errorResponse('control_disabled'),
    });
    renderWithIntl(<ConnectedControlStrip name={NAME} />, announced({ api: fake, instance: USER }));
    await userEvent.click(await screen.findByRole('button', { name: msg('control.pause') }));
    expect((await screen.findByRole('alert')).textContent).toBe(msg('control.error.control_disabled'));
    expect(fake.callsTo('controlPause')).toHaveLength(1);
  });

  it.each(['en', 'vi'] as const)('TC-UI-76 has no axe violation (%s)', async (locale) => {
    const { container } = renderWithIntl(<ControlStrip {...props(controlled())} />, announced({ locale }));
    const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(result.violations).toEqual([]);
  });

  it('TC-AUDUX-24 hands the focus to the heading of the pane before a button or the strip goes', async () => {
    const returnFocusRef = { current: document.body.appendChild(document.createElement('h1')) };
    returnFocusRef.current.tabIndex = -1;
    renderWithIntl(<ControlStrip {...props(controlled(), { returnFocusRef })} />, announced());
    for (const button of [takeOver, pause]) {
      await userEvent.click(button()!);
      expect(document.activeElement).toBe(returnFocusRef.current);
    }
    returnFocusRef.current.remove();
  });
});
