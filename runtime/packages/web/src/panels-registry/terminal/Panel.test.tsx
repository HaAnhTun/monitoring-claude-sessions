// LH-11 (ADR 0124): the terminal panel. It shows the selected session or an unbound slot, two instances keep their ids apart,
// and the size floor keeps a sliver of a box from ever reaching the process.
import {
  BOOTSTRAP_PANEL_FACTS,
  catalogueFromDefinitions,
  createStaticCatalogue,
  parsePanelDefinition,
  TERMINAL_MIN_WIDTH_PX,
  type JsonValue,
} from '@mcs/shared/layout';
import { act, screen, waitFor, within } from '@testing-library/react';
import { useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PanelHostContext, type PanelHostParts } from '../../layout-host/host-context.ts';
import { TERMINAL_FLOOR_PX } from '../../layout-host/constants.ts';
import { giveHostSize, handshake } from '../../test/fake-terminal.ts';
import { makeTerminalSession } from '../../test/fixtures/index.ts';
import { msg } from '../../test/msg.ts';
import { createTestHost } from '../../test/panel-host.tsx';
import { renderWithIntl } from '../../test/render.tsx';
import { scopedMsg } from '../../test/scoped-msg.ts';
import { workspaceRig, type WorkspaceRig } from '../../test/workspace-rig.tsx';
import { definition, web } from './definition.ts';
import { messages } from './i18n.ts';
import Panel, { type TerminalConfig } from './Panel.tsx';

const ONE = makeTerminalSession(1);
const SELECTED: TerminalConfig = { bind: 'selected' };

interface Instance {
  id: string;
  config?: TerminalConfig;
  host?: Partial<PanelHostParts>;
}

function Address() {
  const { pathname, search } = useLocation();
  return <output aria-label="address">{`${pathname}${search}`}</output>;
}

function renderPanels(instances: Instance[], options: { locale?: 'en' | 'vi'; route?: string } = {}) {
  const rig = workspaceRig();
  const hosts = instances.map((one) => ({ ...one, ...createTestHost({ instanceId: one.id, ...one.host }) }));
  const rendered = renderWithIntl(
    <rig.Session>
      {hosts.map((one) => (
        <section key={one.id} aria-label={one.id}>
          <PanelHostContext value={one.host}>
            <Panel instanceId={one.id} config={one.config ?? SELECTED} host={one.host} />
          </PanelHostContext>
        </section>
      ))}
      <Address />
    </rig.Session>,
    {
      api: rig.api,
      prefsStore: rig.prefsStore,
      route: options.route ?? `/?session=${ONE.name}`,
      wrap: rig.wrap,
      ...(options.locale === undefined ? {} : { locale: options.locale }),
    },
  );
  const gates = () => [...rendered.container.querySelectorAll<HTMLElement>('.workspace-gate')];
  /** Gives every size gate a box and lets the observers hear of it. */
  const resize = (width: number, height: number) => {
    act(() => {
      for (const gate of gates()) giveHostSize(gate, width, height);
      rig.observer.trigger();
    });
  };
  return { rig, hosts, rendered, resize };
}

const part = (id: string) => within(screen.getByRole('region', { name: id }));

async function live(rig: WorkspaceRig): Promise<void> {
  await waitFor(() => {
    expect(rig.fake.sockets.instances.length).toBeGreaterThan(0);
  });
  act(() => {
    handshake(rig.fake.sockets.last(), { cols: 120, rows: 30 });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('LH-11 the terminal panel', () => {
  it('shows the selected session with the id and the heading level of its host', async () => {
    const { rig, hosts, rendered, resize } = renderPanels([
      { id: 'one', host: { domId: 'terminal', headingLevel: 1 } },
    ]);
    resize(900, 500);
    await live(rig);
    expect(await screen.findByRole('heading', { level: 1, name: ONE.name })).toBeInTheDocument();
    expect(await screen.findByRole('group', { name: msg('terminal.region', { name: ONE.name }) })).toBeInTheDocument();
    expect(rendered.container.querySelector('.terminal-view')).toHaveAttribute('id', 'terminal');
    // the first terminal is the one of the `t` key and of the host's focus
    expect(rig.session().primaryTerminalRef.current).not.toBeNull();
    expect(hosts[0]?.record.handles.size).toBe(1);
    expect(screen.getByRole('status', { name: 'address' })).toHaveTextContent(`/?session=${ONE.name}`);
    expect(rig.api.violations).toEqual([]);
  });

  it('keeps the ids and the headings of two instances apart', async () => {
    const { rig, rendered, resize } = renderPanels([
      { id: 'one', host: { domId: 'terminal', headingLevel: 1 } },
      { id: 'two' },
    ]);
    resize(900, 500);
    await waitFor(() => {
      expect(rendered.container.querySelectorAll('.terminal-view')).toHaveLength(2);
    });
    const ids = [...rendered.container.querySelectorAll('.terminal-view')].map((view) => view.id);
    expect(ids).toEqual(['terminal', 'lhost-two']);
    expect(part('one').getByRole('heading', { level: 1, name: ONE.name })).toBeInTheDocument();
    expect(part('two').getByRole('heading', { level: 2, name: ONE.name })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(rig.api.violations).toEqual([]);
  });

  it('says that a slot holds no session and opens no socket', () => {
    const { rig } = renderPanels([{ id: 'one', config: { bind: 'slot', slot: 'a' } }]);
    expect(
      screen.getByRole('heading', { level: 2, name: scopedMsg(messages, 'unboundTitle', { slot: 'a' }) }),
    ).toBeInTheDocument();
    expect(screen.getByText(scopedMsg(messages, 'unboundBody'))).toBeInTheDocument();
    expect(rig.fake.sockets.instances).toHaveLength(0);
  });

  it('speaks Vietnamese', () => {
    const { resize } = renderPanels([{ id: 'one', config: { bind: 'slot', slot: 'b' } }, { id: 'two' }], {
      locale: 'vi',
    });
    resize(10, 10);
    expect(part('one').getByRole('heading')).toHaveTextContent(
      scopedMsg(messages, 'unboundTitle', { slot: 'b' }, 'vi'),
    );
    expect(part('two').getByRole('heading')).toHaveTextContent(scopedMsg(messages, 'smallTitle', undefined, 'vi'));
  });

  it('mounts the pane only from a box of 160 by 64 px, and takes it away again below', async () => {
    expect(TERMINAL_FLOOR_PX).toEqual({ width: 160, height: 64 });
    const { rig, resize } = renderPanels([{ id: 'one', host: { headingLevel: 1 } }]);
    const notice = () => screen.queryByRole('heading', { level: 1, name: scopedMsg(messages, 'smallTitle') });
    const view = () => screen.queryByRole('group', { name: msg('terminal.region', { name: ONE.name }) });
    for (const [width, height] of [
      [159, 500],
      [900, 63],
      [0, 0],
    ] as const) {
      resize(width, height);
      // the state of the page is loaded, and still nothing of the terminal is there
      await waitFor(() => {
        expect(notice()).toBeInTheDocument();
      });
      expect(view()).toBeNull();
      expect(screen.queryByRole('heading', { name: ONE.name })).toBeNull();
      expect(rig.fake.sockets.instances).toHaveLength(0);
    }
    resize(160, 64);
    await live(rig);
    expect(await screen.findByRole('heading', { level: 1, name: ONE.name })).toBeInTheDocument();
    expect(notice()).toBeNull();
    const socket = rig.fake.sockets.last();
    resize(100, 64);
    expect(view()).toBeNull();
    expect(notice()).toBeInTheDocument();
    expect(socket.closed).toBe(true);
  });

  it('opens no terminal while it is inert', async () => {
    const { rig, rendered, resize } = renderPanels([{ id: 'one', host: { inert: true } }]);
    resize(900, 500);
    expect(await screen.findByRole('heading', { level: 2, name: ONE.name })).toBeInTheDocument();
    expect(rendered.container.querySelector('.workspace-pane')).toHaveAttribute('inert');
    expect(rendered.container.querySelector('.terminal-view')).toBeNull();
    expect(rig.fake.sockets.instances).toHaveLength(0);
  });

  it('agrees with the facts the engine used before the catalogue, on every config', () => {
    const parsed = parsePanelDefinition(definition);
    if (!parsed.ok) throw new Error('the definition is not valid');
    const facts = catalogueFromDefinitions([parsed.definition]).get('caw.terminal');
    const before = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS).get('caw.terminal');
    const configs: Record<string, JsonValue>[] = [
      {},
      { bind: 'selected' },
      { bind: 'slot', slot: 'a' },
      { bind: 'other' },
      { bind: 'slot' },
      { bind: 'slot', slot: 'Not A Slot' },
      { bind: 'selected', slot: 'a' },
      { command: 'x' },
    ];
    for (const config of configs) {
      const at = (entry: typeof facts) => (entry?.checkConfig?.(config) ?? []).map((f) => [f.code, f.path]);
      expect(at(facts), JSON.stringify(config)).toEqual(at(before));
      expect(facts?.bindingOf(config), JSON.stringify(config)).toEqual(before?.bindingOf(config));
    }
    expect(facts).toMatchObject({
      single: false,
      sessionClass: true,
      sessionEntry: false,
      minWidthPx: TERMINAL_MIN_WIDTH_PX,
    });
    expect(facts?.defaultConfig()).toEqual(before?.defaultConfig());
    // a preview of a proposed layout never loads the module
    expect(web).toEqual({ chrome: 'bare', preview: 'inert' });
  });
});
