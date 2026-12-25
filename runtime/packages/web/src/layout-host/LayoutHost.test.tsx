// LH-15, LH-16 and LH-18 (ADR 0126): the layout host on the fakes of the Workspace. A shown panel is mounted and a hidden one
// is not, at most two terminals are shown, a move keeps the session and one socket and starts or ends no process, a panel that
// throws leaves the terminal, a layout that fails gives way to the last one that worked, and the New session control stands
// only while no project list is shown.
import {
  applyOps,
  BOOTSTRAP_PANEL_FACTS,
  createStaticCatalogue,
  DEFAULT_LAYOUT,
  type LayoutDocument,
  type LayoutNode,
  type LayoutOp,
} from '@mcs/shared/layout';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AttentionItem } from '../lib/attention-rows.ts';
import { useWorkspaceSessionContext } from '../pages/workspace/WorkspaceSessionContext.tsx';
import { createPrefs } from '../lib/prefs.ts';
import { AttentionContext, EMPTY_ATTENTION } from '../state/attention-context.ts';
import { createPrefsStore } from '../state/prefs-store.ts';
import { MQ_LIST_OVERLAY, MQ_SHEET } from '../state/use-media-query.ts';
import { handshake, stubTerminalGates } from '../test/fake-terminal.ts';
import { iso, makeInstance, makeUnavailableTerminalState, sessionId } from '../test/fixtures/index.ts';
import { makeLayoutSnapshot } from '../test/fixtures/layout.ts';
import { msg } from '../test/msg.ts';
import { renderWithIntl } from '../test/render.tsx';
import { scopedMsg } from '../test/scoped-msg.ts';
import { workspaceRig, type WorkspaceRig } from '../test/workspace-rig.tsx';
import { createCrashLedger, type CrashLedger } from './crash-ledger.ts';
import { messages } from './i18n.ts';
import type * as LayoutRendererModule from './LayoutRenderer.tsx';
import { candidateOf, EMBEDDED_LAYOUT, type LayoutCandidate } from './layout-source.ts';
import { LayoutHost } from './LayoutHost.tsx';
import { createPanelStateStore } from './panel-state.ts';
import type * as ProjectsPanelModule from '../panels-registry/projects/Panel.tsx';
import type * as TerminalPanelModule from '../panels-registry/terminal/Panel.tsx';

/** What the mocked renderer throws for: a test sets it. */
const crash = vi.hoisted(() => ({ when: (tree: unknown): boolean => tree === null, list: false, terminal: false }));

vi.mock('./LayoutRenderer.tsx', async (original) => {
  const real = await original<typeof LayoutRendererModule>();
  return {
    LayoutRenderer: (props: Parameters<typeof real.LayoutRenderer>[0]) => {
      if (crash.when(props.tree)) throw new Error('FIXTURE renderer failure');
      return <real.LayoutRenderer {...props} />;
    },
  };
});

vi.mock('../panels-registry/projects/Panel.tsx', async (original) => {
  const real = await original<typeof ProjectsPanelModule>();
  return {
    default: () => {
      if (crash.list) throw new Error('FIXTURE project list failure');
      return <real.default />;
    },
  };
});

vi.mock('../panels-registry/terminal/Panel.tsx', async (original) => {
  const real = await original<typeof TerminalPanelModule>();
  return {
    default: (props: Parameters<typeof real.default>[0]) => {
      if (crash.terminal) throw new Error('FIXTURE terminal failure');
      return <real.default {...props} />;
    },
  };
});

vi.mock('../panels-registry/monitor/Panel.tsx', () => ({
  default: () => {
    throw new Error('FIXTURE monitor failure');
  },
}));

const CATALOGUE = createStaticCatalogue(BOOTSTRAP_PANEL_FACTS);

function edit(doc: LayoutDocument, ...ops: LayoutOp[]): LayoutDocument {
  const result = applyOps(doc, ops, CATALOGUE);
  if (!result.ok) throw new Error(`the test ops were refused: ${result.findings.map((f) => f.code).join()}`);
  return result.doc;
}

const server = (document: LayoutDocument): LayoutCandidate => ({ document, origin: 'server' });
const embedded = (document: LayoutDocument): LayoutCandidate => ({ document, origin: 'embedded' });

/** A layout of the given panels side by side, each with its config; not checked, so it may break the rules. */
function row(panels: Record<string, LayoutDocument['panels'][string]>, root?: LayoutNode): LayoutDocument {
  return {
    ...DEFAULT_LAYOUT,
    id: 'test',
    root: root ?? {
      type: 'split',
      dir: 'row',
      children: Object.keys(panels).map((id) => ({ size: { weight: 1 }, node: { type: 'panel', id } })),
    },
    panels,
  };
}

const terminalPanel = (bind: Record<string, string> = { bind: 'selected' }) => ({ use: 'caw.terminal', config: bind });

interface Rendered {
  rig: WorkspaceRig;
  show: (source: LayoutCandidate | undefined) => void;
  view: ReturnType<typeof renderWithIntl>;
}

interface Options {
  source?: LayoutCandidate;
  preview?: boolean;
  ledger?: CrashLedger;
  strict?: boolean;
  attention?: readonly AttentionItem[];
}

function renderHost(options: Options = {}, rig: WorkspaceRig = workspaceRig()): Rendered {
  const ledger = options.ledger ?? createCrashLedger();
  const state = createPanelStateStore();
  let setSource: (next: LayoutCandidate | undefined) => void = () => undefined;
  function Host() {
    const session = useWorkspaceSessionContext();
    const [source, set] = useState(options.source);
    useEffect(() => {
      setSource = set;
    }, []);
    return (
      <LayoutHost
        context={{ session: session.selected, folder: session.folder }}
        source={source}
        preview={options.preview ?? false}
        ledger={ledger}
        state={state}
      />
    );
  }
  const attention = { ...EMPTY_ATTENTION, items: options.attention ?? EMPTY_ATTENTION.items };
  const tree = (
    <AttentionContext value={attention}>
      <rig.Session>
        <Host />
      </rig.Session>
    </AttentionContext>
  );
  const view = renderWithIntl(options.strict === true ? <StrictMode>{tree}</StrictMode> : tree, {
    api: rig.api,
    instance: makeInstance({ kind: 'user' }),
    prefsStore: rig.prefsStore,
    route: '/?session=fixture-term-1',
    wrap: rig.wrap,
  });
  return {
    rig,
    view,
    show: (next) => {
      act(() => {
        setSource(next);
      });
    },
  };
}

const openSockets = (rig: WorkspaceRig) => rig.fake.sockets.instances.filter((socket) => !socket.closed);

/** Waits until one terminal socket is open and plays the server side of it. */
async function live(rig: WorkspaceRig): Promise<void> {
  await waitFor(() => {
    expect(openSockets(rig)).toHaveLength(1);
  });
  act(() => {
    handshake(rig.fake.sockets.last(), { cols: 120, rows: 30 });
  });
}

const terminalRegion = () => screen.findByRole('group', { name: msg('terminal.region', { name: 'fixture-term-1' }) });
const list = () => screen.queryByRole('navigation', { name: msg('workspace.sidebar.label') });
/** The control of the host frame; the folder rows of the list have their own buttons of the same words. */
const chrome = () => document.querySelector<HTMLElement>('.lhost-chrome');
const newSession = () => {
  const frame = chrome();
  return frame === null ? null : within(frame).queryByRole('button', { name: scopedMsg(messages, 'newSession') });
};

/** One session that waits for a permission: what makes the strip draw. */
const WAITING: AttentionItem = {
  key: `s:${sessionId(2)}`,
  sessionId: sessionId(2),
  terminal: 'fixture-term-2',
  folderKey: 'fixture-app-1',
  cls: { posture: 'needs_you', reason: 'permission', family: 'S-6' },
  since: iso(-60),
  label: 'fixture-term-2',
  labelSource: 'custom_title',
  level: 'needs_you',
  unseen: true,
};

/** The "Needs you" strip of the host frame for that one session. */
const strip = () => {
  const frame = chrome();
  const name = msg('workspace.attention.heading', { count: 1 });
  return frame === null ? null : within(frame).queryByRole('region', { name });
};

const PROCESS_CALLS = ['terminalCreateSession', 'terminalKillSession', 'terminalResume'] as const;
const processCalls = (rig: WorkspaceRig) => PROCESS_CALLS.flatMap((id) => rig.api.callsTo(id));

function media(matching: readonly string[]): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      media: query,
      matches: matching.includes(query),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  );
}

beforeEach(() => {
  crash.when = () => false;
  crash.list = false;
  crash.terminal = false;
  stubTerminalGates();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('LH-15 the visibility policy in the host', () => {
  it('mounts only the active tab and unmounts a hidden terminal at once, with no linger', async () => {
    const doc = row(
      { a: terminalPanel(), b: { use: 'caw.health', config: {} } },
      { type: 'tabs', active: 'a', items: ['a', 'b'] },
    );
    const { rig, view } = renderHost({ source: embedded(doc) });
    await live(rig);
    const socket = rig.fake.sockets.last();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole('tab', { name: /health/i }));
    expect(socket.closed).toBe(true);
    expect(view.container.querySelector('[data-instance="a"]')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(openSockets(rig)).toHaveLength(0);
    expect(rig.fake.sockets.instances).toHaveLength(1);
    fireEvent.click(screen.getByRole('tab', { name: 'Terminal' }));
    await waitFor(() => {
      expect(openSockets(rig)).toHaveLength(1);
    });
    expect(processCalls(rig)).toEqual([]);
  });

  it('refuses a second terminal of the same session and a third terminal', async () => {
    const doc = row({ a: terminalPanel(), b: terminalPanel(), c: terminalPanel({ bind: 'slot', slot: 'a' }) });
    const { rig } = renderHost({ source: embedded(doc) });
    await live(rig);
    expect(await screen.findByText(scopedMsg(messages, 'refused.duplicate'))).toBeInTheDocument();
    expect(rig.fake.sockets.instances).toHaveLength(1);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('refuses a third terminal in words', async () => {
    const doc = row({
      a: terminalPanel({ bind: 'slot', slot: 'a' }),
      b: terminalPanel({ bind: 'slot', slot: 'b' }),
      c: terminalPanel(),
    });
    const { rig } = renderHost({ source: embedded(doc) });
    expect(await screen.findByText(scopedMsg(messages, 'refused.cap', { max: 2 }))).toBeInTheDocument();
    expect(rig.fake.sockets.instances).toHaveLength(0);
    // no terminal owns the heading of the page, so the layout does
    expect(screen.getByRole('heading', { level: 1, name: 'Projects and terminal' })).toHaveClass('sr-only');
  });

  it('mounts no terminal that the breaker switched off', async () => {
    const ledger = createCrashLedger();
    for (let crashes = 0; crashes < 3; crashes += 1) ledger.record('terminal');
    const { rig } = renderHost({ ledger });
    expect(await screen.findByText(scopedMsg(messages, 'crash.off'))).toBeInTheDocument();
    expect(rig.fake.sockets.instances).toHaveLength(0);
  });

  it('holds nothing in a preview: the terminal is a frame and no socket opens', async () => {
    const { rig } = renderHost({ preview: true });
    // the project list and the terminal may both act
    expect(await screen.findAllByText(scopedMsg(messages, 'inert.body'))).toHaveLength(2);
    await waitFor(() => {
      expect(rig.api.callsTo('terminalState')).not.toHaveLength(0);
    });
    expect(rig.fake.sockets.instances).toHaveLength(0);
    expect(rig.api.calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });
});

describe('LH-16 a move', () => {
  for (const strict of [false, true]) {
    it(`keeps one socket of the same session and calls no process route${strict ? ' under StrictMode' : ''}`, async () => {
      const { rig, show, view } = renderHost({ source: server(DEFAULT_LAYOUT), strict });
      await live(rig);
      const first = rig.fake.sockets.last();
      show(server(edit(DEFAULT_LAYOUT, { op: 'move', panel: 'terminal', side: 'left' })));
      await waitFor(() => {
        const [leading] = view.container.querySelectorAll('[data-instance]');
        expect(leading).toHaveAttribute('data-instance', 'terminal');
      });
      await waitFor(() => {
        expect(openSockets(rig)).toHaveLength(1);
      });
      expect(openSockets(rig)[0]?.url).toBe(first.url);
      expect(await terminalRegion()).toBeInTheDocument();
      expect(processCalls(rig)).toEqual([]);
      expect(rig.api.violations).toEqual([]);
    });
  }

  it('leaves the terminal mounted when a monitor panel throws', async () => {
    const doc = edit(DEFAULT_LAYOUT, { op: 'add', use: 'caw.monitor', id: 'agents', side: 'right' });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { rig } = renderHost({ source: embedded(doc) });
    expect(await screen.findByText(scopedMsg(messages, 'crash.title'))).toBeInTheDocument();
    await live(rig);
    expect(await terminalRegion()).toBeInTheDocument();
    expect(processCalls(rig)).toEqual([]);
    expect(errors).toHaveBeenCalled();
  });
});

describe('LH-18 fallbacks', () => {
  const three = row({ a: terminalPanel(), b: terminalPanel({ bind: 'slot', slot: 'a' }), c: terminalPanel() });

  it('draws the embedded default for a first document that the rules refuse', async () => {
    const { rig, view } = renderHost({ source: server(three) });
    await live(rig);
    expect([...view.container.querySelectorAll('[data-instance]')].map((e) => e.getAttribute('data-instance'))).toEqual(
      ['projects', 'terminal'],
    );
  });

  it('keeps the last document that worked when the next one is refused', async () => {
    const moved = edit(DEFAULT_LAYOUT, { op: 'move', panel: 'terminal', side: 'left' });
    const { rig, show, view } = renderHost({ source: server(moved) });
    await live(rig);
    show(server(three));
    expect([...view.container.querySelectorAll('[data-instance]')].map((e) => e.getAttribute('data-instance'))).toEqual(
      ['terminal', 'projects'],
    );
    expect(openSockets(rig)).toHaveLength(1);
  });

  it('goes back to the last document that worked when drawing the next one throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const doc = edit(DEFAULT_LAYOUT, { op: 'add', use: 'caw.health', id: 'health', side: 'right' });
    crash.when = (tree) => JSON.stringify(tree).includes('health');
    const { rig, show, view } = renderHost({ source: server(DEFAULT_LAYOUT) });
    await live(rig);
    show(server(doc));
    await waitFor(() => {
      expect(view.container.querySelectorAll('[data-instance]')).toHaveLength(2);
    });
    expect(await terminalRegion()).toBeInTheDocument();
    expect(view.container.querySelector('[data-instance="health"]')).toBeNull();
  });

  it('draws the panels side by side when even the built-in default cannot be drawn', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    crash.when = () => true;
    const { rig, view } = renderHost();
    await live(rig);
    expect(view.container.querySelector('.lhost--plain')).not.toBeNull();
    expect(await terminalRegion()).toBeInTheDocument();
    expect(list()).toBeInTheDocument();
  });

  it('draws the default while the server says that customization is off, and its document once it is on', async () => {
    expect(candidateOf(undefined)).toBe(EMBEDDED_LAYOUT);
    const moved = edit(DEFAULT_LAYOUT, { op: 'move', panel: 'terminal', side: 'left' });
    expect(candidateOf(makeLayoutSnapshot({ enabled: false, document: moved }))).toBe(EMBEDDED_LAYOUT);
    const on = workspaceRig({ handlers: { layoutGet: () => makeLayoutSnapshot({ document: moved }) } });
    const { view } = renderHost({}, on);
    await live(on);
    await waitFor(() => {
      expect(view.container.querySelector('[data-instance]')).toHaveAttribute('data-instance', 'terminal');
    });
  });

  it('shows the New session control only while no project list is shown', async () => {
    const user = userEvent.setup();
    const { rig, show } = renderHost();
    await live(rig);
    expect(await screen.findByRole('navigation', { name: msg('workspace.sidebar.label') })).toBeInTheDocument();
    expect(newSession()).toBeNull();
    show(server(row({ terminal: terminalPanel() })));
    await waitFor(() => {
      expect(newSession()).not.toBeNull();
    });
    await user.click(newSession()!);
    expect(list()).toBeNull();
    expect(screen.queryByRole('button', { name: msg('workspace.pane.toggleList') })).toBeNull();
    await waitFor(() => {
      expect(rig.api.callsTo('terminalPickFolder')).toHaveLength(1);
    });
  });

  it('gives the pane the whole width where there is no project column: the panel is folded', async () => {
    const off = workspaceRig({ state: makeUnavailableTerminalState('claude_not_found') });
    const { view } = renderHost({}, off);
    expect(
      await screen.findByRole('heading', { level: 1, name: msg('terminal.unavailable.claude.title') }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(view.container.querySelector('[data-instance="projects"]')?.closest('.lhost-slot--folded')).not.toBeNull();
    });
    expect(view.container.querySelector('.lhost-separator')).toHaveClass('lhost-separator--folded');
    expect(newSession()).toBeNull();
  });

  it('keeps a layout without a terminal usable: the list is a column and one heading names the page', async () => {
    const doc = row({ projects: { use: 'caw.projects', config: {} }, health: { use: 'caw.health', config: {} } });
    const { rig } = renderHost({ source: server(doc) });
    expect(await screen.findByRole('navigation', { name: msg('workspace.sidebar.label') })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(rig.fake.sockets.instances).toHaveLength(0);
  });
});

describe('LH-15 a narrow window', () => {
  const doc = row({
    projects: { use: 'caw.projects', config: {} },
    terminal: terminalPanel(),
    agents: { use: 'caw.health', config: {} },
  });

  it('keeps the project list as the drawer of the terminal and tabs the other panels', async () => {
    const narrow = workspaceRig();
    media([MQ_LIST_OVERLAY, MQ_SHEET]);
    const user = userEvent.setup();
    const { rig, view } = renderHost({ source: embedded(doc) }, narrow);
    await live(rig);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Terminal', 'Monitor health']);
    const drawer = view.container.querySelector<HTMLElement>('.lhost-drawer');
    expect(drawer?.querySelector('.workspace-sidebar')).toHaveAttribute('hidden');
    await user.click(screen.getByRole('button', { name: msg('workspace.pane.toggleList') }));
    const dialog = await screen.findByRole('dialog', { name: msg('workspace.sidebar.label') });
    expect(within(dialog).getByRole('navigation')).toBeInTheDocument();
  });

  it('selects the tab that was clicked where the document has a tab group beside the list', async () => {
    const tabbed = row(
      { projects: PROJECTS, terminal: terminalPanel(), health: HEALTH },
      {
        type: 'split',
        dir: 'row',
        children: [
          { size: { px: 320 }, node: { type: 'panel', id: 'projects' } },
          { size: { weight: 1 }, node: { type: 'tabs', active: 'terminal', items: ['terminal', 'health'] } },
        ],
      },
    );
    const narrow = workspaceRig();
    media([MQ_LIST_OVERLAY, MQ_SHEET]);
    const { rig, view } = renderHost({ source: embedded(tabbed) }, narrow);
    await live(rig);
    fireEvent.click(screen.getByRole('tab', { name: /health/i }));
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Terminal', 'Monitor health']);
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Monitor health');
    expect(view.container.querySelector('.lhost-drawer [data-instance="projects"]')).not.toBeNull();
  });

  it('keeps the default page as it is: one pane, no tabs, and the drawer', async () => {
    const narrow = workspaceRig();
    media([MQ_LIST_OVERLAY, MQ_SHEET]);
    const { rig, view } = renderHost({}, narrow);
    await live(rig);
    expect(screen.queryByRole('tab')).toBeNull();
    expect(view.container.querySelector('.lhost-drawer .workspace-sidebar')).toHaveAttribute('data-overlay', 'true');
  });
});

/** The column folded away once, on the default page: the stored preference `workspaceCollapsed`. */
function foldedRig(): WorkspaceRig {
  const prefsStore = createPrefsStore(createPrefs(null));
  prefsStore.setPref('workspaceCollapsed', true);
  return workspaceRig({ prefsStore });
}

const PROJECTS = { use: 'caw.projects', config: {} };
const HEALTH = { use: 'caw.health', config: {} };
const toggle = () => screen.queryByRole('button', { name: msg('workspace.pane.toggleList') });
const foldedList = (view: Rendered['view']) =>
  view.container.querySelector('[data-instance="projects"]')?.closest('.lhost-slot--folded') ?? null;

/** Waits for the column itself, so that what is asserted about its slot is asserted about a drawn list. */
const drawnList = () => screen.findByRole('navigation', { name: msg('workspace.sidebar.label') });

describe('the folded project column', () => {
  it('folds it beside the terminal of the selection, whose header unfolds it', async () => {
    const user = userEvent.setup();
    const { rig, view } = renderHost({}, foldedRig());
    await live(rig);
    await drawnList();
    expect(foldedList(view)).not.toBeNull();
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle()!);
    expect(foldedList(view)).toBeNull();
  });

  const without: readonly [string, LayoutDocument][] = [
    ['no terminal', row({ projects: PROJECTS, health: HEALTH })],
    ['a slot terminal only', row({ projects: PROJECTS, terminal: terminalPanel({ bind: 'slot', slot: 'a' }) })],
    [
      'the terminal in a hidden tab',
      row(
        { projects: PROJECTS, health: HEALTH, terminal: terminalPanel() },
        {
          type: 'split',
          dir: 'row',
          children: [
            { size: { px: 320 }, node: { type: 'panel', id: 'projects' } },
            { size: { weight: 1 }, node: { type: 'tabs', active: 'health', items: ['health', 'terminal'] } },
          ],
        },
      ),
    ],
  ];

  it.each(without)('never folds it away in a layout with %s', async (_name, doc) => {
    const { view } = renderHost({ source: embedded(doc) }, foldedRig());
    await drawnList();
    expect(foldedList(view)).toBeNull();
    expect(toggle()).toBeNull();
    expect(newSession()).toBeNull();
  });

  it('offers no toggle for a list that is a tab and not a column', async () => {
    const doc = row(
      { projects: PROJECTS, health: HEALTH, terminal: terminalPanel() },
      {
        type: 'split',
        dir: 'row',
        children: [
          { size: { px: 320 }, node: { type: 'tabs', active: 'projects', items: ['projects', 'health'] } },
          { size: { weight: 1 }, node: { type: 'panel', id: 'terminal' } },
        ],
      },
    );
    const { rig } = renderHost({ source: embedded(doc) }, foldedRig());
    await live(rig);
    await drawnList();
    expect(await terminalRegion()).toBeInTheDocument();
    expect(toggle()).toBeNull();
  });

  it('offers no toggle where the panels stand side by side without the splitter library', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    crash.when = () => true;
    const { rig } = renderHost({}, foldedRig());
    await live(rig);
    await drawnList();
    expect(await terminalRegion()).toBeInTheDocument();
    expect(toggle()).toBeNull();
  });
});

describe('LH-18 a drawer that no terminal header could open', () => {
  const slot = (name: string) => terminalPanel({ bind: 'slot', slot: name });
  const refused = row({ one: slot('a'), two: slot('b'), projects: PROJECTS, terminal: terminalPanel() });
  const cases: readonly [string, readonly string[], LayoutDocument, boolean][] = [
    ['the breaker switched the terminal off, 900 to 1023 px', [MQ_LIST_OVERLAY], DEFAULT_LAYOUT, true],
    ['the breaker switched the terminal off, below 900 px', [MQ_LIST_OVERLAY, MQ_SHEET], DEFAULT_LAYOUT, true],
    ['the cap refuses the terminal, 900 to 1023 px', [MQ_LIST_OVERLAY], refused, false],
  ];

  it.each(cases)('keeps the list in the layout: %s', async (_name, queries, doc, off) => {
    const ledger = createCrashLedger();
    for (let crashes = 0; off && crashes < 3; crashes += 1) ledger.record('terminal');
    const rig = workspaceRig();
    media(queries);
    const { view } = renderHost({ source: embedded(doc), ledger }, rig);
    const nav = await drawnList();
    expect(nav.closest('.workspace-sidebar')).toHaveAttribute('data-overlay', 'false');
    expect(nav.closest('.workspace-sidebar')).not.toHaveAttribute('hidden');
    expect(foldedList(view)).toBeNull();
    expect(view.container.querySelector('.lhost-drawer')).toBeNull();
    expect(toggle()).toBeNull();
    expect(newSession()).toBeNull();
  });
});

describe('LH-18 a project list that cannot be used', () => {
  const tabbed = [
    ['behind the terminal tab', row({ projects: PROJECTS, terminal: terminalPanel(), health: HEALTH })],
    ['behind another tab from the start', row({ health: HEALTH, projects: PROJECTS, terminal: terminalPanel() })],
  ] as const;

  it.each(tabbed)('has the New session control while its drawer has no button: %s', async (_name, doc) => {
    const narrow = workspaceRig();
    media([MQ_LIST_OVERLAY, MQ_SHEET]);
    const { rig } = renderHost({ source: embedded(doc) }, narrow);
    fireEvent.click(await screen.findByRole('tab', { name: /health/i }));
    await waitFor(() => {
      expect(newSession()).not.toBeNull();
    });
    expect(toggle()).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Terminal' }));
    await live(rig);
    expect(await screen.findByRole('button', { name: msg('workspace.pane.toggleList') })).toBeInTheDocument();
    expect(newSession()).toBeNull();
  });

  it('has the New session control while the breaker keeps the list off', async () => {
    const ledger = createCrashLedger();
    for (let crashes = 0; crashes < 3; crashes += 1) ledger.record('projects');
    const { rig } = renderHost({ ledger });
    expect(await screen.findByText(scopedMsg(messages, 'crash.off'))).toBeInTheDocument();
    await live(rig);
    expect(newSession()).not.toBeNull();
    expect(toggle()).toBeNull();
  });

  it('has the strip and the New session control while the list shows a crash card that can still be retried', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    crash.list = true;
    const user = userEvent.setup();
    const { rig } = renderHost({ attention: [WAITING] });
    await live(rig);
    expect(await screen.findByRole('button', { name: scopedMsg(messages, 'crash.retry') })).toBeInTheDocument();
    await waitFor(() => {
      expect(newSession()).not.toBeNull();
    });
    expect(strip()).not.toBeNull();
    crash.list = false;
    await user.click(screen.getByRole('button', { name: scopedMsg(messages, 'crash.retry') }));
    await drawnList();
    await waitFor(() => {
      expect(newSession()).toBeNull();
    });
    expect(strip()).toBeNull();
    expect(openSockets(rig)).toHaveLength(1);
  });

  it('adds the New session control at the crash that switches the list off', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    crash.list = true;
    const user = userEvent.setup();
    const { rig } = renderHost();
    await live(rig);
    const retry = () => screen.findByRole('button', { name: scopedMsg(messages, 'crash.retry') });
    await user.click(await retry());
    await user.click(await retry());
    expect(await screen.findByText(scopedMsg(messages, 'crash.off'))).toBeInTheDocument();
    await waitFor(() => {
      expect(newSession()).not.toBeNull();
    });
    expect(openSockets(rig)).toHaveLength(1);
  });
});

describe('LH-18 a terminal whose crash card stands where its header was', () => {
  const retry = () => screen.getByRole('button', { name: scopedMsg(messages, 'crash.retry') });
  const crashed = () => screen.findByText(scopedMsg(messages, 'crash.title'));
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    crash.terminal = true;
  });

  it.each([
    ['900 to 1023 px', [MQ_LIST_OVERLAY]],
    ['below 900 px', [MQ_LIST_OVERLAY, MQ_SHEET]],
  ] as const)('draws the strip and the New session control, and keeps the drawer: %s', async (_name, queries) => {
    const rig = workspaceRig();
    media(queries);
    const ledger = createCrashLedger();
    const user = userEvent.setup();
    const { view } = renderHost({ ledger, attention: [WAITING] }, rig);
    expect(await crashed()).toBeInTheDocument();
    await waitFor(() => {
      expect(newSession()).not.toBeNull();
    });
    expect(strip()).not.toBeNull();
    // a drawer turned into a column or a tab would mount the terminal anew, which would crash again
    const sidebar = view.container.querySelector('.workspace-sidebar');
    expect(sidebar).toHaveAttribute('data-overlay', 'true');
    expect(sidebar).toHaveAttribute('hidden');
    expect(ledger.count('terminal')).toBe(1);
    crash.terminal = false;
    await user.click(retry());
    expect(await screen.findByRole('button', { name: msg('workspace.pane.toggleList') })).toBeInTheDocument();
    await waitFor(() => {
      expect(newSession()).toBeNull();
    });
    expect(strip()).toBeNull();
  });

  it('brings the folded column back while the header that unfolds it is gone', async () => {
    const user = userEvent.setup();
    const { view } = renderHost({}, foldedRig());
    expect(await crashed()).toBeInTheDocument();
    await drawnList();
    await waitFor(() => {
      expect(foldedList(view)).toBeNull();
    });
    // the column has its own strip and New session
    expect(newSession()).toBeNull();
    crash.terminal = false;
    await user.click(retry());
    await waitFor(() => {
      expect(foldedList(view)).not.toBeNull();
    });
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
  });
});
