// LH-11 (ADR 0124): the project list panel. It shows the list whatever the width of the window (the host decides the narrow
// behaviour), marks the selection of the page and hands every action to the session flows of the page.
import {
  BOOTSTRAP_PANEL_FACTS,
  catalogueFromDefinitions,
  createStaticCatalogue,
  parsePanelDefinition,
} from '@mcs/shared/layout';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PanelHostContext } from '../../layout-host/host-context.ts';
import { makeTerminalSession, makeTerminalState } from '../../test/fixtures/index.ts';
import { msg } from '../../test/msg.ts';
import { createTestHost } from '../../test/panel-host.tsx';
import { renderWithIntl } from '../../test/render.tsx';
import { workspaceRig } from '../../test/workspace-rig.tsx';
import { definition, web } from './definition.ts';
import Panel from './Panel.tsx';

const ONE = makeTerminalSession(1);

function Address() {
  const { pathname, search } = useLocation();
  return <output aria-label="address">{`${pathname}${search}`}</output>;
}

function renderPanel(options: { locale?: 'en' | 'vi'; overlay?: boolean } = {}) {
  const base = makeTerminalState([ONE]);
  const rig = workspaceRig({
    overlay: options.overlay ?? false,
    state: { ...base, capabilities: { ...base.capabilities, folderPicker: false } },
  });
  const { host } = createTestHost();
  renderWithIntl(
    <rig.Session>
      <PanelHostContext value={host}>
        <Panel />
      </PanelHostContext>
      <Address />
    </rig.Session>,
    {
      api: rig.api,
      prefsStore: rig.prefsStore,
      route: `/?session=${ONE.name}`,
      wrap: rig.wrap,
      ...(options.locale === undefined ? {} : { locale: options.locale }),
    },
  );
  return { rig };
}

const list = (locale: 'en' | 'vi' = 'en') =>
  screen.findByRole('navigation', { name: msg('workspace.sidebar.label', undefined, locale) });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('LH-11 the project list panel', () => {
  it('shows the list in a narrow window too, with the selection of the page, and changes no address', async () => {
    const { rig } = renderPanel({ overlay: true });
    const nav = await list();
    const row = await within(nav).findByRole('link', { name: new RegExp(ONE.name) });
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(nav.parentElement).not.toHaveAttribute('hidden');
    expect(nav.parentElement).toHaveAttribute('data-overlay', 'false');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('status', { name: 'address' })).toHaveTextContent(`/?session=${ONE.name}`);
    expect(rig.api.violations).toEqual([]);
  });

  it('hands "Other folder" to the flows of the page', async () => {
    const { rig } = renderPanel();
    await list();
    const button = await screen.findByRole('button', { name: msg('workspace.otherFolder') });
    await waitFor(() => {
      expect(rig.session().pane.state.kind).toBe('terminal');
    });
    await userEvent.setup().click(button);
    await waitFor(() => {
      expect(rig.session().dialogs.folderPath.open).toBe(true);
    });
  });

  it('speaks Vietnamese', async () => {
    renderPanel({ locale: 'vi' });
    expect(await list('vi')).toBeInTheDocument();
  });

  it('agrees with the facts the engine used before the catalogue', () => {
    const parsed = parsePanelDefinition(definition);
    if (!parsed.ok) throw new Error('the definition is not valid');
    const facts = catalogueFromDefinitions([parsed.definition]).get('caw.projects');
    const before = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS).get('caw.projects');
    expect(facts).toMatchObject({ single: true, sessionClass: false, sessionEntry: true, minWidthPx: null });
    expect(facts?.checkConfig?.({})).toEqual([]);
    expect(facts?.checkConfig?.({ cwd: 'x' }).map((f) => [f.code, f.path])).toEqual(
      before?.checkConfig?.({ cwd: 'x' }).map((f) => [f.code, f.path]),
    );
    expect(facts?.defaultConfig()).toEqual(before?.defaultConfig());
    expect(web).toEqual({ chrome: 'bare', preview: 'inert' });
  });
});
