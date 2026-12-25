// The slot of the terminal panel (ADR 0122, 0124): a run-time binding picked by the person. The document names a slot and never
// a session, the picker offers the live sessions no slot holds, and nothing here starts or stops a process.
import type { InstanceInfo } from '@mcs/shared';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PanelHostContext, type PanelHostParts } from '../../layout-host/host-context.ts';
import { messages as hostMessages } from '../../layout-host/i18n.ts';
import { giveHostSize, handshake } from '../../test/fake-terminal.ts';
import { errorResponse, etagged, type FakeHandlers } from '../../test/fake-api.ts';
import {
  layoutHash,
  makeInstance,
  makeLayoutSnapshot,
  makeTerminalSession,
  makeTerminalState,
} from '../../test/fixtures/index.ts';
import { msg } from '../../test/msg.ts';
import { createTestHost } from '../../test/panel-host.tsx';
import { renderWithIntl } from '../../test/render.tsx';
import { scopedMsg } from '../../test/scoped-msg.ts';
import { workspaceRig } from '../../test/workspace-rig.tsx';
import { messages } from './i18n.ts';
import Panel from './Panel.tsx';

const ONE = makeTerminalSession(1);
const TWO = makeTerminalSession(2);
const USER: InstanceInfo = makeInstance({ kind: 'user' });
const AT = '2026-01-01T00:00:00.000Z';

interface Options {
  bound?: Record<string, string>;
  enabled?: boolean;
  host?: Partial<PanelHostParts>;
  handlers?: FakeHandlers;
}

function renderSlot(options: Options = {}) {
  const server = { bound: { ...options.bound }, revision: 1, sessions: [ONE, TWO] };
  const table = () =>
    Object.fromEntries(Object.entries(server.bound).map(([slot, session]) => [slot, { session, boundAt: AT }]));
  const snapshot = () =>
    makeLayoutSnapshot({
      enabled: options.enabled ?? true,
      revision: server.revision,
      hash: layoutHash(1),
      slots: Object.fromEntries(Object.keys(server.bound).map((slot) => [slot, { bound: true as const }])),
    });
  const rig = workspaceRig({
    handlers: {
      instance: () => USER,
      terminalState: () => makeTerminalState(server.sessions),
      layoutGet: () => etagged(snapshot(), `W/"${String(server.revision)}-fixture"`),
      layoutSlots: () => ({ slots: table() }),
      layoutSlotBind: (_query, request) => {
        server.bound[request.params['slot'] ?? ''] = (request.body as { session: string }).session;
        server.revision += 1;
        return { slots: table(), movedFrom: null };
      },
      layoutSlotClear: (_query, request) => {
        const cleared = request.params['slot'];
        server.bound = Object.fromEntries(Object.entries(server.bound).filter(([slot]) => slot !== cleared));
        server.revision += 1;
        return { slots: table() };
      },
      ...options.handlers,
    },
  });
  const { host } = createTestHost({ instanceId: 'one', ...options.host });
  const rendered = renderWithIntl(
    <rig.Session>
      <PanelHostContext value={host}>
        <Panel instanceId="one" config={{ bind: 'slot', slot: 'a' }} host={host} />
      </PanelHostContext>
    </rig.Session>,
    { api: rig.api, prefsStore: rig.prefsStore, wrap: rig.wrap, instance: USER },
  );
  const resize = () => {
    act(() => {
      for (const gate of rendered.container.querySelectorAll<HTMLElement>('.workspace-gate')) {
        giveHostSize(gate, 900, 500);
      }
      rig.observer.trigger();
    });
  };
  const writes = () =>
    rig.api.calls.filter((call) => call.method !== 'GET').map((call) => [call.id, call.params, call.body]);
  return { rig, rendered, server, resize, writes };
}

const emptyTitle = () => screen.findByRole('heading', { name: scopedMsg(messages, 'unboundTitle', { slot: 'a' }) });
const picker = () => screen.findByRole('button', { name: scopedMsg(hostMessages, 'slot.pick') });
const sessionHeading = (name: string) => screen.findByRole('heading', { level: 2, name });
const clearButton = () => screen.findByRole('button', { name: scopedMsg(hostMessages, 'slot.clear') });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the slot of the terminal panel', () => {
  it('offers the live sessions that no slot holds, binds the picked one and shows its terminal', async () => {
    const { rig, resize, writes } = renderSlot({ bound: { b: TWO.name } });
    await emptyTitle();
    resize();
    const user = userEvent.setup();
    await user.click(await picker());
    const items = screen.getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([ONE.name]);
    await user.click(screen.getByRole('menuitem', { name: ONE.name }));
    await waitFor(() => {
      expect(rig.api.callsTo('layoutSlotBind')).toHaveLength(1);
    });
    resize();
    await waitFor(() => {
      expect(rig.fake.sockets.instances).toHaveLength(1);
    });
    act(() => {
      handshake(rig.fake.sockets.last(), { cols: 120, rows: 30 });
    });
    expect(await sessionHeading(ONE.name)).toBeInTheDocument();
    expect(await screen.findByRole('group', { name: msg('terminal.region', { name: ONE.name }) })).toBeInTheDocument();
    expect(writes()).toEqual([['layoutSlotBind', { slot: 'a' }, { session: ONE.name }]]);
    expect(rig.api.violations).toEqual([]);
  });

  it('clears the slot and keeps the session running', async () => {
    const { rig, resize, writes } = renderSlot({ bound: { a: ONE.name } });
    resize();
    await waitFor(() => {
      resize();
      expect(rig.fake.sockets.instances).toHaveLength(1);
    });
    await userEvent.setup().click(await clearButton());
    expect(await emptyTitle()).toBeInTheDocument();
    await waitFor(() => {
      expect(rig.fake.sockets.last().closed).toBe(true);
    });
    expect(writes()).toEqual([['layoutSlotClear', { slot: 'a' }, {}]]);
    expect(rig.api.violations).toEqual([]);
  });

  it('says that binding needs the layout feature while it is off, and asks for no slot', async () => {
    const { rig } = renderSlot({ enabled: false, bound: { a: ONE.name } });
    expect(await screen.findByText(scopedMsg(hostMessages, 'slot.needsLayout'))).toBeInTheDocument();
    expect(await emptyTitle()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: scopedMsg(hostMessages, 'slot.pick') })).toBeNull();
    expect(rig.api.callsTo('layoutSlots')).toHaveLength(0);
    expect(rig.fake.sockets.instances).toHaveLength(0);
  });

  it('says so when no session is free', async () => {
    const { server } = renderSlot({ bound: { b: ONE.name, c: TWO.name } });
    expect(await screen.findByText(scopedMsg(hostMessages, 'slot.none'))).toBeInTheDocument();
    expect(server.bound).not.toHaveProperty('a');
  });

  it('says that the slot was not changed when the bind is refused', async () => {
    renderSlot({ handlers: { layoutSlotBind: () => errorResponse('terminal_not_found') } });
    const user = userEvent.setup();
    await user.click(await picker());
    await user.click(screen.getByRole('menuitem', { name: ONE.name }));
    expect(await screen.findByRole('alert')).toHaveTextContent(scopedMsg(hostMessages, 'slot.failed'));
    expect(await emptyTitle()).toBeInTheDocument();
  });

  it('writes nothing and opens no terminal while it is inert', async () => {
    const { rig, rendered, resize, writes } = renderSlot({ bound: { a: ONE.name }, host: { inert: true } });
    await waitFor(() => {
      resize();
      expect(screen.getByRole('heading', { name: ONE.name })).toBeInTheDocument();
    });
    expect(rendered.container.querySelector('.workspace-pane')).toHaveAttribute('inert');
    expect(screen.queryByRole('button', { name: scopedMsg(hostMessages, 'slot.clear') })).toBeNull();
    expect(rig.fake.sockets.instances).toHaveLength(0);
    expect(writes()).toEqual([]);
  });
});
