// FIXTURE: invented data for tests
import { CONTROL_LIMITS } from '@mcs/shared';
import type { QueryClient } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { createFakeApi, errorResponse, type FakeApi, type FakeHandlers } from '../test/fake-api.ts';
import {
  FIXTURE_BEARER,
  makeAuthSession,
  makeControlView,
  makeFolder,
  makeFolderList,
  makeGrant,
  makeInstance,
  makeTerminalSession,
  makeTerminalState,
} from '../test/fixtures/index.ts';
import { msg } from '../test/msg.ts';
import { renderWithIntl, type RenderOptions } from '../test/render.tsx';
import { ConnectedCreateGrantDialog, CreateGrantDialog, type CreateGrantDialogProps } from './CreateGrantDialog.tsx';

const USER = makeInstance({ kind: 'user' });
const HOSTILE = '<img src=x onerror=alert(1)>‮';

function api(handlers: FakeHandlers = {}): FakeApi {
  return createFakeApi({
    instance: () => USER,
    authSession: () => makeAuthSession(true),
    controlState: () => makeControlView({ mode: 'on' }),
    // the third is a folder that was deleted from the disk: its path stays, a session cannot start in it
    listFolders: () =>
      makeFolderList([
        makeFolder(1),
        makeFolder(2, { path: null, canStart: false }),
        makeFolder(3, { exists: false, canStart: false }),
      ]),
    terminalState: () => makeTerminalState([makeTerminalSession(4)]),
    controlCreateGrant: () => ({ grant: makeGrant(3), bearer: FIXTURE_BEARER }),
    ...handlers,
  });
}

/** The dialog as the drawer holds it: it exists only while it is open. */
function Opened({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(true);
  return open ? (
    <ConnectedCreateGrantDialog
      launchUnprompted={false}
      onClose={() => {
        setOpen(false);
        onClose();
      }}
    />
  ) : null;
}

function cacheText(queryClient: QueryClient): string {
  return JSON.stringify([
    queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.state),
    queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state),
  ]);
}

function props(over: Partial<CreateGrantDialogProps> = {}): CreateGrantDialogProps {
  return {
    folders: [{ key: 'fixture-app-1', name: 'fixture-app-1', path: '/fixture/projects/app-1', canStart: true }],
    sessions: ['fixture-term-4'],
    launchUnprompted: false,
    onCreate: vi.fn(() => Promise.resolve({ bearer: FIXTURE_BEARER })),
    onClose: vi.fn(),
    ...over,
  };
}

const render = (node: React.ReactElement, options: RenderOptions = {}) => renderWithIntl(node, options);
const createButton = () => screen.getByRole('button', { name: msg('control.create.confirm') });
const nameField = () => screen.getByRole('textbox', { name: msg('control.create.label') });
const box = (name: string | RegExp) => screen.getByRole('checkbox', { name });
const number = (name: string) => screen.getByRole('spinbutton', { name });

describe('CreateGrantDialog', () => {
  it('TC-UI-74b starts with the least: watch only, four hours, the budgets of the defaults, nothing unprompted', () => {
    render(<CreateGrantDialog {...props()} />);
    expect(screen.getByRole('dialog', { name: msg('control.create') })).toBeTruthy();
    expect(box(msg('control.verb.observe'))).toHaveProperty('checked', true);
    for (const verb of ['spawn', 'prompt', 'interrupt', 'kill', 'note'] as const) {
      expect(box(msg(`control.verb.${verb}`))).toHaveProperty('checked', false);
    }
    expect(box('fixture-app-1')).toHaveProperty('checked', false);
    expect(box('fixture-term-4')).toHaveProperty('checked', false);
    expect(screen.getByRole('combobox', { name: msg('control.create.ttl') })).toHaveProperty('value', '14400');
    expect(number(msg('control.create.maxChildren'))).toHaveProperty('value', '3');
    expect(number(msg('control.create.maxLive'))).toHaveProperty('value', '3');
    expect(number(msg('control.grants.prompts'))).toHaveProperty('value', '50');
    expect(number(msg('control.create.rate'))).toHaveProperty('value', '6');
    expect(screen.queryByRole('checkbox', { name: msg('control.create.unprompted') })).toBeNull();
  });

  it('TC-UI-74b offers the unprompted box only where new sessions start without prompts, unticked', () => {
    render(<CreateGrantDialog {...props({ launchUnprompted: true })} />);
    expect(box(msg('control.create.unprompted'))).toHaveProperty('checked', false);
  });

  it('TC-UI-74b waits for a name of the allowed form, an action and budgets inside the hard caps', async () => {
    const user = userEvent.setup();
    render(<CreateGrantDialog {...props()} />);
    expect(createButton()).toBeDisabled();
    await user.type(nameField(), ' nightly');
    expect(createButton()).toBeDisabled();
    await user.clear(nameField());
    await user.type(nameField(), 'nightly');
    expect(createButton()).toBeEnabled();
    await user.click(box(msg('control.verb.observe')));
    expect(createButton()).toBeDisabled();
    await user.click(box(msg('control.verb.observe')));
    const caps: [string, number][] = [
      [msg('control.create.maxChildren'), CONTROL_LIMITS.maxChildren.cap],
      [msg('control.create.maxLive'), CONTROL_LIMITS.maxLive.cap],
      [msg('control.grants.prompts'), CONTROL_LIMITS.maxPrompts.cap],
      [msg('control.create.rate'), CONTROL_LIMITS.promptsPerMinute.cap],
    ];
    for (const [name, cap] of caps) {
      expect(number(name)).toHaveAttribute('max', String(cap));
      const before = (number(name) as HTMLInputElement).value;
      await user.clear(number(name));
      expect(createButton()).toBeDisabled();
      await user.type(number(name), String(cap + 1));
      expect(createButton()).toBeDisabled();
      await user.clear(number(name));
      await user.type(number(name), before);
      expect(createButton()).toBeEnabled();
    }
    // a day is the longest life
    const options = within(screen.getByRole('combobox')).getAllByRole('option');
    expect(options.map((option) => Number((option as HTMLOptionElement).value))).toEqual([
      900, 3600, 14_400, 28_800, 86_400,
    ]);
  });

  it('TC-UI-74b creates the grant, shows the secret once and keeps it in no cache', async () => {
    vi.stubGlobal('isSecureContext', true);
    const user = userEvent.setup();
    const fake = api();
    const onClose = vi.fn();
    const { queryClient } = render(<Opened onClose={onClose} />, { api: fake, instance: USER });
    await screen.findByRole('checkbox', { name: 'fixture-app-1' });
    // a folder whose path the monitor could not tell cannot be granted
    expect(screen.queryByRole('checkbox', { name: 'fixture-app-2' })).toBeNull();
    // nor one that is no longer on the disk
    expect(screen.queryByRole('checkbox', { name: 'fixture-app-3' })).toBeNull();
    await user.type(nameField(), 'nightly');
    await user.click(box(msg('control.verb.prompt')));
    await user.click(box('fixture-app-1'));
    await user.click(await screen.findByRole('checkbox', { name: 'fixture-term-4' }));
    await user.selectOptions(screen.getByRole('combobox'), '3600');
    await user.clear(number(msg('control.grants.prompts')));
    await user.type(number(msg('control.grants.prompts')), '10');
    await user.click(createButton());

    expect(await screen.findByText(FIXTURE_BEARER)).toBeTruthy();
    expect(fake.callsTo('controlCreateGrant').map((call) => call.body)).toEqual([
      {
        label: 'nightly',
        verbs: ['observe', 'prompt'],
        folders: ['fixture-app-1'],
        named: ['fixture-term-4'],
        ttlSeconds: 3600,
        budgets: { maxChildren: 3, maxLive: 3, maxPrompts: 10, promptsPerMinute: 6 },
        allowUnpromptedChildren: false,
      },
    ]);
    expect(screen.getByText(msg('control.create.once'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: msg('control.create.confirm') })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    await user.click(screen.getByRole('button', { name: msg('control.create.copy') }));
    expect(await navigator.clipboard.readText()).toBe(FIXTURE_BEARER);
    expect(cacheText(queryClient)).not.toContain('cawg_');

    await user.click(screen.getByRole('button', { name: msg('common.close') }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain('cawg_');
    expect(cacheText(queryClient)).not.toContain('cawg_');
    expect(fake.violations).toEqual([]);
  });

  it('TC-UI-74b says a refusal in the words of the catalogue and keeps the form', async () => {
    const user = userEvent.setup();
    const fake = api({ controlCreateGrant: () => errorResponse('control_disabled') });
    render(<Opened onClose={vi.fn()} />, { api: fake, instance: USER });
    await user.type(nameField(), 'nightly');
    await user.click(createButton());
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(msg('control.error.control_disabled'));
    });
    expect(nameField()).toHaveProperty('value', 'nightly');
    expect(createButton()).toBeEnabled();
  });

  it('TC-UI-74b sends no folder and no session that went away while the dialog was open', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn(() => Promise.resolve({ bearer: FIXTURE_BEARER }));
    const before = props({ onCreate });
    const { rerender } = render(<CreateGrantDialog {...before} />);
    await user.type(nameField(), 'nightly');
    await user.click(box('fixture-app-1'));
    await user.click(box('fixture-term-4'));
    rerender(<CreateGrantDialog {...before} folders={[]} sessions={[]} />);
    expect(screen.queryByRole('checkbox', { name: 'fixture-term-4' })).toBeNull();
    await user.click(createButton());
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ folders: [], named: [] }));
  });

  it('TC-UI-74b counts against the cap only the sessions that are still there', async () => {
    const user = userEvent.setup();
    const names = Array.from({ length: CONTROL_LIMITS.grantNamedMax + 1 }, (_, i) => `fixture-term-${String(i + 1)}`);
    const before = props({ sessions: names });
    const { rerender } = render(<CreateGrantDialog {...before} />);
    await user.type(nameField(), 'nightly');
    for (const name of names) await user.click(box(name));
    expect(createButton()).toBeDisabled();
    rerender(<CreateGrantDialog {...before} sessions={names.slice(1)} />);
    expect(createButton()).toBeEnabled();
  });

  it.each(['en', 'vi'] as const)(
    'TC-UI-74b says that a chosen folder or session is gone and reads the sessions again (%s)',
    async (locale) => {
      const user = userEvent.setup();
      let live = [makeTerminalSession(4)];
      const fake = api({
        terminalState: () => makeTerminalState(live),
        controlCreateGrant: () => {
          live = [];
          return errorResponse('grant_not_found');
        },
      });
      render(<Opened onClose={vi.fn()} />, { api: fake, instance: USER, locale });
      await user.type(screen.getByRole('textbox'), 'nightly');
      await user.click(await screen.findByRole('checkbox', { name: 'fixture-term-4' }));
      await user.click(screen.getByRole('button', { name: msg('control.create.confirm', undefined, locale) }));
      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toBe(msg('control.create.gone', undefined, locale));
      });
      await waitFor(() => {
        expect(screen.queryByRole('checkbox', { name: 'fixture-term-4' })).toBeNull();
      });
    },
  );

  it('TC-UI-72 draws a hostile folder name as text', () => {
    const folders = [{ key: 'fixture-app-1', name: HOSTILE, path: HOSTILE, canStart: true }];
    const { container } = render(<CreateGrantDialog {...props({ folders })} />);
    expect(screen.getByText(HOSTILE)).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
  });

  it.each(['en', 'vi'] as const)('TC-UI-74b has no axe violation, form and secret (%s)', async (locale) => {
    const user = userEvent.setup();
    const { container } = render(<CreateGrantDialog {...props({ launchUnprompted: true })} />, { locale });
    const audit = async () =>
      (await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations;
    expect(await audit()).toEqual([]);
    await user.type(screen.getByRole('textbox'), 'nightly');
    await user.click(screen.getByRole('button', { name: msg('control.create.confirm', undefined, locale) }));
    await screen.findByText(FIXTURE_BEARER);
    expect(await audit()).toEqual([]);
  });
});
