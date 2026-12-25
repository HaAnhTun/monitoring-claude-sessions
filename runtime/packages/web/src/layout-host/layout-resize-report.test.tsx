// LH-25 and LH-26 in the host (ADR 0122, 0127): a resize of the person is written for the layout of the server only and keeps
// every panel mounted, a refused write is said quietly, and the render report says what the page drew: states, ids and the
// live sockets of each terminal, never a name or a title.
import {
  applyOps,
  BOOTSTRAP_PANEL_FACTS,
  createStaticCatalogue,
  DEFAULT_LAYOUT,
  type LayoutDocument,
  type LayoutGetResponse,
  type LayoutOp,
  type LayoutOpsBody,
  type RenderReport,
} from '@mcs/shared/layout';
import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { qk } from '../data/query-keys.ts';
import { useWorkspaceSessionContext } from '../pages/workspace/WorkspaceSessionContext.tsx';
import { errorResponse, etagged, type FakeHandlers } from '../test/fake-api.ts';
import { handshake, stubTerminalGates } from '../test/fake-terminal.ts';
import { makeInstance, makeTerminalSession } from '../test/fixtures/index.ts';
import { layoutHash, makeLayoutList, makeLayoutSnapshot, makeMutationResponse } from '../test/fixtures/layout.ts';
import { renderWithIntl } from '../test/render.tsx';
import { scopedMsg } from '../test/scoped-msg.ts';
import { workspaceRig, type WorkspaceRig } from '../test/workspace-rig.tsx';
import { LIST_COMPACT_QUERY, RESIZE_DEBOUNCE_MS } from './constants.ts';
import { createCrashLedger } from './crash-ledger.ts';
import { messages } from './i18n.ts';
import type * as LayoutRendererModule from './LayoutRenderer.tsx';
import { LayoutHost } from './LayoutHost.tsx';
import { createPanelStateStore } from './panel-state.ts';
import type { ChildSize } from './resize-ops.ts';

type RendererProps = Parameters<typeof LayoutRendererModule.LayoutRenderer>[0];

/** What the renderer was last given, and whether it throws for a tree. */
const renderer = vi.hoisted((): { props: unknown; crash: (tree: unknown) => boolean } => ({
  props: undefined,
  crash: () => false,
}));

vi.mock('./LayoutRenderer.tsx', async (original) => {
  const real = await original<typeof LayoutRendererModule>();
  return {
    LayoutRenderer: (props: RendererProps) => {
      renderer.props = props;
      if (renderer.crash(props.tree)) throw new Error('FIXTURE renderer failure');
      return <real.LayoutRenderer {...props} />;
    },
  };
});

vi.mock('../panels-registry/monitor/Panel.tsx', () => ({
  default: () => {
    throw new Error('FIXTURE monitor failure');
  },
}));

const CATALOGUE = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS);
const DRAG = { isUserInteraction: true };
const SESSION = 'fixture-term-1';

function edit(doc: LayoutDocument, ...ops: LayoutOp[]): LayoutDocument {
  const result = applyOps(doc, ops, CATALOGUE);
  if (!result.ok) throw new Error(`the test ops were refused: ${result.findings.map((f) => f.code).join()}`);
  return result.doc;
}

interface World {
  snapshot: LayoutGetResponse;
}

const snapshotOf = (revision: number, document: LayoutDocument): LayoutGetResponse =>
  makeLayoutSnapshot({ revision, seq: revision, hash: layoutHash(revision), source: 'user', document });

interface Options {
  snapshot?: LayoutGetResponse;
  handlers?: (world: World) => FakeHandlers;
  /** The media queries that match. */
  media?: readonly string[];
}

function renderHost(options: Options = {}) {
  const world: World = { snapshot: options.snapshot ?? snapshotOf(1, DEFAULT_LAYOUT) };
  const rig = workspaceRig({
    handlers: {
      instance: () => makeInstance({ kind: 'user' }),
      layoutGet: () => etagged(world.snapshot, `W/"${String(world.snapshot.revision)}-fixture"`),
      layoutList: () => makeLayoutList(),
      layoutReportPost: () => ({ accepted: true, rolledBack: false }),
      layoutOps: (_query, request) => {
        const { ops } = request.body as LayoutOpsBody;
        world.snapshot = snapshotOf(world.snapshot.revision + 1, edit(world.snapshot.document, ...ops));
        return makeMutationResponse(world.snapshot);
      },
      ...options.handlers?.(world),
    },
  });
  // the rig brings a matchMedia of its own, so this one has to follow it
  const media = options.media;
  if (media !== undefined) {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        media: query,
        matches: media.includes(query),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      })),
    );
  }
  const ledger = createCrashLedger();
  const state = createPanelStateStore();
  function Host() {
    const session = useWorkspaceSessionContext();
    return <LayoutHost context={{ session: session.selected, folder: session.folder }} ledger={ledger} state={state} />;
  }
  const view = renderWithIntl(
    <rig.Session>
      <Host />
    </rig.Session>,
    {
      api: rig.api,
      instance: makeInstance({ kind: 'user' }),
      prefsStore: rig.prefsStore,
      route: `/?session=${SESSION}`,
      wrap: rig.wrap,
    },
  );
  const poll = () =>
    act(() => view.queryClient.refetchQueries({ queryKey: qk.layout(view.instance.instanceId), exact: true }));
  return { rig, world, view, poll };
}

const openSockets = (rig: WorkspaceRig) => rig.fake.sockets.instances.filter((socket) => !socket.closed);

async function live(rig: WorkspaceRig): Promise<void> {
  await waitFor(() => {
    expect(openSockets(rig)).toHaveLength(1);
  });
  act(() => {
    handshake(rig.fake.sockets.last(), { cols: 120, rows: 30 });
  });
}

const reports = (rig: WorkspaceRig) => rig.api.callsTo('layoutReportPost').map((call) => call.body as RenderReport);
const lastPanels = (rig: WorkspaceRig) => reports(rig).at(-1)?.panels;
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** The sizes of a split of the default layout: the list in pixels, the terminal by weight. */
const sizes = (listPx: number): ChildSize[] => [
  { asPercentage: listPx / 10, inPixels: listPx },
  { asPercentage: 100 - listPx / 10, inPixels: 1000 - listPx },
];

/** A gesture of the person on the split at `path`, as the renderer tells it. */
function drag(path: string, measured: ChildSize[]): void {
  const { onResize } = renderer.props as RendererProps;
  if (onResize === undefined) throw new Error('the layout cannot be resized');
  act(() => {
    onResize(path, measured, DRAG);
  });
}

const LOADED = { timeout: 3000 };

beforeEach(() => {
  renderer.props = undefined;
  renderer.crash = () => false;
  stubTerminalGates();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('LH-25 a resize in the host', () => {
  it('writes one op with the hash of the served layout and keeps the terminal mounted on its one socket', async () => {
    const { rig } = renderHost();
    await live(rig);
    const socket = rig.fake.sockets.last();
    drag('root', sizes(400));
    await advance(RESIZE_DEBOUNCE_MS);
    await waitFor(() => {
      expect(rig.api.callsTo('layoutOps')).toHaveLength(1);
    });
    expect(rig.api.callsTo('layoutOps')[0]?.body).toEqual({
      baseHash: layoutHash(1),
      ops: [{ op: 'resize', panel: 'projects', size: { px: 400 } }],
    });
    await advance(100);
    expect(socket.closed).toBe(false);
    expect(rig.fake.sockets.instances).toHaveLength(1);
    expect(rig.api.violations).toEqual([]);
  });

  it('follows the sizes another browser wrote without mounting a panel anew', async () => {
    const { rig, world, poll } = renderHost();
    await live(rig);
    const socket = rig.fake.sockets.last();
    world.snapshot = snapshotOf(2, edit(DEFAULT_LAYOUT, { op: 'resize', panel: 'projects', size: { px: 400 } }));
    await poll();
    await advance(100);
    expect(socket.closed).toBe(false);
    expect(rig.fake.sockets.instances).toHaveLength(1);
  });

  it('keeps the width of the narrow column out of the document in a compact window', async () => {
    const { rig } = renderHost({ media: [LIST_COMPACT_QUERY] });
    await live(rig);
    drag('root', sizes(280));
    await advance(RESIZE_DEBOUNCE_MS + 100);
    expect(rig.api.callsTo('layoutOps')).toEqual([]);
  });

  it('cannot be written while the page draws its built-in layout', async () => {
    const { rig } = renderHost({ snapshot: makeLayoutSnapshot({ enabled: false }) });
    await live(rig);
    expect((renderer.props as RendererProps).onResize).toBeUndefined();
  });

  it('says quietly that a size was not saved after the layout changed elsewhere', async () => {
    const { rig } = renderHost({ handlers: () => ({ layoutOps: () => errorResponse('layout_stale') }) });
    await live(rig);
    drag('root', sizes(400));
    await advance(RESIZE_DEBOUNCE_MS);
    const note = scopedMsg(messages, 'resize.stale');
    expect(await screen.findByText(note, { selector: '.lhost-note' }, LOADED)).toBeInTheDocument();
    await waitFor(() => {
      expect(document.getElementById('live-region')).toHaveTextContent(note);
    });
  });
});

describe('LH-26 the render report of the host', () => {
  it('says what is mounted, with the sockets of the terminal and with no name and no title', async () => {
    const { rig } = renderHost();
    await live(rig);
    await advance(2000);
    expect(reports(rig)[0]).toMatchObject({ layoutHash: layoutHash(1), ok: true, visibility: 'visible' });
    await waitFor(() => {
      expect(lastPanels(rig)).toEqual([
        { id: 'projects', use: 'caw.projects', status: 'mounted' },
        { id: 'terminal', use: 'caw.terminal', status: 'mounted', attached: 1 },
      ]);
    }, LOADED);
    const sent = JSON.stringify(reports(rig));
    expect(sent).not.toContain('fixture-term');
    expect(sent).not.toContain('Projects and terminal');
    expect(rig.api.violations).toEqual([]);
  });

  it('announces a changed layout at once, before the next report of what is mounted', async () => {
    const { rig, world, poll } = renderHost();
    await live(rig);
    await advance(2000);
    const before = reports(rig).length;
    world.snapshot = snapshotOf(
      2,
      edit(DEFAULT_LAYOUT, { op: 'add', use: 'caw.health', id: 'health', side: 'bottom' }),
    );
    await poll();
    // every panel is mounted anew: the announcement says nothing of what the old instances showed
    await waitFor(() => {
      expect(reports(rig)[before]?.panels).toEqual([
        { id: 'projects', use: 'caw.projects', status: 'loading' },
        { id: 'terminal', use: 'caw.terminal', status: 'loading', attached: 0 },
        { id: 'health', use: 'caw.health', status: 'loading' },
      ]);
    });
    await advance(2000);
    await waitFor(() => {
      expect(lastPanels(rig)?.find((panel) => panel.id === 'health')?.status).toBe('mounted');
    }, LOADED);
  });

  it('counts the socket that is open now: none after the connection dropped', async () => {
    const { rig } = renderHost();
    await live(rig);
    await advance(2000);
    act(() => {
      rig.fake.sockets.last().closeFromServer(1011);
    });
    // the next socket stays closed: nothing answers its handshake
    await advance(1500);
    expect(lastPanels(rig)?.[1]).toEqual({ id: 'terminal', use: 'caw.terminal', status: 'mounted', attached: 0 });
  });

  it('says loading for the session switched to until its own socket is open', async () => {
    const { rig } = renderHost();
    await live(rig);
    await advance(2000);
    act(() => {
      rig.session().restore.onSelect(makeTerminalSession(2), { focus: false });
    });
    // nothing answers the handshake of the new socket
    await advance(1500);
    expect(rig.fake.sockets.instances).toHaveLength(2);
    expect(lastPanels(rig)?.[1]).toEqual({ id: 'terminal', use: 'caw.terminal', status: 'loading', attached: 0 });
    await live(rig);
    await advance(2000);
    expect(lastPanels(rig)?.[1]).toEqual({ id: 'terminal', use: 'caw.terminal', status: 'mounted', attached: 1 });
  });

  it('says loading again for a session that is shown anew after the pane showed none', async () => {
    const { rig } = renderHost();
    await live(rig);
    await advance(2000);
    act(() => {
      rig.session().restore.onSelect(makeTerminalSession(9), { focus: false });
    });
    await advance(1500);
    expect(lastPanels(rig)?.[1]).toEqual({ id: 'terminal', use: 'caw.terminal', status: 'suspended', attached: 0 });
    act(() => {
      rig.session().restore.onSelect(makeTerminalSession(1), { focus: false });
    });
    await advance(1500);
    expect(lastPanels(rig)?.[1]).toEqual({ id: 'terminal', use: 'caw.terminal', status: 'loading', attached: 0 });
  });

  it('says loading for a pane that comes back over the size floor until its new socket is open', async () => {
    const { rig } = renderHost();
    await live(rig);
    await advance(2000);
    stubTerminalGates(100, 40);
    act(() => {
      rig.observer.trigger();
    });
    await advance(1500);
    expect(lastPanels(rig)?.[1]).toEqual({ id: 'terminal', use: 'caw.terminal', status: 'suspended', attached: 0 });
    stubTerminalGates();
    act(() => {
      rig.observer.trigger();
    });
    await advance(1500);
    expect(rig.fake.sockets.instances).toHaveLength(2);
    expect(lastPanels(rig)?.[1]).toEqual({ id: 'terminal', use: 'caw.terminal', status: 'loading', attached: 0 });
  });

  it('says suspended for a terminal that shows no session, and for a panel behind a tab', async () => {
    const doc = edit(DEFAULT_LAYOUT, { op: 'add', use: 'caw.health', id: 'health', into: 'projects' });
    const slot: LayoutDocument = {
      ...doc,
      panels: { ...doc.panels, terminal: { use: 'caw.terminal', config: { bind: 'slot', slot: 'a' } } },
    };
    const { rig } = renderHost({
      snapshot: snapshotOf(1, slot),
      handlers: () => ({ layoutSlots: () => ({ slots: {} }) }),
    });
    await advance(2000);
    await waitFor(() => {
      const panels = new Map(lastPanels(rig)?.map((panel) => [panel.id, panel]));
      expect(panels.get('terminal')).toEqual({ id: 'terminal', use: 'caw.terminal', status: 'suspended', attached: 0 });
      expect([panels.get('projects')?.status, panels.get('health')?.status].sort()).toEqual(['mounted', 'suspended']);
    }, LOADED);
  });

  it('says suspended for a terminal whose box is under the size floor', async () => {
    stubTerminalGates(100, 40);
    const { rig } = renderHost();
    await advance(2000);
    await waitFor(() => {
      expect(lastPanels(rig)?.[1]).toEqual({ id: 'terminal', use: 'caw.terminal', status: 'suspended', attached: 0 });
    }, LOADED);
    expect(rig.fake.sockets.instances).toHaveLength(0);
  });

  it('says that a panel crashed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const doc = edit(DEFAULT_LAYOUT, { op: 'add', use: 'caw.monitor', id: 'agents', side: 'bottom' });
    const { rig } = renderHost({ snapshot: snapshotOf(1, doc) });
    await advance(2000);
    await waitFor(() => {
      expect(lastPanels(rig)?.find((panel) => panel.id === 'agents')).toEqual({
        id: 'agents',
        use: 'caw.monitor',
        status: 'error',
        error: { code: 'panel_crashed', count: 1 },
      });
    }, LOADED);
  });

  it('sends ok false, after its ok report, when the whole layout could not be drawn', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderer.crash = (tree) => JSON.stringify(tree).includes('health');
    const doc = edit(DEFAULT_LAYOUT, { op: 'add', use: 'caw.health', id: 'health', side: 'bottom' });
    const { rig, world, poll } = renderHost();
    await live(rig);
    await advance(2000);
    const before = reports(rig).length;
    world.snapshot = snapshotOf(2, doc);
    await poll();
    await advance(2000);
    const after = reports(rig).slice(before);
    expect(after.map((report) => [report.layoutHash, report.ok])).toEqual([
      [layoutHash(2), true],
      [layoutHash(2), false],
    ]);
  });

  it('sends nothing while customization is off', async () => {
    const { rig } = renderHost({ snapshot: makeLayoutSnapshot({ enabled: false }) });
    await live(rig);
    await advance(3000);
    expect(reports(rig)).toEqual([]);
  });
});
